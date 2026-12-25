import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { ed25519 } from "npm:@noble/curves@1.8.1/ed25519";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": Deno.env.get("BLS_ALLOWED_ORIGIN") || "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const AUTHORIZED_SIGNER_ROLES = new Set(["admin", "principal", "superadmin"]);

const ALLOWED_PROVISIONABLE_ROLES = new Set([
  "superadmin",
  "admin",
  "principal",
  "vice_principal",
  "accountant",
  "teacher",
  "parent",
  "student",
]);

const ALLOWED_PERMISSION_KEYS = new Set([
  "users.view",
  "users.create",
  "users.edit",
  "users.archive",
  "users.reset_credentials",
  "users.manage_permissions",
  "approvals.review",
  "fees.collect",
  "fees.waive",
  "salary.disburse",
  "attendance.unlock",
  "reports.export",
]);

const DEFAULT_ROLE_PERMISSIONS: Record<string, string[]> = {
  superadmin: [...ALLOWED_PERMISSION_KEYS],
  admin: [...ALLOWED_PERMISSION_KEYS],
  principal: [
    "users.view",
    "users.create",
    "users.edit",
    "users.archive",
    "users.reset_credentials",
    "attendance.unlock",
    "reports.export",
    "approvals.review",
  ],
  vice_principal: ["users.view", "fees.collect", "attendance.unlock", "reports.export"],
  accountant: ["users.view", "fees.collect", "salary.disburse", "reports.export"],
  teacher: ["users.view", "reports.export"],
  parent: [],
  student: [],
};

function getEffectiveCallerPermissions(
  role: string,
  rawPermissions: unknown,
  rawRevoked?: unknown
): Set<string> {
  const defaults = DEFAULT_ROLE_PERMISSIONS[role] || [];
  const denied = new Set<string>();
  const allowed = new Set<string>();

  if (Array.isArray(rawRevoked)) {
    for (const p of rawRevoked) {
      if (typeof p === "string" && ALLOWED_PERMISSION_KEYS.has(p.trim())) {
        denied.add(p.trim());
      }
    }
  }

  if (Array.isArray(rawPermissions)) {
    for (const entry of rawPermissions) {
      if (typeof entry !== "string") continue;
      const trimmed = entry.trim();
      if (trimmed.startsWith("!")) {
        const key = trimmed.slice(1);
        if (ALLOWED_PERMISSION_KEYS.has(key)) denied.add(key);
      } else if (ALLOWED_PERMISSION_KEYS.has(trimmed)) {
        allowed.add(trimmed);
      }
    }
  }

  const base =
    role === "superadmin"
      ? new Set([...defaults, ...allowed])
      : role === "admin"
        ? allowed.size > 0
          ? allowed
          : new Set(defaults)
        : Array.isArray(rawPermissions)
          ? allowed
          : new Set(defaults);

  for (const key of denied) base.delete(key);
  return base;
}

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
  const ba = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ba.length !== bb.length) return false;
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
  const expected = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${headerB64}.${payloadB64}`)
    )
  );
  if (!timingSafeEqualStr(base64UrlEncode(expected), sigB64)) return null;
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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  const privKeyHex = (Deno.env.get("BLS_ED25519_PRIVATE_KEY_HEX") || "").trim();
  const jwtSecret = Deno.env.get("BLS_JWT_SECRET") || Deno.env.get("SUPABASE_JWT_SECRET") || "";

  if (!/^[0-9a-fA-F]{64}$/.test(privKeyHex)) {
    return jsonResponse(
      {
        error: "Server Ed25519 signing key is not configured. Set BLS_ED25519_PRIVATE_KEY_HEX.",
        code: "SIGNING_KEY_NOT_CONFIGURED",
      },
      503
    );
  }

  const privKey = hexToBytes(privKeyHex);
  const pubKeyHex = bytesToHex(ed25519.getPublicKey(privKey));

  // Public key discovery endpoint (safe — public key only)
  if (req.method === "GET") {
    return jsonResponse({
      ok: true,
      version: "v2",
      public_key_hex: pubKeyHex,
    });
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  if (!jwtSecret) {
    return jsonResponse({ error: "BLS_JWT_SECRET is not configured." }, 503);
  }

  const authHeader = req.headers.get("authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const claims = bearer ? await verifyHs256Jwt(bearer, jwtSecret) : null;
  if (!claims || typeof claims.sub !== "string" || !claims.sub.trim()) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  let callerRole = String(claims.bls_role || "").trim().toLowerCase();
  let callerTenant = String(claims.tenant_id || "").trim();
  const callerIatMs = Number(claims.iat) * 1000;
  let callerEffectivePermissions = getEffectiveCallerPermissions(callerRole, undefined);

  // Verify live caller status, archival state, role, and revocation cutoff when DB is available
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (supabaseUrl && serviceRoleKey) {
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: callerRow, error: callerErr } = await adminClient
      .from("users")
      .select("id, role, tenant_id, status, is_archived, permissions, session_revoked_before, data")
      .eq("id", claims.sub)
      .eq("tenant_id", callerTenant)
      .maybeSingle();

    if (callerErr || !callerRow) {
      return jsonResponse({ error: "Unauthorized: caller account not found." }, 401);
    }

    const callerData = (callerRow.data && typeof callerRow.data === "object"
      ? callerRow.data
      : {}) as Record<string, unknown>;
    const liveStatus = String(callerData.status ?? callerRow.status ?? "active").toLowerCase();
    const liveArchived = Boolean(callerData.isArchived ?? callerRow.is_archived ?? false);
    const liveRole = String(callerData.role ?? callerRow.role ?? "").trim().toLowerCase();
    const revokedBefore = Math.max(
      Number(callerRow.session_revoked_before || 0),
      Number(callerData.sessionRevokedBefore || 0)
    );

    if (liveArchived || liveStatus !== "active") {
      return jsonResponse({ error: "Unauthorized: caller account is inactive or archived." }, 401);
    }
    if (revokedBefore > 0 && callerIatMs < revokedBefore) {
      return jsonResponse({ error: "Unauthorized: caller session has been revoked." }, 401);
    }
    if (liveRole !== callerRole) {
      return jsonResponse({ error: "Unauthorized: caller role changed; please sign in again." }, 401);
    }

    callerRole = liveRole;
    callerTenant = String(callerRow.tenant_id || callerTenant).trim();
    const livePerms = Array.isArray(callerData.permissions)
      ? callerData.permissions
      : Array.isArray(callerRow.permissions)
        ? callerRow.permissions
        : undefined;
    callerEffectivePermissions = getEffectiveCallerPermissions(
      callerRole,
      livePerms,
      callerData.revokedPermissions
    );
  }

  if (!AUTHORIZED_SIGNER_ROLES.has(callerRole)) {
    return jsonResponse({ error: "Forbidden: admin/principal/superadmin required." }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const targetSchoolId = String(body.school_id || callerTenant).trim();
  if (!targetSchoolId) {
    return jsonResponse({ error: "school_id is required." }, 400);
  }
  if (callerRole !== "superadmin" && targetSchoolId !== callerTenant) {
    return jsonResponse({ error: "Cross-tenant token issuance denied." }, 403);
  }

  const requestedRole = String(body.role || "teacher").trim().toLowerCase();
  if (!ALLOWED_PROVISIONABLE_ROLES.has(requestedRole)) {
    return jsonResponse({ error: `Unsupported target role '${requestedRole}'.` }, 400);
  }

  // Enforce strict role hierarchy & caller ceiling
  if (requestedRole === "superadmin" && callerRole !== "superadmin") {
    return jsonResponse(
      { error: "Forbidden: only superadmin may mint superadmin activation tokens." },
      403
    );
  }
  if (requestedRole === "admin" && callerRole === "principal") {
    return jsonResponse(
      { error: "Forbidden: principal may not mint admin activation tokens." },
      403
    );
  }

  // Validate permission keys against explicit allowlist & caller ceiling
  const rawRequestedPerms = Array.isArray(body.permissions)
    ? body.permissions.map((p) => String(p).trim()).filter(Boolean)
    : [];

  let validatedPermissions: string[] = [];
  if (rawRequestedPerms.length === 0) {
    validatedPermissions = (DEFAULT_ROLE_PERMISSIONS[requestedRole] || []).filter((p) =>
      callerEffectivePermissions.has(p)
    );
  } else if (
    rawRequestedPerms.some((p) => p.toLowerCase() === "all")
  ) {
    if (callerRole === "principal") {
      return jsonResponse(
        { error: "Forbidden: principal may not grant wildcard 'all' permissions." },
        403
      );
    }
    if (callerRole !== "superadmin" && callerRole !== "admin") {
      return jsonResponse({ error: "Forbidden: wildcard 'all' permissions denied." }, 403);
    }
    // Expand 'all' strictly to allowlisted keys within caller's own ceiling
    validatedPermissions = [...ALLOWED_PERMISSION_KEYS].filter((p) =>
      callerEffectivePermissions.has(p)
    );
  } else {
    const dedup = new Set<string>();
    for (const perm of rawRequestedPerms) {
      if (!ALLOWED_PERMISSION_KEYS.has(perm)) {
        return jsonResponse({ error: `Forbidden: unknown permission key '${perm}'.` }, 400);
      }
      if (!callerEffectivePermissions.has(perm)) {
        return jsonResponse(
          { error: `Forbidden: caller cannot grant permission '${perm}' beyond own ceiling.` },
          403
        );
      }
      dedup.add(perm);
    }
    validatedPermissions = [...dedup];
  }

  const validityDays = Math.min(Math.max(Number(body.validity_days ?? 365), 1), 1095);
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    token_id: `tok-v2-${crypto.randomUUID()}`,
    school_id: targetSchoolId,
    user_id: String(body.user_id || "").trim(),
    name: String(body.name || "").trim(),
    role: requestedRole,
    permissions: validatedPermissions,
    device_id: String(body.device_id || "ANY_AUTHORIZED_NODE").trim(),
    issued_at: nowSec,
    expires_at: nowSec + validityDays * 86400,
    key_version: "v2",
  };

  if (!payload.user_id || !payload.name) {
    return jsonResponse({ error: "user_id and name are required." }, 400);
  }

  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  let b64Binary = "";
  for (let i = 0; i < jsonBytes.length; i++) b64Binary += String.fromCharCode(jsonBytes[i]);
  const payloadB64 = btoa(b64Binary);
  const sigHex = bytesToHex(ed25519.sign(new TextEncoder().encode(payloadB64), privKey));

  return jsonResponse({
    bundle: {
      payload_b64: payloadB64,
      signature_hex: sigHex,
      public_key_hex: pubKeyHex,
      key_version: "v2",
    },
  });
});
