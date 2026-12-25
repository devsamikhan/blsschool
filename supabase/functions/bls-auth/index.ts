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
  let header: Record<string, unknown>;
  try {
    header = JSON.parse(
      new TextDecoder().decode(base64UrlDecodeToBytes(headerB64))
    ) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (header.alg !== "HS256") return null;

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
    const nowSec = Math.floor(Date.now() / 1000);
    const exp = Number(payload.exp ?? 0);
    const iat = Number(payload.iat ?? 0);
    if (!Number.isFinite(exp) || exp <= nowSec) return null;
    if (!Number.isFinite(iat) || iat <= 0 || iat > nowSec + 60) return null;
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
  const hasPassword = Boolean(
    data.passwordHash || data.password_hash || row.password_hash || data.password || row.password
  );
  const hasPin = Boolean(data.pinHash || data.pin_hash || row.pin_hash || data.pin || row.pin);
  const hasParentPin = Boolean(
    data.parentAccessPasswordHash ||
      data.parent_access_password_hash ||
      data.parentAccessPassword ||
      row.parent_access_password
  );

  delete data.password;
  delete data.passwordHash;
  delete data.password_hash;
  delete data.pin;
  delete data.pinHash;
  delete data.pin_hash;
  delete data.parentAccessPassword;
  delete data.parentAccessPasswordHash;
  delete data.parent_access_password_hash;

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

  async function verifySecretAgainstRow(
    row: Record<string, unknown>,
    secretInput: string,
    allowPin: boolean
  ): Promise<{ matched: boolean; usedPin: boolean; needsUpgrade: boolean; storedHash: string; storedPlain: string }> {
    const payload = (row.data && typeof row.data === "object"
      ? (row.data as Record<string, unknown>)
      : {}) as Record<string, unknown>;
    const storedHash =
      typeof payload.passwordHash === "string"
        ? payload.passwordHash
        : typeof row.password_hash === "string"
          ? row.password_hash
          : "";
    const storedPlain = String(payload.password || row.password || "");

    let matched = false;
    let needsUpgrade = false;
    if (storedHash) {
      const res = await verifyPbkdf2(secretInput, storedHash);
      matched = res.matched;
      needsUpgrade = res.needsRehash;
    } else if (storedPlain && timingSafeEqualStr(secretInput, storedPlain)) {
      matched = true;
      needsUpgrade = true;
    }
    if (matched) {
      return { matched: true, usedPin: false, needsUpgrade, storedHash, storedPlain };
    }

    if (allowPin) {
      const storedPinHash =
        typeof payload.pinHash === "string"
          ? payload.pinHash
          : typeof row.pin_hash === "string"
            ? row.pin_hash
            : "";
      const storedPin = String(payload.pin || row.pin || "");
      if (storedPinHash) {
        const res = await verifyPbkdf2(secretInput, storedPinHash);
        if (res.matched) {
          return { matched: true, usedPin: true, needsUpgrade: res.needsRehash, storedHash: storedPinHash, storedPlain: "" };
        }
      } else if (storedPin && timingSafeEqualStr(secretInput, storedPin)) {
        return { matched: true, usedPin: true, needsUpgrade: true, storedHash: "", storedPlain: storedPin };
      }
    }

    return { matched: false, usedPin: false, needsUpgrade: false, storedHash, storedPlain };
  }

  async function authenticateCaller(): Promise<
    | { ok: true; claims: Record<string, unknown>; row: Record<string, unknown>; data: Record<string, unknown>; role: string }
    | { ok: false; response: Response }
  > {
    const authHeader = req.headers.get("authorization") || "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const claims = bearer ? await verifyHs256Jwt(bearer, jwtSecret) : null;
    if (
      !claims ||
      typeof claims.sub !== "string" ||
      !claims.sub.trim() ||
      typeof claims.tenant_id !== "string" ||
      !claims.tenant_id.trim()
    ) {
      return { ok: false, response: jsonResponse({ error: "Unauthorized" }, 401) };
    }

    const { data: row, error } = await adminClient
      .from("users")
      .select("*")
      .eq("id", claims.sub)
      .eq("tenant_id", claims.tenant_id)
      .maybeSingle();

    if (error || !row) {
      return { ok: false, response: jsonResponse({ error: "Unauthorized: account not found." }, 401) };
    }

    const record = row as Record<string, unknown>;
    const rowData = (record.data && typeof record.data === "object"
      ? { ...(record.data as Record<string, unknown>) }
      : {}) as Record<string, unknown>;

    const liveStatus = String(rowData.status ?? record.status ?? "active").trim().toLowerCase();
    const liveArchived = Boolean(rowData.isArchived ?? record.is_archived ?? false);
    const liveRole = String(rowData.role ?? record.role ?? "student").trim().toLowerCase();
    const claimRole = String(claims.bls_role || "").trim().toLowerCase();
    const revokedBeforeMs = Math.max(
      Number(record.session_revoked_before || 0),
      Number(rowData.sessionRevokedBefore || 0)
    );
    const tokenIatMs = Number(claims.iat) * 1000;

    if (liveArchived || liveStatus !== "active") {
      return {
        ok: false,
        response: jsonResponse({ error: "Unauthorized: account is inactive or archived." }, 401),
      };
    }
    if (revokedBeforeMs > 0 && tokenIatMs < revokedBeforeMs) {
      return {
        ok: false,
        response: jsonResponse({ error: "Unauthorized: session has been revoked." }, 401),
      };
    }
    if (claimRole && liveRole !== claimRole) {
      return {
        ok: false,
        response: jsonResponse({ error: "Unauthorized: role changed; please sign in again." }, 401),
      };
    }

    return { ok: true, claims, row: record, data: rowData, role: liveRole };
  }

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
    const isArchived = Boolean(payload.isArchived ?? matchedRow.is_archived ?? false);
    if (isArchived || status !== "active") {
      recordFailure(rateKey);
      return jsonResponse({ error: "Invalid credentials." }, 401);
    }

    // Verify passwordHash (or legacy plaintext password, upgrading silently)
    // Allow 4-digit PIN ONLY for non-privileged roles
    const check = await verifySecretAgainstRow(matchedRow, secret, !PRIVILEGED_ROLES.has(role));

    if (!check.matched) {
      recordFailure(rateKey);
      return jsonResponse({ error: "Invalid credentials." }, 401);
    }

    const nowIso = new Date().toISOString();
    if (check.needsUpgrade) {
      if (check.usedPin) {
        payload.pinHash = await hashPbkdf2(secret);
        payload.pin = "";
      } else {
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

  if (action === "verify") {
    const authRes = await authenticateCaller();
    if (!authRes.ok) return authRes.response;
    const expSec = Number(authRes.claims.exp || 0);
    return jsonResponse({
      ok: true,
      expiresAt: expSec * 1000,
      user: sanitizeUserPayload({ ...authRes.row, data: authRes.data }),
    });
  }

  if (action === "refresh") {
    const authRes = await authenticateCaller();
    if (!authRes.ok) return authRes.response;
    const nowSec = Math.floor(Date.now() / 1000);
    const refreshedToken = await signHs256Jwt(
      {
        aud: "authenticated",
        role: "authenticated",
        sub: String(authRes.row.id),
        tenant_id: String(authRes.row.tenant_id || authRes.claims.tenant_id),
        bls_role: authRes.role,
        school_id: String(authRes.row.school_id || ""),
        student_ids: Array.isArray(authRes.data.studentIds || authRes.row.student_ids)
          ? (authRes.data.studentIds || authRes.row.student_ids)
          : [],
        iat: nowSec,
        exp: nowSec + JWT_TTL_SECONDS,
      },
      jwtSecret
    );
    return jsonResponse({
      token: refreshedToken,
      expiresAt: (nowSec + JWT_TTL_SECONDS) * 1000,
      user: sanitizeUserPayload({ ...authRes.row, data: authRes.data }),
    });
  }

  if (action === "change_password") {
    const authRes = await authenticateCaller();
    if (!authRes.ok) return authRes.response;

    const callerId = String(authRes.claims.sub);
    const callerTenant = String(authRes.claims.tenant_id);
    const requestedTargetId = String(body.targetUserId || callerId).trim() || callerId;
    const isSelfChange = requestedTargetId === callerId;

    const newPassword = String(body.newPassword || "").trim();
    if (newPassword.length < 8 || newPassword.toLowerCase() === "welcome123") {
      return jsonResponse(
        { error: "Password must be at least 8 characters and not a default password." },
        400
      );
    }

    let targetRow = authRes.row;
    let targetData = authRes.data;
    let targetTenant = callerTenant;

    if (isSelfChange) {
      const currentPassword = String(body.currentPassword || "");
      if (!currentPassword) {
        return jsonResponse(
          { error: "currentPassword is required to change your password." },
          400
        );
      }

      const rateKey = `pwdchg:${callerTenant.toLowerCase()}:${callerId.toLowerCase()}`;
      if (!checkRateLimit(rateKey)) {
        return jsonResponse(
          { error: "Too many failed attempts. Please wait 10 minutes before retrying." },
          429
        );
      }

      const currentCheck = await verifySecretAgainstRow(
        targetRow,
        currentPassword,
        !PRIVILEGED_ROLES.has(authRes.role)
      );
      if (!currentCheck.matched) {
        recordFailure(rateKey);
        return jsonResponse({ error: "Current password is incorrect." }, 401);
      }
      loginAttempts.delete(rateKey);
    } else {
      // Exempt explicit verified admin/superadmin resets of ANOTHER user
      if (!PRIVILEGED_ROLES.has(authRes.role)) {
        return jsonResponse(
          { error: "Forbidden: only verified admin or superadmin may reset another user's password." },
          403
        );
      }

      targetTenant =
        authRes.role === "superadmin" && typeof body.targetTenantId === "string" && body.targetTenantId.trim()
          ? body.targetTenantId.trim()
          : callerTenant;

      const { data: fetchedTarget, error: targetErr } = await adminClient
        .from("users")
        .select("*")
        .eq("id", requestedTargetId)
        .eq("tenant_id", targetTenant)
        .maybeSingle();

      if (targetErr || !fetchedTarget) {
        return jsonResponse({ error: "Target account not found." }, 404);
      }

      targetRow = fetchedTarget as Record<string, unknown>;
      targetData = (targetRow.data && typeof targetRow.data === "object"
        ? { ...(targetRow.data as Record<string, unknown>) }
        : {}) as Record<string, unknown>;
      const targetRole = String(targetData.role ?? targetRow.role ?? "").trim().toLowerCase();

      if (targetRole === "superadmin" && authRes.role !== "superadmin") {
        return jsonResponse(
          { error: "Forbidden: admin cannot reset a superadmin password." },
          403
        );
      }
    }

    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    targetData.passwordHash = await hashPbkdf2(newPassword);
    targetData.password = "";
    targetData.hasPassword = true;
    targetData.mustChangePassword = !isSelfChange;
    targetData.passwordUpdatedAt = nowIso;
    targetData.sessionRevokedBefore = nowMs;

    const { error: updateError } = await adminClient
      .from("users")
      .update({ data: targetData, password: "", updated_at: nowIso })
      .eq("id", requestedTargetId)
      .eq("tenant_id", targetTenant);

    if (updateError) {
      return jsonResponse({ error: "Failed to update password." }, 500);
    }

    if (!isSelfChange) {
      return jsonResponse({
        ok: true,
        user: sanitizeUserPayload({ ...targetRow, data: targetData }),
      });
    }

    const nowSec = Math.floor(nowMs / 1000);
    const rotatedToken = await signHs256Jwt(
      {
        aud: "authenticated",
        role: "authenticated",
        sub: String(targetRow.id),
        tenant_id: targetTenant,
        bls_role: authRes.role,
        school_id: String(targetRow.school_id || ""),
        student_ids: Array.isArray(targetData.studentIds || targetRow.student_ids)
          ? (targetData.studentIds || targetRow.student_ids)
          : [],
        iat: nowSec,
        exp: nowSec + JWT_TTL_SECONDS,
      },
      jwtSecret
    );

    return jsonResponse({
      token: rotatedToken,
      expiresAt: (nowSec + JWT_TTL_SECONDS) * 1000,
      user: sanitizeUserPayload({ ...targetRow, data: targetData }),
    });
  }

  return jsonResponse({ error: "Unsupported action" }, 400);
});
