import { createClient, SupabaseClient } from '@supabase/supabase-js';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || '';
const SUPABASE_KEY =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  '';

const isTestEnv =
  typeof process !== 'undefined' &&
  Boolean(process.env?.VITEST || process.env?.NODE_ENV === 'test');

export const isSupabaseConfigured = (): boolean =>
  Boolean(!isTestEnv && SUPABASE_URL && SUPABASE_KEY);

const SUPABASE_FETCH_TIMEOUT_MS = 15_000;

function createFetchWithTimeout(timeoutMs: number = SUPABASE_FETCH_TIMEOUT_MS): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const controller = new AbortController();
    const externalSignal = init?.signal;

    const onExternalAbort = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const timeoutId = setTimeout(() => {
      controller.abort(new Error(`Supabase request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
      return await fetch(input, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  };
}

let cachedClient: SupabaseClient | null = null;
let cachedAccessToken: string | null = null;

export function getSupabaseAccessToken(): string | null {
  return cachedAccessToken;
}

/**
 * Updates the Authorization Bearer JWT used by PostgREST and Realtime
 * when Phase D server-side auth (`bls-auth`) is active.
 * Pass `null` on logout to revert cleanly to the publishable/anon key.
 * Cleanly disconnects channels on the previous client instance to prevent leaked WebSockets.
 */
export function setSupabaseAccessToken(jwt: string | null): void {
  const normalized = jwt && jwt.trim() ? jwt.trim() : null;
  if (normalized === cachedAccessToken) return;
  const previousClient = cachedClient;
  cachedAccessToken = normalized;
  cachedClient = null;
  if (previousClient) {
    try {
      void previousClient.removeAllChannels().catch(() => {});
    } catch {
      /* ignore teardown warning */
    }
    try {
      previousClient.realtime?.disconnect?.();
    } catch {
      /* ignore disconnect warning */
    }
  }
}

/**
 * Returns the shared Supabase client when VITE_SUPABASE_URL and publishable key
 * are configured outside isolated unit test runs.
 */
export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!cachedClient) {
    const extraHeaders: Record<string, string> = {};
    if (cachedAccessToken) {
      extraHeaders.Authorization = `Bearer ${cachedAccessToken}`;
    }
    cachedClient = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      global: {
        headers: extraHeaders,
        fetch: createFetchWithTimeout(),
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    });
    if (cachedAccessToken) {
      try {
        cachedClient.realtime.setAuth(cachedAccessToken);
      } catch {
        /* ignore realtime auth setup warning */
      }
    }
  }
  return cachedClient;
}
