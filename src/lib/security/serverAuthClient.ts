import type { User } from '@/types';

const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  '';

export const isServerAuthEnabled = (): boolean =>
  Boolean(
    import.meta.env.VITE_ENABLE_SERVER_AUTH === 'true' &&
      SUPABASE_URL &&
      SUPABASE_KEY
  );

export interface ServerAuthResult {
  ok: boolean;
  token?: string;
  expiresAt?: number;
  user?: User;
  error?: string;
  unavailable?: boolean;
}

export interface ServerActivationBundle {
  payload_b64: string;
  signature_hex: string;
  public_key_hex: string;
  key_version?: string;
}

let inMemoryServerJwt: string | null = null;
let inMemoryJwtExpiresAt = 0;

export function setInMemoryServerJwt(token: string | null, expiresAt = 0): void {
  inMemoryServerJwt = token && token.trim() ? token.trim() : null;
  inMemoryJwtExpiresAt = inMemoryServerJwt ? expiresAt : 0;
}

export function getInMemoryServerJwt(): string | null {
  if (!inMemoryServerJwt) return null;
  if (inMemoryJwtExpiresAt > 0 && Date.now() >= inMemoryJwtExpiresAt - 30_000) {
    return null;
  }
  return inMemoryServerJwt;
}

async function callEdgeFunction<T>(
  fnName: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
  bearerToken?: string | null
): Promise<{ status: number; data: T | null; networkError?: boolean }> {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return { status: 0, data: null, networkError: true };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const headers: Record<string, string> = {
      apikey: SUPABASE_KEY,
      'Content-Type': 'application/json',
    };
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    } else {
      headers.Authorization = `Bearer ${SUPABASE_KEY}`;
    }
    const resp = await fetch(`${SUPABASE_URL}/functions/v1/${fnName}`, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      signal: controller.signal,
    });
    const data = (await resp.json().catch(() => null)) as T | null;
    return { status: resp.status, data };
  } catch {
    return { status: 0, data: null, networkError: true };
  } finally {
    clearTimeout(timeout);
  }
}

export async function loginWithServerAuth(
  identifier: string,
  password: string,
  tenantId: string
): Promise<ServerAuthResult> {
  if (!isServerAuthEnabled()) {
    return { ok: false, unavailable: true };
  }
  const res = await callEdgeFunction<{
    token?: string;
    expiresAt?: number;
    user?: User;
    error?: string;
    code?: string;
  }>('bls-auth', 'POST', { action: 'login', identifier, password, tenantId });

  if (res.networkError || res.status === 503 || res.status === 404) {
    return { ok: false, unavailable: true, error: res.data?.error };
  }
  if (res.status !== 200 || !res.data?.token) {
    return { ok: false, error: res.data?.error || 'Server authentication failed.' };
  }
  setInMemoryServerJwt(res.data.token, res.data.expiresAt || 0);
  return {
    ok: true,
    token: res.data.token,
    expiresAt: res.data.expiresAt,
    user: res.data.user,
  };
}

export async function changePasswordOnServer(
  newPassword: string
): Promise<ServerAuthResult> {
  const token = getInMemoryServerJwt();
  if (!isServerAuthEnabled() || !token) {
    return { ok: false, unavailable: true };
  }
  const res = await callEdgeFunction<{
    token?: string;
    expiresAt?: number;
    user?: User;
    error?: string;
  }>('bls-auth', 'POST', { action: 'change_password', newPassword }, token);

  if (res.networkError || res.status === 503 || res.status === 404) {
    return { ok: false, unavailable: true };
  }
  if (res.status !== 200 || !res.data?.token) {
    return { ok: false, error: res.data?.error || 'Failed to rotate password on server.' };
  }
  setInMemoryServerJwt(res.data.token, res.data.expiresAt || 0);
  return {
    ok: true,
    token: res.data.token,
    expiresAt: res.data.expiresAt,
    user: res.data.user,
  };
}

export async function requestServerActivationToken(input: {
  school_id: string;
  user_id: string;
  name: string;
  role: string;
  permissions: string[];
  device_id?: string;
  validity_days?: number;
}): Promise<{ ok: boolean; bundle?: ServerActivationBundle; error?: string; unavailable?: boolean }> {
  const token = getInMemoryServerJwt();
  if (!isServerAuthEnabled() || !token) {
    return { ok: false, unavailable: true };
  }
  const res = await callEdgeFunction<{
    bundle?: ServerActivationBundle;
    error?: string;
  }>('bls-activation', 'POST', input as unknown as Record<string, unknown>, token);

  if (res.networkError || res.status === 503 || res.status === 404) {
    return { ok: false, unavailable: true, error: res.data?.error };
  }
  if (res.status !== 200 || !res.data?.bundle) {
    return { ok: false, error: res.data?.error || 'Server activation signing failed.' };
  }
  return { ok: true, bundle: res.data.bundle };
}
