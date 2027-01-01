import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const ALLOWED_ORIGINS = (Deno.env.get("BLS_ALLOWED_ORIGIN") || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

function buildCorsHeaders(req?: Request): Record<string, string> {
  const origin = req?.headers.get("origin")?.trim() || "";
  const allowOrigin =
    ALLOWED_ORIGINS.length === 0
      ? "*"
      : origin && ALLOWED_ORIGINS.includes(origin)
        ? origin
        : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}

const CORS_HEADERS: Record<string, string> = buildCorsHeaders();

const DEFAULT_PBKDF2_ITERATIONS = 100_000;
const MIN_PBKDF2_ITERATIONS = 10_000;
const MAX_PBKDF2_ITERATIONS = 2_000_000;
const JWT_TTL_SECONDS = 12 * 60 * 60; // 12 hours
const RATE_LIMIT_MAX_ATTEMPTS = 8;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const PRIVILEGED_ROLES = new Set(["admin", "superadmin"]);

// In-isolate fallback rate limiter (complemented by DB table when Stage 2 migration is active)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function _jsonResponse(
  body: Record<string, unknown>,
  status = 200,
  req?: Request
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...buildCorsHeaders(req),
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

async function checkRateLimitPersistent(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  key: string
): Promise<boolean> {
  if (!checkRateLimit(key)) return false;
  try {
    const { data, error } = await adminClient
      .from("auth_rate_limits")
      .select("attempt_count, window_reset_at")
      .eq("rate_key", key)
      .maybeSingle();
    if (error || !data) return true;
    const resetMs = Date.parse(String(data.window_reset_at || ""));
    if (!Number.isFinite(resetMs) || Date.now() > resetMs) return true;
    return Number(data.attempt_count || 0) < RATE_LIMIT_MAX_ATTEMPTS;
  } catch {
    return true;
  }
}

async function recordFailurePersistent(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  key: string
): Promise<void> {
  recordFailure(key);
  try {
    const now = Date.now();
    const { data } = await adminClient
      .from("auth_rate_limits")
      .select("attempt_count, window_reset_at")
      .eq("rate_key", key)
      .maybeSingle();
    const prevResetMs = data ? Date.parse(String(data.window_reset_at || "")) : 0;
    const active = Number.isFinite(prevResetMs) && now <= prevResetMs;
    const nextCount = active ? Number(data.attempt_count || 0) + 1 : 1;
    const nextResetIso = active
      ? new Date(prevResetMs).toISOString()
      : new Date(now + RATE_LIMIT_WINDOW_MS).toISOString();
    await adminClient.from("auth_rate_limits").upsert(
      {
        rate_key: key,
        attempt_count: nextCount,
        window_reset_at: nextResetIso,
        updated_at: new Date(now).toISOString(),
      },
      { onConflict: "rate_key" }
    );
  } catch {
    // Graceful fallback when auth_rate_limits is not yet migrated
  }
}

async function clearFailurePersistent(
  // deno-lint-ignore no-explicit-any
  adminClient: any,
  key: string
): Promise<void> {
  loginAttempts.delete(key);
  try {
    await adminClient.from("auth_rate_limits").delete().eq("rate_key", key);
  } catch {
    // Ignore when auth_rate_limits is not yet migrated
  }
}

Deno.serve(async (req: Request) => {
  // Shadow with request-scoped CORS headers so multi-origin allowlists match accurately
  const jsonResponse = (body: Record<string, unknown>, status = 200) =>
    _jsonResponse(body, status, req);
  const respond = jsonResponse;
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: buildCorsHeaders(req) });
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

  function normalizeLoginId(val: unknown): string {
    return String(val ?? "")
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
  }

  function normalizePhoneKey(val: unknown): string {
    const digits = String(val ?? "").replace(/\D/g, "");
    if (digits.length < 10) return "";
    return digits.slice(-10);
  }

  function getRowPayload(row: Record<string, unknown>): Record<string, unknown> {
    return row.data && typeof row.data === "object"
      ? { ...(row.data as Record<string, unknown>) }
      : {};
  }

  function isRowActive(row: Record<string, unknown>): boolean {
    const payload = getRowPayload(row);
    const status = String(payload.status ?? row.status ?? "active").trim().toLowerCase();
    const isArchived = Boolean(payload.isArchived ?? row.is_archived ?? false);
    const deleted = Boolean(
      payload.deleted ??
        payload.isDeleted ??
        row.is_deleted ??
        row.deleted_at ??
        payload.deletedAt ??
        false
    );
    return !deleted && !isArchived && status === "active";
  }

  function isActiveEnrolledStudent(row: Record<string, unknown>): boolean {
    if (!isRowActive(row)) return false;
    const payload = getRowPayload(row);
    const lifecycle = String(
      payload.studentLifecycleStatus ?? row.student_lifecycle_status ?? ""
    ).trim();
    if (lifecycle && lifecycle !== "Active") return false;
    return true;
  }

  function getRowStudentIds(row: Record<string, unknown>): string[] {
    const payload = getRowPayload(row);
    const raw = Array.isArray(payload.studentIds)
      ? payload.studentIds
      : Array.isArray(row.student_ids)
        ? row.student_ids
        : [];
    return raw.map((x) => String(x)).filter(Boolean);
  }

  async function verifySecretAgainstRow(
    row: Record<string, unknown>,
    secretInput: string,
    allowPin: boolean,
    allowParentAccess = false
  ): Promise<{
    matched: boolean;
    usedPin: boolean;
    usedField: "password" | "pin" | "parentAccess";
    needsUpgrade: boolean;
    storedHash: string;
    storedPlain: string;
  }> {
    const payload = getRowPayload(row);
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
      return {
        matched: true,
        usedPin: false,
        usedField: "password",
        needsUpgrade,
        storedHash,
        storedPlain,
      };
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
          return {
            matched: true,
            usedPin: true,
            usedField: "pin",
            needsUpgrade: res.needsRehash,
            storedHash: storedPinHash,
            storedPlain: "",
          };
        }
      } else if (storedPin && timingSafeEqualStr(secretInput, storedPin)) {
        return {
          matched: true,
          usedPin: true,
          usedField: "pin",
          needsUpgrade: true,
          storedHash: "",
          storedPlain: storedPin,
        };
      }
    }

    if (allowParentAccess) {
      const storedPapHash =
        typeof payload.parentAccessPasswordHash === "string"
          ? payload.parentAccessPasswordHash
          : typeof payload.parent_access_password_hash === "string"
            ? payload.parent_access_password_hash
            : "";
      const storedPapPlain = String(
        payload.parentAccessPassword || row.parent_access_password || ""
      );
      if (storedPapHash) {
        const res = await verifyPbkdf2(secretInput, storedPapHash);
        if (res.matched) {
          return {
            matched: true,
            usedPin: true,
            usedField: "parentAccess",
            needsUpgrade: res.needsRehash,
            storedHash: storedPapHash,
            storedPlain: "",
          };
        }
      } else if (storedPapPlain && timingSafeEqualStr(secretInput, storedPapPlain)) {
        return {
          matched: true,
          usedPin: true,
          usedField: "parentAccess",
          needsUpgrade: true,
          storedHash: "",
          storedPlain: storedPapPlain,
        };
      }
    }

    return {
      matched: false,
      usedPin: false,
      usedField: "password",
      needsUpgrade: false,
      storedHash,
      storedPlain,
    };
  }

  async function sha256Short(input: string): Promise<string> {
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input))
    );
    return bytesToHex(digest).slice(0, 24);
  }

  async function resolveCallerDeviceId(
    rawDeviceId: unknown,
    userAgent: string,
    deviceLabel: string
  ): Promise<string> {
    const clean = typeof rawDeviceId === "string" ? rawDeviceId.trim() : "";
    if (clean.length >= 6 && clean.length <= 128) return clean;
    const uaFallback = `${userAgent || "unknown"}|${deviceLabel || "client"}`;
    return `ua-${await sha256Short(uaFallback)}`;
  }

  function resolveDeviceMeta(
    rawLabel: unknown,
    rawPlatform: unknown,
    userAgent: string
  ): { deviceLabel: string; platform: string } {
    const label =
      typeof rawLabel === "string" && rawLabel.trim()
        ? rawLabel.trim().slice(0, 80)
        : /android/i.test(userAgent)
          ? "Android Device"
          : /iphone|ipad|ipod/i.test(userAgent)
            ? "iOS Device"
            : /windows/i.test(userAgent)
              ? "Windows Device"
              : /macintosh|mac os x/i.test(userAgent)
                ? "macOS Device"
                : "Web Client";
    const platform =
      typeof rawPlatform === "string" && ["windows", "android", "web", "ios"].includes(rawPlatform.trim().toLowerCase())
        ? rawPlatform.trim().toLowerCase()
        : /android/i.test(userAgent)
          ? "android"
          : /windows/i.test(userAgent)
            ? "windows"
            : "web";
    return { deviceLabel: label, platform };
  }

  async function revokeServerSessionsForUser(
    targetTenantId: string,
    targetUserId: string,
    nowIso: string
  ): Promise<number> {
    try {
      const { data: revokedRows } = await adminClient
        .from("user_sessions")
        .update({ revoked_at: nowIso })
        .eq("tenant_id", targetTenantId)
        .eq("user_id", targetUserId)
        .is("revoked_at", null)
        .select("id");
      return Array.isArray(revokedRows) ? revokedRows.length : 0;
    } catch {
      return 0;
    }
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

    // For parent accounts, enforce server-side session revocation / single-device logout
    const claimSid = typeof claims.sid === "string" ? claims.sid.trim() : "";
    if (liveRole === "parent" && claimSid) {
      const { data: sessRow } = await adminClient
        .from("user_sessions")
        .select("id, revoked_at")
        .eq("id", claimSid)
        .eq("user_id", String(record.id))
        .eq("tenant_id", String(record.tenant_id || claims.tenant_id))
        .maybeSingle();
      if (!sessRow || sessRow.revoked_at) {
        return {
          ok: false,
          response: jsonResponse(
            { error: "Unauthorized: parent session has been logged out or released." },
            401
          ),
        };
      }
      // Best-effort heartbeat to keep active device alive
      void adminClient
        .from("user_sessions")
        .update({ last_seen_at: new Date().toISOString() })
        .eq("id", claimSid)
        .eq("user_id", String(record.id));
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
    if (!(await checkRateLimitPersistent(adminClient, rateKey))) {
      return respond(
        { error: "Too many failed attempts. Please wait 10 minutes before retrying." },
        429
      );
    }

    const normalizedId = identifier.toUpperCase();
    const cleanNormId = normalizeLoginId(identifier);
    const cleanPhoneKey = normalizePhoneKey(identifier);

    const { data: rows, error } = await adminClient
      .from("users")
      .select("*")
      .eq("tenant_id", tenantId);

    if (error || !Array.isArray(rows)) {
      return jsonResponse({ error: "Authentication service unavailable." }, 503);
    }

    const allRows = rows as Record<string, unknown>[];
    const rowById = new Map<string, Record<string, unknown>>();
    for (const r of allRows) {
      rowById.set(String(r.id || ""), r);
    }

    const matchesPhone = (r: Record<string, unknown>): boolean => {
      if (!cleanPhoneKey) return false;
      const p = getRowPayload(r);
      return (
        normalizePhoneKey(r.phone) === cleanPhoneKey ||
        normalizePhoneKey(p.phone) === cleanPhoneKey ||
        normalizePhoneKey(r.whatsapp_phone) === cleanPhoneKey ||
        normalizePhoneKey(p.whatsappPhone) === cleanPhoneKey
      );
    };

    const matchesIdentifier = (r: Record<string, unknown>): boolean => {
      const p = getRowPayload(r);
      const sid = String(r.school_id ?? p.schoolId ?? "").trim().toUpperCase();
      const reg = String(r.reg_no ?? p.regNo ?? "").trim().toUpperCase();
      const email = String(r.email ?? p.email ?? "").trim().toUpperCase();
      const idVal = String(r.id ?? "").trim().toUpperCase();
      if (sid === normalizedId || reg === normalizedId || idVal === normalizedId) return true;
      if (email && email === normalizedId) return true;
      if (
        cleanNormId.length > 0 &&
        (normalizeLoginId(sid) === cleanNormId || normalizeLoginId(reg) === cleanNormId)
      ) {
        return true;
      }
      return matchesPhone(r);
    };

    let matchedRow: Record<string, unknown> | null = null;
    let upgradeTarget: Record<string, unknown> | null = null;
    let upgradeField: "password" | "pin" | "parentAccess" | null = null;
    let matchedRole = "";

    // 1. Direct Parent Portal Login via Child RegNo / Phone (supports shared family phone + siblings)
    const matchingStudents = allRows.filter((r) => {
      const p = getRowPayload(r);
      const rRole = String(p.role ?? r.role ?? "").trim().toLowerCase();
      return rRole === "student" && matchesIdentifier(r);
    });

    for (const studentRow of matchingStudents) {
      if (!isActiveEnrolledStudent(studentRow)) continue;
      const studentId = String(studentRow.id || "");
      const linkedParents = allRows.filter((r) => {
        const p = getRowPayload(r);
        const rRole = String(p.role ?? r.role ?? "").trim().toLowerCase();
        return rRole === "parent" && getRowStudentIds(r).includes(studentId);
      });

      const stuCheck = await verifySecretAgainstRow(studentRow, secret, true, true);
      let matchedParent: Record<string, unknown> | null = null;
      let parentCheck: Awaited<ReturnType<typeof verifySecretAgainstRow>> | null = null;

      for (const parentRow of linkedParents) {
        if (!isRowActive(parentRow)) continue;
        const pc = await verifySecretAgainstRow(parentRow, secret, true, true);
        if (pc.matched) {
          matchedParent = parentRow;
          parentCheck = pc;
          break;
        }
      }

      if (stuCheck.matched || matchedParent) {
        const activeParent =
          matchedParent || linkedParents.find((pr) => isRowActive(pr)) || null;
        if (activeParent) {
          matchedRow = activeParent;
          matchedRole = "parent";
          if (parentCheck?.matched && parentCheck.needsUpgrade) {
            upgradeTarget = activeParent;
            upgradeField = parentCheck.usedField;
          } else if (stuCheck.matched && stuCheck.needsUpgrade) {
            upgradeTarget = studentRow;
            upgradeField = stuCheck.usedField;
          }
          break;
        }
      }
    }

    // 2. Direct User Login (Staff / Admin / SuperAdmin / Accountant / Parent own ID, Email, or Phone)
    if (!matchedRow) {
      const candidates = allRows.filter(matchesIdentifier);
      for (const candidate of candidates) {
        const p = getRowPayload(candidate);
        const cRole = String(p.role ?? candidate.role ?? "student").trim().toLowerCase();
        if (cRole === "student") continue; // Student portal disabled; handled via parent above
        if (!isRowActive(candidate)) continue;

        const isPrivileged = PRIVILEGED_ROLES.has(cRole);
        const isParent = cRole === "parent";
        const check = await verifySecretAgainstRow(candidate, secret, !isPrivileged, isParent);
        if (!check.matched) continue;

        if (isParent) {
          const hasActiveChild = getRowStudentIds(candidate).some((sid) => {
            const stu = rowById.get(sid);
            return Boolean(stu && isActiveEnrolledStudent(stu));
          });
          if (!hasActiveChild) continue;
        }

        matchedRow = candidate;
        matchedRole = cRole;
        if (check.needsUpgrade) {
          upgradeTarget = candidate;
          upgradeField = check.usedField;
        }
        break;
      }
    }

    if (!matchedRow) {
      await recordFailurePersistent(adminClient, rateKey);
      return jsonResponse({ error: "Invalid credentials." }, 401);
    }

    const payload = getRowPayload(matchedRow);
    const nowIso = new Date().toISOString();
    if (upgradeTarget && upgradeField) {
      const uPayload = getRowPayload(upgradeTarget);
      const newHash = await hashPbkdf2(secret);
      const updatePatch: Record<string, unknown> = { updated_at: nowIso };
      if (upgradeField === "pin") {
        uPayload.pinHash = newHash;
        uPayload.pin = "";
        uPayload.hasPin = true;
        updatePatch.pin = "";
      } else if (upgradeField === "parentAccess") {
        uPayload.parentAccessPasswordHash = newHash;
        uPayload.parentAccessPassword = "";
        uPayload.hasParentPin = true;
        updatePatch.parent_access_password = "";
      } else {
        uPayload.passwordHash = newHash;
        uPayload.password = "";
        uPayload.hasPassword = true;
        uPayload.passwordUpdatedAt = uPayload.passwordUpdatedAt || nowIso;
        updatePatch.password = "";
      }
      updatePatch.data = uPayload;
      await adminClient
        .from("users")
        .update(updatePatch)
        .eq("id", String(upgradeTarget.id))
        .eq("tenant_id", tenantId);
      if (String(upgradeTarget.id) === String(matchedRow.id)) {
        Object.assign(payload, uPayload);
      }
    }

    await clearFailurePersistent(adminClient, rateKey);
    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const userAgent = (req.headers.get("user-agent") || "").slice(0, 240);
    const deviceMeta = resolveDeviceMeta(body.deviceLabel, body.platform, userAgent);
    const callerDeviceId = await resolveCallerDeviceId(
      body.deviceId,
      userAgent,
      deviceMeta.deviceLabel
    );
    const resolvedTenantId = String(matchedRow.tenant_id || tenantId);
    const resolvedUserId = String(matchedRow.id);
    const userRevokedBeforeMs = Math.max(
      Number(matchedRow.session_revoked_before || 0),
      Number(payload.sessionRevokedBefore || 0)
    );

    let sessionId = `${matchedRole === "parent" ? "psess" : "ssess"}-${crypto.randomUUID()}`;

    if (matchedRole === "parent") {
      // STRICT SINGLE-DEVICE POLICY FOR PARENTS:
      // Block login on a second device while an active, unrevoked, non-expired session exists elsewhere.
      const expiryCutoffIso = new Date(nowMs - JWT_TTL_SECONDS * 1000).toISOString();
      const { data: activeSessions, error: sessQueryErr } = await adminClient
        .from("user_sessions")
        .select("id, device_id, device_label, created_at, last_seen_at")
        .eq("tenant_id", resolvedTenantId)
        .eq("user_id", resolvedUserId)
        .is("revoked_at", null)
        .gt("last_seen_at", expiryCutoffIso)
        .order("last_seen_at", { ascending: false });

      if (sessQueryErr) {
        return jsonResponse({ error: "Session verification unavailable." }, 503);
      }

      const validActive = (Array.isArray(activeSessions) ? activeSessions : []).filter((s) => {
        const createdMs = Date.parse(String((s as Record<string, unknown>).created_at || ""));
        if (userRevokedBeforeMs > 0 && Number.isFinite(createdMs) && createdMs < userRevokedBeforeMs) {
          return false;
        }
        return true;
      }) as Array<{
        id: string;
        device_id?: string | null;
        device_label?: string | null;
        created_at?: string;
        last_seen_at?: string;
      }>;

      const otherDeviceSession = validActive.find(
        (s) => s.device_id && s.device_id !== callerDeviceId
      );
      if (otherDeviceSession) {
        const otherLabel = otherDeviceSession.device_label || "another device";
        return jsonResponse(
          {
            error: `This parent account is already logged in on another device (${otherLabel}). Please log out from that device first, or contact the school office to release your device.`,
            code: "PARENT_DEVICE_LOCKED",
            activeDeviceLabel: otherLabel,
          },
          409
        );
      }

      const sameDeviceSession = validActive.find((s) => s.device_id === callerDeviceId);
      if (sameDeviceSession) {
        sessionId = sameDeviceSession.id;
        await adminClient
          .from("user_sessions")
          .update({
            last_seen_at: nowIso,
            device_label: deviceMeta.deviceLabel,
            platform: deviceMeta.platform,
            user_agent: userAgent,
          })
          .eq("id", sessionId)
          .eq("user_id", resolvedUserId);
      } else {
        await adminClient.from("user_sessions").insert({
          id: sessionId,
          tenant_id: resolvedTenantId,
          user_id: resolvedUserId,
          device_id: callerDeviceId,
          device_label: deviceMeta.deviceLabel,
          platform: deviceMeta.platform,
          user_agent: userAgent,
          created_at: nowIso,
          last_seen_at: nowIso,
          revoked_at: null,
        });
      }
    } else {
      // STAFF ACCOUNTS (admin, superadmin, principal, vice_principal, accountant, teacher, etc.):
      // Multi-device login is explicitly ALLOWED — never block or evict other active staff devices.
      try {
        await adminClient.from("user_sessions").insert({
          id: sessionId,
          tenant_id: resolvedTenantId,
          user_id: resolvedUserId,
          device_id: callerDeviceId,
          device_label: deviceMeta.deviceLabel,
          platform: deviceMeta.platform,
          user_agent: userAgent,
          created_at: nowIso,
          last_seen_at: nowIso,
          revoked_at: null,
        });
      } catch {
        // Non-blocking audit record for staff multi-device logins
      }
    }

    const activeStudentIds =
      matchedRole === "parent"
        ? getRowStudentIds(matchedRow).filter((sid) => {
            const stu = rowById.get(sid);
            return Boolean(stu && isActiveEnrolledStudent(stu));
          })
        : getRowStudentIds(matchedRow);
    const token = await signHs256Jwt(
      {
        aud: "authenticated",
        role: "authenticated",
        sub: resolvedUserId,
        tenant_id: resolvedTenantId,
        bls_role: matchedRole,
        school_id: String(matchedRow.school_id || ""),
        student_ids: activeStudentIds,
        sid: sessionId,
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

  if (action === "logout") {
    const authRes = await authenticateCaller();
    if (!authRes.ok) return authRes.response;
    const claimSid = typeof authRes.claims.sid === "string" ? authRes.claims.sid.trim() : "";
    const nowIso = new Date().toISOString();
    if (claimSid) {
      await adminClient
        .from("user_sessions")
        .update({ revoked_at: nowIso })
        .eq("id", claimSid)
        .eq("user_id", String(authRes.row.id))
        .eq("tenant_id", String(authRes.row.tenant_id || authRes.claims.tenant_id));
    }
    return jsonResponse({ ok: true });
  }

  if (action === "revoke_user_sessions") {
    const authRes = await authenticateCaller();
    if (!authRes.ok) return authRes.response;
    if (!PRIVILEGED_ROLES.has(authRes.role)) {
      return jsonResponse(
        { error: "Forbidden: only admin or superadmin may release user device sessions." },
        403
      );
    }
    const targetUserId = String(body.targetUserId || "").trim();
    if (!targetUserId) {
      return jsonResponse({ error: "targetUserId is required." }, 400);
    }
    const callerTenant = String(authRes.claims.tenant_id);
    const targetTenant =
      authRes.role === "superadmin" &&
      typeof body.targetTenantId === "string" &&
      body.targetTenantId.trim()
        ? body.targetTenantId.trim()
        : callerTenant;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const revokedCount = await revokeServerSessionsForUser(targetTenant, targetUserId, nowIso);
    const { data: targetRow } = await adminClient
      .from("users")
      .select("data")
      .eq("id", targetUserId)
      .eq("tenant_id", targetTenant)
      .maybeSingle();
    if (targetRow) {
      const tData = getRowPayload(targetRow as Record<string, unknown>);
      tData.sessionRevokedBefore = nowMs;
      await adminClient
        .from("users")
        .update({ session_revoked_before: nowMs, data: tData, updated_at: nowIso })
        .eq("id", targetUserId)
        .eq("tenant_id", targetTenant);
    }
    return jsonResponse({ ok: true, revokedCount, sessionRevokedBefore: nowMs });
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
        sid: typeof authRes.claims.sid === "string" ? authRes.claims.sid : undefined,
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
      await clearFailurePersistent(adminClient, rateKey);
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

    await revokeServerSessionsForUser(targetTenant, requestedTargetId, nowIso);

    if (!isSelfChange) {
      return jsonResponse({
        ok: true,
        user: sanitizeUserPayload({ ...targetRow, data: targetData }),
      });
    }

    const nowSec = Math.floor(nowMs / 1000);
    const nextSessionId = `${authRes.role === "parent" ? "psess" : "ssess"}-${crypto.randomUUID()}`;
    const userAgent = (req.headers.get("user-agent") || "").slice(0, 240);
    const deviceMeta = resolveDeviceMeta(body.deviceLabel, body.platform, userAgent);
    const callerDeviceId = await resolveCallerDeviceId(
      body.deviceId,
      userAgent,
      deviceMeta.deviceLabel
    );
    try {
      await adminClient.from("user_sessions").insert({
        id: nextSessionId,
        tenant_id: targetTenant,
        user_id: String(targetRow.id),
        device_id: callerDeviceId,
        device_label: deviceMeta.deviceLabel,
        platform: deviceMeta.platform,
        user_agent: userAgent,
        created_at: nowIso,
        last_seen_at: nowIso,
        revoked_at: null,
      });
    } catch {
      // Non-fatal
    }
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
        sid: nextSessionId,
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
