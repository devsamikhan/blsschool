import React, { useState, useEffect, useCallback, useRef } from 'react';
import { toast } from 'sonner';
import { SaaSTenant, User } from '../types';
import {
  loginUser as apiLoginUser,
  sanitizeUser,
  syncResourceFromSupabase,
} from '../lib/api';
import { reactiveStore } from '../lib/reactiveStore';
import { dispatchCustomEvent, EVENTS } from '../lib/events';
import { Cookies } from '../lib/CookieManager';
import { queryClient } from '../lib/queryClient';
import { channelRegistry } from '../lib/realtime';
import { setSupabaseAccessToken } from '../lib/supabase/client';
import {
  getInMemoryServerJwt,
  isServerAuthEnabled,
  loginWithServerAuth,
  logoutFromServerAuth,
  setInMemoryServerJwt,
} from '../lib/security/serverAuthClient';
import { AuthContext } from './AuthContext/AuthContext';
import { syncEngine } from '../lib/p2p/syncEngine';
import { tauriP2PEngine } from '../lib/p2p/tauriP2P';
import { timingSafeEqual } from '../lib/security/credentialCrypto';
import {
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  clearSaasMetadataCache,
  fetchAllSaasTenants,
  getActiveTenantId,
  getActiveTenantRecord,
  getDefaultTenantRecord,
  getEffectiveTenantStatus,
  getImpersonatedTenantId,
  getPlatformSuperAdminTenant,
  getTenantRecordById,
  normalizeTenantId,
  setActiveTenantId as persistActiveTenantId,
  setImpersonatedTenantId as persistImpersonatedTenantId,
} from '../lib/saas/tenantManager';

function isStudentActiveForParent(stu: User | undefined): boolean {
  if (!stu) return false;
  if ((stu as User & { deletedAt?: string | null }).deletedAt) return false;
  if (stu.isArchived || stu.status !== 'active') return false;
  if (stu.studentLifecycleStatus && stu.studentLifecycleStatus !== 'Active') return false;
  return true;
}

type UserWithCredentialFlags = User & {
  hasPassword?: boolean;
  hasPin?: boolean;
  hasParentPin?: boolean;
};

/**
 * Merges an authoritative store user record with virtual/session-only fields (parent regNo,
 * discovered sibling studentIds, tenantId, and credential presence flags) while enforcing
 * session revocation and parent-child lifecycle integrity.
 */
function resolveMergedSessionUser(
  fresh: User,
  currentSessionUser: User,
  allTenantUsers: User[],
  sessionIat: number
):
  | { ok: true; user: UserWithCredentialFlags }
  | { ok: false; reason: 'revoked' | 'no_active_child' | 'invalid' } {
  const isRevokedSession =
    Boolean(fresh.sessionRevokedBefore) && sessionIat < Number(fresh.sessionRevokedBefore);
  if (isRevokedSession) {
    return { ok: false, reason: 'revoked' };
  }

  const activeParentStudentIds =
    fresh.role === 'parent'
      ? Array.from(
          new Set([
            ...(Array.isArray(fresh.studentIds) ? fresh.studentIds : []),
            ...(Array.isArray(currentSessionUser.studentIds)
              ? currentSessionUser.studentIds
              : []),
          ])
        ).filter((sid) => isStudentActiveForParent(allTenantUsers.find((u) => u.id === sid)))
      : undefined;

  if (
    Boolean((fresh as User & { deletedAt?: string | null }).deletedAt) ||
    fresh.isArchived ||
    fresh.status !== 'active' ||
    fresh.role !== currentSessionUser.role
  ) {
    return { ok: false, reason: 'invalid' };
  }
  if (
    fresh.role !== 'superadmin' &&
    normalizeTenantId(fresh.tenantId || currentSessionUser.tenantId) !==
      normalizeTenantId(currentSessionUser.tenantId)
  ) {
    return { ok: false, reason: 'invalid' };
  }
  if (fresh.role === 'parent' && (!activeParentStudentIds || activeParentStudentIds.length === 0)) {
    return { ok: false, reason: 'no_active_child' };
  }

  const freshFlags = fresh as UserWithCredentialFlags;
  const mergedRaw: UserWithCredentialFlags = {
    ...fresh,
    ...(fresh.role === 'parent'
      ? {
          regNo: fresh.regNo || currentSessionUser.regNo,
          studentIds: activeParentStudentIds,
        }
      : {}),
    mustChangePassword: fresh.mustChangePassword ?? currentSessionUser.mustChangePassword,
    passwordUpdatedAt: fresh.passwordUpdatedAt || currentSessionUser.passwordUpdatedAt,
    tenantId:
      fresh.role === 'superadmin'
        ? SUPERADMIN_TENANT_ID
        : normalizeTenantId(fresh.tenantId || currentSessionUser.tenantId),
  };

  const clean = sanitizeUser(mergedRaw) as UserWithCredentialFlags;
  return {
    ok: true,
    user: {
      ...clean,
      hasPassword: Boolean(
        fresh.password || fresh.passwordHash || freshFlags.hasPassword || clean.hasPassword
      ),
      hasPin: Boolean(fresh.pin || fresh.pinHash || freshFlags.hasPin || clean.hasPin),
      hasParentPin: Boolean(
        fresh.parentAccessPassword || freshFlags.hasParentPin || clean.hasParentPin
      ),
    },
  };
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_SEAL_DOMAIN = 'bls-school-auth-seal-v1';

interface SealedSessionPayload {
  v: 1;
  id: string;
  role: User['role'];
  tenantId: string;
  iat: number;
  exp: number;
  nonce: string;
  seal: string;
}

function generateSessionNonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function computeSessionSeal(payload: {
  id: string;
  role: string;
  tenantId: string;
  iat: number;
  exp: number;
  nonce: string;
}): string {
  const input = `${SESSION_SEAL_DOMAIN}|${payload.nonce}|${payload.id}|${payload.role}|${payload.tenantId}|${payload.iat}|${payload.exp}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  h1 ^= h1 >>> 16;
  h1 = Math.imul(h1, 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h2 ^= h2 >>> 15;
  h2 = Math.imul(h2, 0xc2b2ae35);
  h2 ^= h2 >>> 16;
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function createSealedSessionToken(user: User, expOverride?: number, iatOverride?: number): string {
  const tenantId =
    user.role === 'superadmin' ? SUPERADMIN_TENANT_ID : normalizeTenantId(user.tenantId);
  const now = Date.now();
  const iat = iatOverride ?? now;
  const exp = expOverride ?? now + SESSION_TTL_MS;
  const nonce = generateSessionNonce();
  const seal = computeSessionSeal({
    id: user.id,
    role: user.role,
    tenantId,
    iat,
    exp,
    nonce,
  });
  const payload: SealedSessionPayload = {
    v: 1,
    id: user.id,
    role: user.role,
    tenantId,
    iat,
    exp,
    nonce,
    seal,
  };
  return btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
}

export function verifyAndUpgradeSessionToken(
  rawSession: string,
  user: User
): { valid: boolean; token: string; iat: number } {
  if (!rawSession || typeof rawSession !== 'string') {
    return { valid: false, token: '', iat: 0 };
  }

  let decoded = '';
  try {
    decoded = decodeURIComponent(escape(atob(rawSession)));
  } catch {
    try {
      decoded = atob(rawSession);
    } catch {
      return { valid: false, token: '', iat: 0 };
    }
  }

  const expectedTenantId =
    user.role === 'superadmin' ? SUPERADMIN_TENANT_ID : normalizeTenantId(user.tenantId);
  const now = Date.now();

  if (!decoded.trim().startsWith('{')) {
    // Reject legacy unsealed `${id}-${timestamp}` tokens to prevent session forgery
    return { valid: false, token: '', iat: 0 };
  }

  try {
    const parsed = JSON.parse(decoded) as Partial<SealedSessionPayload>;
    if (
      parsed.v !== 1 ||
      typeof parsed.id !== 'string' ||
      typeof parsed.role !== 'string' ||
      typeof parsed.tenantId !== 'string' ||
      typeof parsed.iat !== 'number' ||
      !Number.isFinite(parsed.iat) ||
      parsed.iat < 0 ||
      parsed.iat > now + 60_000 ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      parsed.iat > parsed.exp ||
      typeof parsed.nonce !== 'string' ||
      parsed.nonce.length < 16 ||
      typeof parsed.seal !== 'string'
    ) {
      return { valid: false, token: '', iat: 0 };
    }

    if (now > parsed.exp || parsed.exp - now > SESSION_TTL_MS + 60_000) {
      return { valid: false, token: '', iat: 0 };
    }

    if (
      parsed.id !== user.id ||
      parsed.role !== user.role ||
      parsed.tenantId !== expectedTenantId
    ) {
      return { valid: false, token: '', iat: 0 };
    }

    const expectedSeal = computeSessionSeal({
      id: parsed.id,
      role: parsed.role,
      tenantId: parsed.tenantId,
      iat: parsed.iat,
      exp: parsed.exp,
      nonce: parsed.nonce,
    });

    if (!timingSafeEqual(parsed.seal, expectedSeal)) {
      return { valid: false, token: '', iat: 0 };
    }

    return { valid: true, token: rawSession, iat: parsed.iat };
  } catch {
    return { valid: false, token: '', iat: 0 };
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isResumedSession, setIsResumedSession] = useState(false);
  const [activeTenantId, setActiveTenantIdState] = useState<string>(() => {
    try {
      const rawUser = localStorage.getItem('bls_user');
      if (rawUser) {
        const parsed = JSON.parse(rawUser) as { role?: string };
        if (parsed?.role === 'superadmin') {
          return getImpersonatedTenantId() || SUPERADMIN_TENANT_ID;
        }
      }
    } catch {
      /* ignore */
    }
    return getActiveTenantId();
  });
  const [activeTenant, setActiveTenant] = useState<SaaSTenant | null>(() => getActiveTenantRecord());
  const [impersonatedTenantId, setImpersonatedTenantIdState] = useState<string | null>(() =>
    getImpersonatedTenantId()
  );
  const lastTenantIdRef = useRef<string | null>(user?.tenantId || null);

  useEffect(() => {
    lastTenantIdRef.current = user?.tenantId || null;
    if (!user?.id) return;
    void import('../lib/notifications/fcmPushService')
      .then(({ registerDevicePushToken }) => registerDevicePushToken(user))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, user?.role, user?.tenantId]);

  const logout = useCallback(() => {
    const prevTenantId = lastTenantIdRef.current;
    // Release parent single-device lock on server BEFORE clearing the in-memory JWT
    void logoutFromServerAuth();
    void import('../lib/notifications/fcmPushService')
      .then(({ unregisterDevicePushToken }) => unregisterDevicePushToken(prevTenantId))
      .catch(() => {});
    setUser(null);
    setInMemoryServerJwt(null);
    setSupabaseAccessToken(null);
    channelRegistry.disposeAll();
    localStorage.removeItem('bls_user');
    localStorage.removeItem('bls_session');
    localStorage.removeItem('bls_last_path');
    sessionStorage.removeItem('bls_initial_redirect');
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (
          key &&
          (key.startsWith('bls_cmd_recent_v1_') ||
            key.startsWith('bls_read_notifications_') ||
            key === 'bls_parent_selected_child' ||
            key.startsWith('bls_parent_hw_done_'))
        ) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        localStorage.removeItem(key);
      }
    } catch {
      /* ignore storage errors */
    }
    Cookies.remove('bls_user');
    Cookies.remove('bls_session');
    persistImpersonatedTenantId(null);
    persistActiveTenantId(null);
    setImpersonatedTenantIdState(null);
    setActiveTenantIdState(DEFAULT_TENANT_ID);
    setActiveTenant(getDefaultTenantRecord(DEFAULT_TENANT_ID));
    clearSaasMetadataCache();
    queryClient.clear();
    syncEngine.stop();
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
    dispatchCustomEvent(EVENTS.USER_CHANGE);
  }, []);

  const refreshTenantConfig = useCallback(async (): Promise<SaaSTenant | null> => {
    const currentImpersonated = getImpersonatedTenantId();
    let currentTenantId = getActiveTenantId();
    try {
      const rawStored = localStorage.getItem('bls_user');
      if (rawStored) {
        const parsedStored = JSON.parse(rawStored) as Partial<User>;
        if (parsedStored?.role === 'superadmin') {
          currentTenantId = currentImpersonated || SUPERADMIN_TENANT_ID;
        }
      }
    } catch {
      /* ignore */
    }
    setActiveTenantIdState(currentTenantId);
    setImpersonatedTenantIdState(currentImpersonated);

    if (currentTenantId === SUPERADMIN_TENANT_ID) {
      const platformTenant = getPlatformSuperAdminTenant();
      setActiveTenant(platformTenant);
      return platformTenant;
    }

    try {
      const tenants = await fetchAllSaasTenants();
      const matched =
        tenants.find((t) => normalizeTenantId(t.id) === currentTenantId) ||
        getTenantRecordById(currentTenantId);
      setActiveTenant(matched);

      const stored = localStorage.getItem('bls_user');
      if (stored) {
        const parsed = JSON.parse(stored) as User;
        const effectiveStatus = getEffectiveTenantStatus(matched);
        if (
          parsed &&
          parsed.role !== 'superadmin' &&
          (effectiveStatus === 'suspended' || effectiveStatus === 'archived')
        ) {
          toast.error(
            `Campus "${matched.schoolName}" has been ${effectiveStatus}. You have been signed out.`
          );
          logout();
          return { ...matched, status: effectiveStatus };
        }
      }
      return matched;
    } catch {
      const fallback = getTenantRecordById(currentTenantId);
      setActiveTenant(fallback);
      return fallback;
    }
  }, [logout]);

  const impersonateTenant = useCallback(
    async (tenantId: string) => {
      if (user?.role !== 'superadmin') {
        throw new Error('Only Platform SuperAdmin can impersonate a school campus.');
      }
      const normalized = normalizeTenantId(tenantId);
      persistImpersonatedTenantId(normalized);
      setImpersonatedTenantIdState(normalized);
      setActiveTenantIdState(normalized);
      clearSaasMetadataCache();
      queryClient.clear();
      reactiveStore.resetTenantRuntime(normalized);
      await reactiveStore.initSupabaseCloudSync().catch(() => {});
      await refreshTenantConfig();
      syncEngine.start(user.id, normalized);
      tauriP2PEngine.init(
        {
          id: user.id,
          role: user.role,
          schoolId: user.schoolId || 'SUP001',
          tenantId: normalized,
          name: user.name,
        },
        normalized
      );
      dispatchCustomEvent(EVENTS.USER_CHANGE);
    },
    [refreshTenantConfig, user]
  );

  const exitImpersonation = useCallback(async () => {
    persistImpersonatedTenantId(null);
    setImpersonatedTenantIdState(null);
    const fallbackTenantId =
      user?.role === 'superadmin' ? SUPERADMIN_TENANT_ID : getActiveTenantId();
    setActiveTenantIdState(fallbackTenantId);
    clearSaasMetadataCache();
    queryClient.clear();
    reactiveStore.resetTenantRuntime(fallbackTenantId);
    if (user?.role === 'superadmin') {
      syncEngine.stop();
    } else {
      await reactiveStore.initSupabaseCloudSync().catch(() => {});
      if (user) {
        syncEngine.start(user.id, fallbackTenantId);
        tauriP2PEngine.init(
          {
            id: user.id,
            role: user.role,
            schoolId: user.schoolId || 'SCH001',
            tenantId: fallbackTenantId,
            name: user.name,
          },
          fallbackTenantId
        );
      }
    }
    await refreshTenantConfig();
    dispatchCustomEvent(EVENTS.USER_CHANGE);
  }, [refreshTenantConfig, user]);

  useEffect(() => {
    const initAuth = async () => {
      const storedUser = localStorage.getItem('bls_user') || Cookies.get('bls_user');
      const storedSession = localStorage.getItem('bls_session') || Cookies.get('bls_session');

      if (storedUser && storedSession) {
        try {
          const parsed = JSON.parse(storedUser) as User;
          const isVirtualParentUser = Boolean(parsed?.id?.startsWith('parent-'));
          if (
            !parsed ||
            !parsed.id ||
            parsed.role === 'student' ||
            parsed.status === 'inactive' ||
            parsed.isArchived ||
            (isVirtualParentUser && parsed.role !== 'parent')
          ) {
            logout();
            setIsLoading(false);
            return;
          }

          const sessionCheck = verifyAndUpgradeSessionToken(storedSession, parsed);
          if (!sessionCheck.valid) {
            console.error('[Auth] Rejected unsealed, forged, or expired local session token.');
            toast.error('Your session token is invalid or expired. Please sign in again.');
            logout();
            setIsLoading(false);
            return;
          }
          if (
            parsed.sessionRevokedBefore &&
            sessionCheck.iat < Number(parsed.sessionRevokedBefore)
          ) {
            logout();
            setIsLoading(false);
            return;
          }

          // When server auth is enabled, NEVER trust localStorage roles without verifying the server JWT.
          let serverVerifiedUser: User | null = null;
          if (isServerAuthEnabled()) {
            const serverJwt = getInMemoryServerJwt();
            if (!serverJwt) {
              console.error(
                '[Auth] VITE_ENABLE_SERVER_AUTH is enabled, but no verified server JWT is present in memory.'
              );
              toast.error('Server session expired. Please sign in again.');
              logout();
              setIsLoading(false);
              return;
            }
            const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
            const supabaseKey =
              import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
              import.meta.env.VITE_SUPABASE_ANON_KEY ||
              '';
            try {
              const verifyResp = await fetch(`${supabaseUrl}/functions/v1/bls-auth`, {
                method: 'POST',
                headers: {
                  apikey: supabaseKey,
                  Authorization: `Bearer ${serverJwt}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ action: 'verify' }),
              });
              if (verifyResp.status === 401 || verifyResp.status === 403) {
                console.error('[Auth] Server rejected session JWT during boot verification.');
                toast.error('Your server session is invalid or revoked. Please sign in again.');
                logout();
                setIsLoading(false);
                return;
              }
              if (verifyResp.ok) {
                const verifyJson = (await verifyResp.json().catch(() => null)) as {
                  user?: User;
                } | null;
                if (verifyJson?.user && verifyJson.user.id === parsed.id) {
                  serverVerifiedUser = verifyJson.user;
                  setSupabaseAccessToken(serverJwt);
                  channelRegistry.rebindAll();
                }
              }
            } catch {
              // Network offline while holding an active unexpired in-memory JWT:
              // keep session only with matching role/tenant claims verified locally above.
            }
          }

          const effectiveParsed: User = serverVerifiedUser
            ? {
                ...parsed,
                role: serverVerifiedUser.role,
                tenantId: serverVerifiedUser.tenantId,
                permissions: serverVerifiedUser.permissions,
                status: serverVerifiedUser.status,
                isArchived: serverVerifiedUser.isArchived,
              }
            : parsed;

          if (
            effectiveParsed.role === 'student' ||
            effectiveParsed.status === 'inactive' ||
            effectiveParsed.isArchived
          ) {
            logout();
            setIsLoading(false);
            return;
          }

          const activeSessionToken = sessionCheck.token;
          const activeSessionIat = sessionCheck.iat;

          // Resolve active tenant before starting Supabase Realtime sync
          let resolvedSessionTenantId = SUPERADMIN_TENANT_ID;
          let isImpersonatingOnBoot = false;
          if (effectiveParsed.role === 'superadmin') {
            const imp = getImpersonatedTenantId();
            isImpersonatingOnBoot = Boolean(imp);
            resolvedSessionTenantId = imp || SUPERADMIN_TENANT_ID;
            setImpersonatedTenantIdState(imp);
            setActiveTenantIdState(resolvedSessionTenantId);
          } else {
            const userTenantId = normalizeTenantId(effectiveParsed.tenantId);
            resolvedSessionTenantId = userTenantId;
            persistImpersonatedTenantId(null);
            persistActiveTenantId(userTenantId);
            setImpersonatedTenantIdState(null);
            setActiveTenantIdState(userTenantId);
          }

          // Restore user immediately
          setUser(effectiveParsed);
          setIsResumedSession(true);

          // Sync both layers if one was missing or updated from server verification
          const effectiveUserStr = JSON.stringify(effectiveParsed);
          if (localStorage.getItem('bls_user') !== effectiveUserStr) {
            localStorage.setItem('bls_user', effectiveUserStr);
          }
          if (Cookies.get('bls_user') !== effectiveUserStr) {
            Cookies.set('bls_user', effectiveUserStr, 7);
          }
          if (localStorage.getItem('bls_session') !== activeSessionToken) {
            localStorage.setItem('bls_session', activeSessionToken);
          }
          if (Cookies.get('bls_session') !== activeSessionToken) {
            Cookies.set('bls_session', activeSessionToken, 7);
          }

          // Check campus lifecycle status & sync cloud database
          const resolvedTenant = await refreshTenantConfig();
          if (effectiveParsed.role !== 'superadmin' && resolvedTenant) {
            const effectiveStatus = getEffectiveTenantStatus(resolvedTenant);
            if (effectiveStatus === 'suspended' || effectiveStatus === 'archived') {
              setIsLoading(false);
              return;
            }
          }

          if (effectiveParsed.role !== 'superadmin' || isImpersonatingOnBoot) {
            await reactiveStore.initSupabaseCloudSync().catch(() => {});
          }

          // Background Integrity Check: Sync latest user status from Supabase Cloud DB (or local store)
          let sessionInvalidated = false;
          try {
            const targetSyncTenant =
              parsed.role === 'superadmin'
                ? SUPERADMIN_TENANT_ID
                : normalizeTenantId(parsed.tenantId);
            const latestUsers = await reactiveStore
              .syncResource<User>('users', targetSyncTenant)
              .catch(() => syncResourceFromSupabase<User>('users', targetSyncTenant));
            const localUsers = reactiveStore.getCollection<User>('users', targetSyncTenant);
            const authoritativeUsers = latestUsers.length > 0 ? latestUsers : localUsers;

            if (authoritativeUsers.length > 0) {
              const latestUser = authoritativeUsers.find((u) => u.id === parsed.id);
              const isVirtualParent = Boolean(parsed.id?.startsWith('parent-'));
              if (latestUser) {
                const resolved = resolveMergedSessionUser(
                  latestUser,
                  parsed,
                  authoritativeUsers,
                  activeSessionIat
                );
                if (!resolved.ok) {
                  if (resolved.reason === 'revoked') {
                    toast.error('Your active session was revoked by Administrator.');
                  } else if (resolved.reason === 'no_active_child') {
                    toast.error(
                      'No active linked student remains on your guardian account. You have been signed out.'
                    );
                  }
                  sessionInvalidated = true;
                  logout();
                } else {
                  setUser(resolved.user);
                  const userStr = JSON.stringify(resolved.user);
                  localStorage.setItem('bls_user', userStr);
                  Cookies.set('bls_user', userStr, 7);
                }
              } else if (isVirtualParent) {
                const linkedStuId = parsed.id.replace(/^parent-/, '');
                const linkedStu = authoritativeUsers.find((u) => u.id === linkedStuId);
                const isLinkedStudentRevoked =
                  Boolean(linkedStu?.sessionRevokedBefore) &&
                  activeSessionIat < Number(linkedStu?.sessionRevokedBefore);
                if (
                  parsed.role !== 'parent' ||
                  !isStudentActiveForParent(linkedStu) ||
                  isLinkedStudentRevoked
                ) {
                  if (isLinkedStudentRevoked) {
                    toast.error('Your active session was revoked by Administrator.');
                  } else {
                    toast.error(
                      'Linked student profile is no longer active. Guardian session signed out.'
                    );
                  }
                  sessionInvalidated = true;
                  logout();
                }
              } else if (latestUsers.length > 0) {
                sessionInvalidated = true;
                logout();
              }
            }
          } catch {
            // Offline fallback — local session stays active
          }

          if (!sessionInvalidated && (effectiveParsed.role !== 'superadmin' || isImpersonatingOnBoot)) {
            syncEngine.start(parsed.id, resolvedSessionTenantId);
            tauriP2PEngine.init(
              {
                id: parsed.id,
                role: effectiveParsed.role,
                schoolId: parsed.schoolId || 'SCH001',
                tenantId: resolvedSessionTenantId,
                name: parsed.name,
              },
              resolvedSessionTenantId
            );
          }
        } catch (e) {
          console.error('Session Integrity Corrupted', e);
          logout();
        }
      } else {
        if (storedUser || storedSession) {
          localStorage.removeItem('bls_user');
          localStorage.removeItem('bls_session');
          Cookies.remove('bls_user');
          Cookies.remove('bls_session');
        }
        await refreshTenantConfig().catch(() => null);
        await reactiveStore.initSupabaseCloudSync().catch(() => {});
      }
      setIsLoading(false);
    };

    initAuth();

    const handleUserChange = () => {
      try {
        const stored = localStorage.getItem('bls_user');
        if (!stored) return;
        const parsed = JSON.parse(stored) as User;
        const storedTok = localStorage.getItem('bls_session') || Cookies.get('bls_session') || '';
        const tokInfo = storedTok ? verifyAndUpgradeSessionToken(storedTok, parsed) : null;
        if (!tokInfo || !tokInfo.valid) {
          console.error('[Auth] Rejected invalid or unsealed session token on USER_CHANGE.');
          logout();
          return;
        }
        if (isServerAuthEnabled() && !getInMemoryServerJwt()) {
          console.error('[Auth] Missing verified server JWT on USER_CHANGE while server auth is enabled.');
          logout();
          return;
        }
        const isSessionRevoked = (revokedBefore?: number): boolean =>
          Boolean(revokedBefore) && tokInfo.iat < Number(revokedBefore);

        const currentTenantId = getActiveTenantId();
        const lookupTenant =
          parsed.role === 'superadmin'
            ? SUPERADMIN_TENANT_ID
            : normalizeTenantId(parsed.tenantId || currentTenantId);
        const tenantUsers = reactiveStore.getCollection<User>('users', lookupTenant);
        const fresh = tenantUsers.find((u) => u.id === parsed.id);

        if (fresh) {
          if ((fresh as User & { deletedAt?: string | null }).deletedAt) {
            toast.error('Your account has been removed by Administrator.');
            logout();
            return;
          }
          const resolved = resolveMergedSessionUser(fresh, parsed, tenantUsers, tokInfo.iat);
          if (!resolved.ok) {
            if (resolved.reason === 'revoked') {
              toast.error('Your active session was revoked by Administrator.');
            } else if (resolved.reason === 'no_active_child') {
              toast.error(
                'No active linked student remains on your guardian account. You have been signed out.'
              );
            }
            logout();
            return;
          }
          setUser(resolved.user);
          const cleanStr = JSON.stringify(resolved.user);
          localStorage.setItem('bls_user', cleanStr);
          Cookies.set('bls_user', cleanStr, 7);
        } else if (parsed.id?.startsWith('parent-')) {
          if (parsed.role !== 'parent') {
            logout();
            return;
          }
          const linkedStuId = parsed.id.replace(/^parent-/, '');
          const linkedStu = tenantUsers.find((u) => u.id === linkedStuId);
          const isLinkedStudentRevoked = isSessionRevoked(linkedStu?.sessionRevokedBefore);
          if (!isStudentActiveForParent(linkedStu) || isLinkedStudentRevoked) {
            if (isLinkedStudentRevoked) {
              toast.error('Your active session was revoked by Administrator.');
            } else {
              toast.error(
                'Linked student profile is no longer active. Guardian session signed out.'
              );
            }
            logout();
            return;
          }
        } else if (tenantUsers.length > 0) {
          toast.error('Your account is no longer active in this campus. You have been signed out.');
          logout();
          return;
        }
      } catch {
        // Ignore sync parse errors
      }
    };
    window.addEventListener(EVENTS.USER_CHANGE, handleUserChange);
    return () => window.removeEventListener(EVENTS.USER_CHANGE, handleUserChange);
  }, [logout, refreshTenantConfig]);

  const login = async (schoolId: string, password: string, tenantCode?: string) => {
    const previousTenantId = getActiveTenantId();
    const localLoggedInUser = await apiLoginUser(schoolId, password, tenantCode);

    let nextTenantId =
      localLoggedInUser.role === 'superadmin'
        ? SUPERADMIN_TENANT_ID
        : normalizeTenantId(localLoggedInUser.tenantId);
    let loggedInUser: User = localLoggedInUser;

    // When server auth is enabled, verify credentials against bls-auth BEFORE trusting any role.
    if (isServerAuthEnabled()) {
      const srv = await loginWithServerAuth(schoolId, password, nextTenantId);
      if (srv.ok && srv.token) {
        setSupabaseAccessToken(srv.token);
        channelRegistry.rebindAll();
        if (srv.user) {
          loggedInUser = {
            ...localLoggedInUser,
            role: srv.user.role,
            tenantId: srv.user.tenantId || localLoggedInUser.tenantId,
            permissions: srv.user.permissions ?? localLoggedInUser.permissions,
            status: srv.user.status || localLoggedInUser.status,
            isArchived: srv.user.isArchived ?? localLoggedInUser.isArchived,
          };
          nextTenantId =
            loggedInUser.role === 'superadmin'
              ? SUPERADMIN_TENANT_ID
              : normalizeTenantId(loggedInUser.tenantId);
        }
      } else if (!srv.unavailable) {
        setInMemoryServerJwt(null);
        setSupabaseAccessToken(null);
        throw new Error(srv.error || 'Server authentication rejected credentials.');
      } else if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
        console.warn(
          '[Auth] Server auth endpoint unavailable while online; refusing silent unverified role escalation.'
        );
        throw new Error(
          srv.error || 'Authentication server is unavailable. Please retry when connected.'
        );
      }
    }

    if (loggedInUser.role === 'superadmin') {
      persistImpersonatedTenantId(null);
      setImpersonatedTenantIdState(null);
      nextTenantId = SUPERADMIN_TENANT_ID;
    } else {
      persistImpersonatedTenantId(null);
      persistActiveTenantId(nextTenantId);
      setImpersonatedTenantIdState(null);
    }

    setActiveTenantIdState(nextTenantId);

    setUser(loggedInUser);
    const userStr = JSON.stringify(loggedInUser);
    localStorage.setItem('bls_user', userStr);
    Cookies.set('bls_user', userStr, 7);

    const sessionToken = createSealedSessionToken(loggedInUser);
    localStorage.setItem('bls_session', sessionToken);
    Cookies.set('bls_session', sessionToken, 7);

    // Always clear caches on sign-in so shared devices never leak a prior user's query cache.
    clearSaasMetadataCache();
    queryClient.clear();
    if (nextTenantId !== previousTenantId) {
      reactiveStore.resetTenantRuntime(nextTenantId);
    }
    if (loggedInUser.role !== 'superadmin') {
      await reactiveStore.initSupabaseCloudSync(true).catch(() => {});
      syncEngine.start(loggedInUser.id, nextTenantId);
      tauriP2PEngine.init(
        {
          id: loggedInUser.id,
          role: loggedInUser.role,
          schoolId: loggedInUser.schoolId || 'SCH001',
          tenantId: nextTenantId,
          name: loggedInUser.name,
        },
        nextTenantId
      );
    } else {
      syncEngine.stop();
    }
    await refreshTenantConfig().catch(() => null);
    dispatchCustomEvent(EVENTS.USER_CHANGE);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        login,
        logout,
        isLoading,
        isResumedSession,
        activeTenantId,
        activeTenant,
        impersonatedTenantId,
        impersonateTenant,
        exitImpersonation,
        refreshTenantConfig,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
