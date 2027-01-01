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
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-bls-push-secret",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

const CORS_HEADERS: Record<string, string> = buildCorsHeaders();

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

interface PushRequestBody {
  action?: "register" | "unregister" | "send";
  tenantId?: string;
  userId?: string;
  userRole?: string;
  platform?: "android" | "web" | "ios";
  token?: string;
  deviceLabel?: string;
  studentId?: string;
  userIds?: string[];
  title?: string;
  body?: string;
  type?: string;
  urgent?: boolean;
  url?: string;
}

// IMPORTANT: Configure BLS_PUSH_SECRET and/or BLS_JWT_SECRET (or SUPABASE_JWT_SECRET)
// in Supabase Edge Function secrets BEFORE deploying/enforcing this function live.
// This function fails closed with HTTP 401 when caller authentication is missing or invalid.
const STAFF_SEND_ROLES = new Set([
  "superadmin",
  "admin",
  "principal",
  "vice_principal",
  "accountant",
  "teacher",
]);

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

function sanitizeSafeRelativeUrl(raw?: string): string {
  if (typeof raw !== "string") return "/parent/dashboard";
  const trimmed = raw.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) {
    return trimmed;
  }
  return "/parent/dashboard";
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(cleaned);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

let cachedGoogleToken: { token: string; expiresAt: number } | null = null;

async function getGoogleAccessToken(sa: ServiceAccount): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedGoogleToken && cachedGoogleToken.expiresAt > nowSec + 60) {
    return cachedGoogleToken.token;
  }

  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );
  const unsigned = `${header}.${claim}`;

  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      new TextEncoder().encode(unsigned)
    )
  );
  const jwt = `${unsigned}.${base64UrlEncode(sig)}`;

  const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  if (!tokenResp.ok) {
    const errText = await tokenResp.text().catch(() => "");
    throw new Error(`Google OAuth token exchange failed (${tokenResp.status}): ${errText.slice(0, 160)}`);
  }
  const tokenJson = (await tokenResp.json()) as { access_token: string; expires_in?: number };
  cachedGoogleToken = {
    token: tokenJson.access_token,
    expiresAt: nowSec + (tokenJson.expires_in || 3600),
  };
  return cachedGoogleToken.token;
}

function getServiceAccount(): ServiceAccount | null {
  const raw = Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON")?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ServiceAccount>;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) return null;
    return {
      project_id: parsed.project_id,
      client_email: parsed.client_email,
      private_key: parsed.private_key.replace(/\\n/g, "\n"),
    };
  } catch {
    return null;
  }
}

Deno.serve(async (req: Request) => {
  const jsonResponse = (body: Record<string, unknown>, status = 200) =>
    _jsonResponse(body, status, req);
  const jsonResponseForReq = jsonResponse;
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: buildCorsHeaders(req) });
  }
  if (req.method !== "POST") {
    return jsonResponseForReq({ ok: false, error: "Method not allowed" }, 405);
  }

  // Authenticate caller: accept either constant-time x-bls-push-secret OR verified HS256 JWT.
  // Fails closed with HTTP 401 when secrets are missing or verification fails.
  const expectedPushSecret = (Deno.env.get("BLS_PUSH_SECRET") || "").trim();
  const providedPushSecret = (req.headers.get("x-bls-push-secret") || "").trim();
  const secretAuthenticated = Boolean(
    expectedPushSecret &&
      providedPushSecret &&
      timingSafeEqualStr(providedPushSecret, expectedPushSecret)
  );

  let jwtClaims: Record<string, unknown> | null = null;
  if (!secretAuthenticated) {
    const authHeader = (req.headers.get("authorization") || "").trim();
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
    const jwtSecret = (
      Deno.env.get("BLS_JWT_SECRET") ||
      Deno.env.get("SUPABASE_JWT_SECRET") ||
      ""
    ).trim();
    if (bearerMatch && jwtSecret) {
      jwtClaims = await verifyHs256Jwt(bearerMatch[1].trim(), jwtSecret);
    }
  }

  if (!secretAuthenticated && !jwtClaims) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ ok: false, error: "Supabase service credentials missing" }, 500);
  }

  let body: PushRequestBody;
  try {
    body = (await req.json()) as PushRequestBody;
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON payload" }, 400);
  }

  const action = body.action || "send";
  const tenantId = (body.tenantId || "").trim();
  if (!tenantId) {
    return jsonResponse({ ok: false, error: "tenantId is required" }, 400);
  }

  const jwtSub = jwtClaims ? String(jwtClaims.sub || "").trim() : "";
  const jwtRole = jwtClaims
    ? String(jwtClaims.bls_role || jwtClaims.role || "").trim().toLowerCase()
    : "";
  const jwtTenantId = jwtClaims ? String(jwtClaims.tenant_id || "").trim() : "";

  if (jwtClaims && jwtRole !== "superadmin" && jwtTenantId !== tenantId) {
    return jsonResponse({ ok: false, error: "Forbidden: tenant mismatch" }, 403);
  }

  const sb = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  // 1. Register / refresh device token
  if (action === "register") {
    const userId = (body.userId || "").trim();
    const token = (body.token || "").trim();
    const platform = body.platform === "android" || body.platform === "ios" ? body.platform : "web";
    if (!userId || !token || token.length < 20) {
      return jsonResponse({ ok: false, error: "Valid userId and token are required" }, 400);
    }
    if (jwtClaims && (!jwtSub || userId !== jwtSub)) {
      return jsonResponse({ ok: false, error: "Forbidden: userId mismatch" }, 403);
    }

    const rowId = `pt-${platform}-${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const { error } = await sb.from("device_push_tokens").upsert(
      {
        id: rowId,
        tenant_id: tenantId,
        user_id: userId,
        user_role: (body.userRole || "parent").trim(),
        platform,
        token,
        device_label: (body.deviceLabel || "").slice(0, 120) || null,
        is_active: true,
        last_seen_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: "tenant_id,token" }
    );
    if (error) {
      return jsonResponse({ ok: false, error: error.message }, 500);
    }
    return jsonResponse({ ok: true, registered: true });
  }

  // 2. Deactivate device token on logout (shared phone safety)
  if (action === "unregister") {
    const token = (body.token || "").trim();
    if (!token) {
      return jsonResponse({ ok: false, error: "token is required" }, 400);
    }
    let q = sb
      .from("device_push_tokens")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId)
      .eq("token", token);
    if (jwtClaims && jwtRole !== "superadmin" && jwtRole !== "admin" && jwtSub) {
      q = q.eq("user_id", jwtSub);
    }
    await q;
    return jsonResponse({ ok: true, unregistered: true });
  }

  // 3. Send background FCM push notification
  if (jwtClaims && !STAFF_SEND_ROLES.has(jwtRole)) {
    return jsonResponse({ ok: false, error: "Forbidden: insufficient role to send push notifications" }, 403);
  }
  const title = (body.title || "").trim();
  const messageBody = (body.body || "").trim();
  if (!title || !messageBody) {
    return jsonResponse({ ok: false, error: "title and body are required" }, 400);
  }

  const sa = getServiceAccount();
  if (!sa) {
    return jsonResponse({
      ok: false,
      skipped: true,
      reason: "fcm_not_configured",
      detail: "Add FIREBASE_SERVICE_ACCOUNT_JSON secret in Supabase Edge Functions.",
    });
  }

  const targetUserIds = new Set<string>(
    Array.isArray(body.userIds) ? body.userIds.map((u) => String(u).trim()).filter(Boolean) : []
  );

  // Resolve all linked active parent accounts for studentId
  if (body.studentId) {
    const studentId = body.studentId.trim();
    const { data: parents } = await sb
      .from("users")
      .select("id, data")
      .eq("tenant_id", tenantId)
      .eq("role", "parent");
    if (Array.isArray(parents)) {
      for (const row of parents) {
        const d = (row.data || {}) as Record<string, unknown>;
        if (d.isArchived === true || d.status === "inactive") continue;
        const linked = Array.isArray(d.studentIds) ? d.studentIds.map(String) : [];
        if (linked.includes(studentId)) {
          targetUserIds.add(String(row.id));
        }
      }
    }
  }

  if (targetUserIds.size === 0) {
    return jsonResponse({ ok: true, sent: 0, skipped: 0, reason: "no_target_users" });
  }

  const { data: tokenRows, error: tokenErr } = await sb
    .from("device_push_tokens")
    .select("id, token, platform")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .in("user_id", Array.from(targetUserIds));

  if (tokenErr) {
    return jsonResponse({ ok: false, error: tokenErr.message }, 500);
  }
  if (!tokenRows || tokenRows.length === 0) {
    return jsonResponse({ ok: true, sent: 0, skipped: 0, reason: "no_active_tokens" });
  }

  let accessToken: string;
  try {
    accessToken = await getGoogleAccessToken(sa);
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err instanceof Error ? err.message : "OAuth failed" },
      502
    );
  }

  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`;
  const targetUrl = sanitizeSafeRelativeUrl(body.url);
  const isUrgent = Boolean(body.urgent || body.type === "absent" || body.type === "fee");
  let sent = 0;
  let failed = 0;
  const deadTokens: string[] = [];

  for (const row of tokenRows) {
    const fcmPayload = {
      message: {
        token: row.token,
        notification: {
          title,
          body: messageBody,
        },
        data: {
          title,
          body: messageBody,
          type: body.type || "general",
          urgent: isUrgent ? "true" : "false",
          url: targetUrl,
          studentId: body.studentId || "",
        },
        android: {
          priority: "high",
          ttl: "86400s",
          notification: {
            channel_id: "bls_alerts",
            sound: "default",
            default_vibrate_timings: true,
            notification_priority: isUrgent ? "PRIORITY_MAX" : "PRIORITY_HIGH",
          },
        },
        webpush: {
          headers: {
            Urgency: "high",
          },
          notification: {
            title,
            body: messageBody,
            icon: "/android-chrome-192x192.png",
            badge: "/android-chrome-192x192.png",
            requireInteraction: isUrgent,
          },
          fcm_options: {
            link: targetUrl,
          },
        },
      },
    };

    try {
      const resp = await fetch(fcmUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(fcmPayload),
      });
      if (resp.ok) {
        sent += 1;
      } else {
        failed += 1;
        const txt = await resp.text().catch(() => "");
        if (txt.includes("UNREGISTERED") || txt.includes("registration-token-not-registered")) {
          deadTokens.push(row.token);
        }
      }
    } catch {
      failed += 1;
    }
  }

  if (deadTokens.length > 0) {
    await sb
      .from("device_push_tokens")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId)
      .in("token", deadTokens);
  }

  return jsonResponse({
    ok: true,
    sent,
    failed,
    deactivatedStaleTokens: deadTokens.length,
  });
});
