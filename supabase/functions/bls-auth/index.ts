import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": Deno.env.get("BLS_ALLOWED_ORIGIN") || "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const DEFAULT_PBKDF2_ITERATIONS = 100_000;
const MIN_PBKDF2_ITERATIONS = 10_000;
const MAX_PBKDF2_ITERATIONS = 2_000_000;
const JWT_TTL_SECONDS = 12 * 60 * 60; // 12 hours
const RATE_LIMIT_MAX_ATTEMPTS = 8;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const PRIVILEGED_ROLES = new Set(["admin", "superadmin"]);

// In-isolate fallback rate limiter (complemented by DB table when Stage 2 migration is active)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  if (ba.length !== bb.length) {
    let diff = 1;
    for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ ba[i];
    return diff === 0 && false;
  }
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecodeToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/").padEnd(
    Math.ceil(input.length / 4) * 4,
    "="
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function signHs256Jwt(
  payload: Record<string, unknown>,
  secret: string
): Promise<string> {
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput))
  );
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

async function verifyHs256Jwt(
  token: string,
  secret: string
): Promise<Record<string, unknown> | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    )
  );
  if (!timingSafeEqualStr(base64UrlEncode(expectedSig), sigB64)) return null;
  try {
    const payload = JSON.parse(
      new TextDecoder().decode(base64UrlDecodeToBytes(payloadB64))
    ) as Record<string, unknown>;
    const exp = Number(payload.exp ?? 0);
    if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

async function hashPbkdf2(
  secret: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      keyMaterial,
      256
    )
  );
  return `pbkdf2$sha256$${iterations}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

async function verifyPbkdf2(
  secret: string,
  storedHash: string
): Promise<{ matched: boolean; needsRehash: boolean }> {
  const parts = storedHash.split("$");
  if (parts.length !== 5 || parts[0] !== "pbkdf2" || parts[1] !== "sha256") {
    return { matched: false, needsRehash: false };
  }
  const iterations = Number(parts[2]);
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    return { matched: false, needsRehash: false };
  }
  const salt = hexToBytes(parts[3]);
  const expectedHex = parts[4].toLowerCase();
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      keyMaterial,
      256
    )
  );
  const matched = timingSafeEqualStr(bytesToHex(derived), expectedHex);
  return { matched, needsRehash: matched && iterations < DEFAULT_PBKDF2_ITERATIONS };
}

function checkRateLimit(key: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now > entry.resetAt) return true;
  return entry.count < RATE_LIMIT_MAX_ATTEMPTS;
}

function recordFailure(key: string): void {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function sanitizeUserPayload(row: Record<string, unknown>): Record<string, unknown> {
  const data = (row.data && typeof row.data === "object"
    ? { ...(row.data as Record<string, unknown>) }
    : {}) as Record<string, unknown>;
  const hasPassword = Boolean(data.passwordHash || data.password || row.password);
  const hasPin = Boolean(data.pinHash || data.pin || row.pin);
  const hasParentPin = Boolean(data.parentAccessPassword || row.parent_access_password);

  delete data.password;
  delete data.passwordHash;
  delete data.pin;
  delete data.pinHash;
  delete data.parentAccessPassword;

  return {
    ...data,
    id: row.id,
    schoolId: data.schoolId ?? row.school_id,
    regNo: data.regNo ?? row.reg_no,
    name: data.name ?? row.name,
    email: data.email ?? row.email,
    role: data.role ?? row.role,
    phone: data.phone ?? row.phone,
    whatsappPhone: data.whatsappPhone ?? row.whatsapp_phone,
    classId: data.classId ?? row.class_id,
    studentIds: data.studentIds ?? row.student_ids ?? [],
    status: data.status ?? row.status ?? "active",
    tenantId: data.tenantId ?? row.tenant_id,
    hasPassword,
    hasPin,
    hasParentPin,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const jwtSecret = Deno.env.get("BLS_JWT_SECRET") || Deno.env.get("SUPABASE_JWT_SECRET") || "";

  if (req.method === "GET") {
    return jsonResponse({
      ok: true,
      service: "bls-auth",
      configured: Boolean(supabaseUrl && serviceRoleKey && jwtSecret),
    });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (!supabaseUrl || !serviceRoleKey || !jwtSecret) {
    return jsonResponse(
      {
        error: "Server auth is not yet configured. Set BLS_JWT_SECRET in Edge Function secrets.",
        code: "AUTH_NOT_CONFIGURED",
      },
      503
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const action = String(body.action || "login").trim().toLowerCase();
  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (action === "login") {
    const identifier = String(body.identifier || "").trim();
    const secret = String(body.password || "");
    const tenantId = String(body.tenantId || "bls-esakhel-main").trim() || "bls-esakhel-main";
    if (!identifier || !secret) {
      return jsonResponse({ error: "Invalid credentials." }, 401);
    }

    const rateKey = `${tenantId.toLowerCase()}:${identifier.toLowerCase()}`;
    if (!checkRateLimit(rateKey)) {
      return jsonResponse(
        { error: "Too many failed attempts. Please wait 10 minutes before retrying." },
        429
      );
    }

    const normalizedId = identifier.toUpperCase();
    const { data: rows, error } = await adminClient
      .from("users")
      .select("*")
      .eq("tenant_id", tenantId);

    if (error || !Array.isArray(rows)) {
      return jsonResponse({ error: "Authentication service unavailable." }, 503);
    }

    const matchedRow = (rows as Record<string, unknown>[]).find((r) => {
      const sid = String(r.school_id || "").trim().toUpperCase();
      const reg = String(r.reg_no || "").trim().toUpperCase();
      const email = String(r.email || "").trim().toUpperCase();
      return sid === normalizedId || reg === normalizedId || (email && email === normalizedId);
    });

    if (!matchedRow) {
      recordFailure(rateKey);
      return jsonResponse({ error: "Invalid credentials." }, 401);
    }

    const payload = (matchedRow.data && typeof matchedRow.data === "object"
      ? { ...(matchedRow.data as Record<string, unknown>) }
      : {}) as Record<string, unknown>;

    const role = String(payload.role || matchedRow.role || "student").toLowerCase();
    const status = String(payload.status || matchedRow.status || "active").toLowerCase();
    if (Boolean(payload.isArchived) || status === "inactive") {
      recordFailure(rateKey);
      return jsonResponse({ error: "Invalid credentials." }, 401);
    }

    // Verify passwordHash (or legacy plaintext password, upgrading silently with zero lockout)
    let matched = false;
    let needsUpgrade = false;
    const storedHash = typeof payload.passwordHash === "string" ? payload.passwordHash : "";
    const storedPlain = String(payload.password || matchedRow.password || "");

    if (storedHash) {
      const res = await verifyPbkdf2(secret, storedHash);
      matched = res.matched;
      needsUpgrade = res.needsRehash;
    } else if (storedPlain && timingSafeEqualStr(secret, storedPlain)) {
      matched = true;
      needsUpgrade = true;
    }

    // Allow 4-digit PIN ONLY for non-privileged roles
    if (!matched && !PRIVILEGED_ROLES.has(role)) {
      const storedPinHash = typeof payload.pinHash === "string" ? payload.pinHash : "";
      const storedPin = String(payload.pin || matchedRow.pin || "");
      if (storedPinHash) {
        const res = await verifyPbkdf2(secret, storedPinHash);
        matched = res.matched;
        if (res.needsRehash) {
          payload.pinHash = await hashPbkdf2(secret);
          payload.pin = "";
          needsUpgrade = true;
        }
      } else if (storedPin && timingSafeEqualStr(secret, storedPin)) {
        matched = true;
        payload.pinHash = await hashPbkdf2(secret);
        payload.pin = "";
        needsUpgrade = true;
      }
    }

    if (!matched) {
      recordFailure(rateKey);
      return jsonResponse({ error: "Invalid credentials." }, 401);
    }

    const nowIso = new Date().toISOString();
    if (needsUpgrade) {
      if (!payload.pinHash || storedHash || storedPlain) {
        payload.passwordHash = await hashPbkdf2(secret);
        payload.password = "";
      }
      payload.passwordUpdatedAt = payload.passwordUpdatedAt || nowIso;
      payload.hasPassword = true;
      await adminClient
        .from("users")
        .update({ data: payload, password: "", updated_at: nowIso })
        .eq("id", String(matchedRow.id))
        .eq("tenant_id", tenantId);
    }

    loginAttempts.delete(rateKey);
    const nowSec = Math.floor(Date.now() / 1000);
    const token = await signHs256Jwt(
      {
        aud: "authenticated",
        role: "authenticated",
        sub: String(matchedRow.id),
        tenant_id: String(matchedRow.tenant_id || tenantId),
        bls_role: role,
        school_id: String(matchedRow.school_id || ""),
        student_ids: Array.isArray(payload.studentIds || matchedRow.student_ids)
          ? (payload.studentIds || matchedRow.student_ids)
          : [],
        iat: nowSec,
        exp: nowSec + JWT_TTL_SECONDS,
      },
      jwtSecret
    );

    return jsonResponse({
      token,
      expiresAt: (nowSec + JWT_TTL_SECONDS) * 1000,
      user: sanitizeUserPayload({ ...matchedRow, data: payload }),
    });
  }

  if (action === "change_password") {
    const authHeader = req.headers.get("authorization") || "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const claims = bearer ? await verifyHs256Jwt(bearer, jwtSecret) : null;
    if (!claims || typeof claims.sub !== "string" || typeof claims.tenant_id !== "string") {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    const newPassword = String(body.newPassword || "").trim();
    if (newPassword.length < 8 || newPassword.toLowerCase() === "welcome123") {
      return jsonResponse(
        { error: "Password must be at least 8 characters and not a default password." },
        400
      );
    }

    const { data: row, error } = await adminClient
      .from("users")
      .select("*")
      .eq("id", claims.sub)
      .eq("tenant_id", claims.tenant_id)
      .maybeSingle();

    if (error || !row) {
      return jsonResponse({ error: "Account not found." }, 404);
    }

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    const nextData = (row.data && typeof row.data === "object"
      ? { ...(row.data as Record<string, unknown>) }
      : {}) as Record<string, unknown>;
    nextData.passwordHash = await hashPbkdf2(newPassword);
    nextData.password = "";
    nextData.hasPassword = true;
    nextData.mustChangePassword = false;
    nextData.passwordUpdatedAt = nowIso;
    nextData.sessionRevokedBefore = nowMs;

    const { error: updateError } = await adminClient
      .from("users")
      .update({ data: nextData, password: "", updated_at: nowIso })
      .eq("id", claims.sub)
      .eq("tenant_id", claims.tenant_id);

    if (updateError) {
      return jsonResponse({ error: "Failed to update password." }, 500);
    }

    const nowSec = Math.floor(nowMs / 1000);
    const rotatedToken = await signHs256Jwt(
      {
        ...claims,
        iat: nowSec,
        exp: nowSec + JWT_TTL_SECONDS,
      },
      jwtSecret
    );

    return jsonResponse({
      token: rotatedToken,
      expiresAt: (nowSec + JWT_TTL_SECONDS) * 1000,
      user: sanitizeUserPayload({ ...row, data: nextData }),
    });
  }

  return jsonResponse({ error: "Unsupported action" }, 400);
});
