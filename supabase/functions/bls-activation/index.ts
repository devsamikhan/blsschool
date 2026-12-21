import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { ed25519 } from "npm:@noble/curves@1.8.1/ed25519";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": Deno.env.get("BLS_ALLOWED_ORIGIN") || "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const AUTHORIZED_SIGNER_ROLES = new Set(["admin", "principal", "superadmin"]);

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
    const exp = Number(payload.exp ?? 0);
    if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return null;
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
  if (!claims) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  const callerRole = String(claims.bls_role || "").toLowerCase();
  const callerTenant = String(claims.tenant_id || "");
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
  if (callerRole !== "superadmin" && targetSchoolId !== callerTenant) {
    return jsonResponse({ error: "Cross-tenant token issuance denied." }, 403);
  }

  const validityDays = Math.min(Math.max(Number(body.validity_days ?? 365), 1), 1095);
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    token_id: `tok-v2-${crypto.randomUUID()}`,
    school_id: targetSchoolId,
    user_id: String(body.user_id || "").trim(),
    name: String(body.name || "").trim(),
    role: String(body.role || "teacher").trim().toLowerCase(),
    permissions: Array.isArray(body.permissions) ? body.permissions.map(String) : [],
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
