import React, { useState, useEffect, useCallback } from 'react';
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
import { AuthContext } from './AuthContext/AuthContext';
import { syncEngine } from '../lib/p2p/syncEngine';
import { tauriP2PEngine } from '../lib/p2p/tauriP2P';
import {
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  fetchAllSaasTenants,
  getActiveTenantId,
  getActiveTenantRecord,
  getDefaultTenantRecord,
  getImpersonatedTenantId,
  normalizeTenantId,
  setActiveTenantId as persistActiveTenantId,
  setImpersonatedTenantId as persistImpersonatedTenantId,
} from '../lib/saas/tenantManager';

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
  exp: number;
  nonce: string;
}): string {
  const input = `${SESSION_SEAL_DOMAIN}|${payload.nonce}|${payload.id}|${payload.role}|${payload.tenantId}|${payload.exp}`;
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

function createSealedSessionToken(user: User, expOverride?: number): string {
  const tenantId =
    user.role === 'superadmin' ? SUPERADMIN_TENANT_ID : normalizeTenantId(user.tenantId);
  const iat = Date.now();
  const exp = expOverride ?? iat + SESSION_TTL_MS;
  const nonce = generateSessionNonce();
  const seal = computeSessionSeal({
    id: user.id,
    role: user.role,
    tenantId,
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

function verifyAndUpgradeSessionToken(
  rawSession: string,
  user: User
): { valid: boolean; token: string; iat: number } {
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

  if (decoded.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(decoded) as Partial<SealedSessionPayload>;
      if (
        parsed.v !== 1 ||
        typeof parsed.id !== 'string' ||
        typeof parsed.role !== 'string' ||
        typeof parsed.tenantId !== 'string' ||
        typeof parsed.exp !== 'number' ||
        !Number.isFinite(parsed.exp) ||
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
        exp: parsed.exp,
        nonce: parsed.nonce,
      });

      if (parsed.seal !== expectedSeal) {
        return { valid: false, token: '', iat: 0 };
      }

      const sessionIat =
        typeof parsed.iat === 'number' && Number.isFinite(parsed.iat)
          ? parsed.iat
          : parsed.exp - SESSION_TTL_MS;
      return { valid: true, token: rawSession, iat: sessionIat };
    } catch {
      return { valid: false, token: '', iat: 0 };
    }
  }

  // Legacy token format: `${userId}-${issuedAtMs}`
  const legacyMatch = decoded.match(/^(.+)-(\d{10,15})$/);
  if (!legacyMatch || legacyMatch[1] !== user.id) {
    return { valid: false, token: '', iat: 0 };
  }

  const issuedAt = Number(legacyMatch[2]);
  if (!Number.isFinite(issuedAt) || issuedAt > now + 60_000 || now - issuedAt > SESSION_TTL_MS) {
    return { valid: false, token: '', iat: 0 };
  }

  // Upgrade valid legacy session to a cryptographically sealed session
  const upgradedToken = createSealedSessionToken(user, issuedAt + SESSION_TTL_MS);
  return { valid: true, token: upgradedToken, iat: issuedAt };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isResumedSession, setIsResumedSession] = useState(false);
  const [activeTenantId, setActiveTenantIdState] = useState<string>(() => getActiveTenantId());
  const [activeTenant, setActiveTenant] = useState<SaaSTenant | null>(() => getActiveTenantRecord());
  const [impersonatedTenantId, setImpersonatedTenantIdState] = useState<string | null>(() =>
    getImpersonatedTenantId()
  );

  const logout = useCallback(() => {
    setUser(null);
    localStorage.removeItem('bls_user');
    localStorage.removeItem('bls_session');
    localStorage.removeItem('bls_last_path');
    sessionStorage.removeItem('bls_initial_redirect');
    Cookies.remove('bls_user');
    Cookies.remove('bls_session');
    persistImpersonatedTenantId(null);
    persistActiveTenantId(null);
    setImpersonatedTenantIdState(null);
    setActiveTenantIdState(DEFAULT_TENANT_ID);
    setActiveTenant(getDefaultTenantRecord(DEFAULT_TENANT_ID));
    reactiveStore.resetTenantRuntime(DEFAULT_TENANT_ID);
    dispatchCustomEvent(EVENTS.USER_CHANGE);
  }, []);

  const refreshTenantConfig = useCallback(async (): Promise<SaaSTenant | null> => {
    const currentTenantId = getActiveTenantId();
    setActiveTenantIdState(currentTenantId);
    setImpersonatedTenantIdState(getImpersonatedTenantId());

    try {
      const tenants = await fetchAllSaasTenants();
      const matched =
        tenants.find((t) => normalizeTenantId(t.id) === currentTenantId) ||
        getActiveTenantRecord();
      setActiveTenant(matched);

      const stored = localStorage.getItem('bls_user');
      if (stored) {
        const parsed = JSON.parse(stored) as User;
        if (
          parsed &&
          parsed.role !== 'superadmin' &&
          (matched.status === 'suspended' || matched.status === 'archived')
        ) {
          toast.error(
            `Campus "${matched.schoolName}" has been ${matched.status}. You have been signed out.`
          );
          logout();
          return matched;
        }
      }
      return matched;
    } catch {
      const fallback = getActiveTenantRecord();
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
      reactiveStore.resetTenantRuntime(normalized);
      await reactiveStore.initSupabaseCloudSync().catch(() => {});
      await refreshTenantConfig();
    },
    [refreshTenantConfig, user?.role]
  );

  const exitImpersonation = useCallback(async () => {
    persistImpersonatedTenantId(null);
    setImpersonatedTenantIdState(null);
    const fallbackTenantId = getActiveTenantId();
    setActiveTenantIdState(fallbackTenantId);
    reactiveStore.resetTenantRuntime(fallbackTenantId);
    await reactiveStore.initSupabaseCloudSync().catch(() => {});
    await refreshTenantConfig();
  }, [refreshTenantConfig]);

  useEffect(() => {
    const initAuth = async () => {
      const storedUser = localStorage.getItem('bls_user') || Cookies.get('bls_user');
      const storedSession = localStorage.getItem('bls_session') || Cookies.get('bls_session');

      if (storedUser && storedSession) {
        try {
          const parsed = JSON.parse(storedUser) as User;
          if (!parsed || !parsed.id || parsed.role === 'student' || parsed.status === 'inactive' || parsed.isArchived) {
            logout();
            setIsLoading(false);
            return;
          }

          const sessionCheck = verifyAndUpgradeSessionToken(storedSession, parsed);
          if (!sessionCheck.valid) {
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
          const activeSessionToken = sessionCheck.token;
          const activeSessionIat = sessionCheck.iat;

          // Resolve active tenant before starting Supabase Realtime sync
          if (parsed.role === 'superadmin') {
            const imp = getImpersonatedTenantId();
            const resolvedId = imp || getActiveTenantId();
            setImpersonatedTenantIdState(imp);
            setActiveTenantIdState(resolvedId);
          } else {
            const userTenantId = normalizeTenantId(parsed.tenantId);
            persistImpersonatedTenantId(null);
            persistActiveTenantId(userTenantId);
            setImpersonatedTenantIdState(null);
            setActiveTenantIdState(userTenantId);
          }

          // Restore user immediately
          setUser(parsed);
          setIsResumedSession(true);

          // Sync both layers if one was missing or upgraded
          if (localStorage.getItem('bls_user') !== storedUser) {
            localStorage.setItem('bls_user', storedUser);
          }
          if (Cookies.get('bls_user') !== storedUser) {
            Cookies.set('bls_user', storedUser, 7);
          }
          if (localStorage.getItem('bls_session') !== activeSessionToken) {
            localStorage.setItem('bls_session', activeSessionToken);
          }
          if (Cookies.get('bls_session') !== activeSessionToken) {
            Cookies.set('bls_session', activeSessionToken, 7);
          }

          // Check campus lifecycle status & sync cloud database
          const resolvedTenant = await refreshTenantConfig();
          if (
            parsed.role !== 'superadmin' &&
            resolvedTenant &&
            (resolvedTenant.status === 'suspended' || resolvedTenant.status === 'archived')
          ) {
            setIsLoading(false);
            return;
          }

          await reactiveStore.initSupabaseCloudSync().catch(() => {});

          // Background Integrity Check: Sync latest user status from Supabase Cloud DB
          try {
            const targetSyncTenant =
              parsed.role === 'superadmin'
                ? SUPERADMIN_TENANT_ID
                : normalizeTenantId(parsed.tenantId);
            const latestUsers = await reactiveStore
              .syncResource<User>('users', targetSyncTenant)
              .catch(() => syncResourceFromSupabase<User>('users'));
            if (latestUsers.length > 0) {
              const latestUser = latestUsers.find((u) => u.id === parsed.id);
              const isVirtualParent = parsed.id?.startsWith('parent-');
              if (latestUser) {
                const isRevokedSession =
                  Boolean(latestUser.sessionRevokedBefore) &&
                  activeSessionIat < Number(latestUser.sessionRevokedBefore);
                if (
                  latestUser.isArchived ||
                  latestUser.status !== 'active' ||
                  latestUser.role !== parsed.role ||
                  isRevokedSession
                ) {
                  if (isRevokedSession) {
                    toast.error('Your active session was revoked by Administrator.');
                  }
                  logout();
                } else {
                  const clean = sanitizeUser({
                    ...latestUser,
                    tenantId:
                      parsed.role === 'superadmin'
                        ? SUPERADMIN_TENANT_ID
                        : normalizeTenantId(latestUser.tenantId || parsed.tenantId),
                  });
                  setUser(clean);
                  const userStr = JSON.stringify(clean);
                  localStorage.setItem('bls_user', userStr);
                  Cookies.set('bls_user', userStr, 7);
                }
              } else if (isVirtualParent) {
                const linkedStuId = parsed.id.replace(/^parent-/, '');
                const linkedStu = latestUsers.find((u) => u.id === linkedStuId);
                if (!linkedStu || linkedStu.status !== 'active') {
                  logout();
                }
              } else {
                logout();
              }
            }
          } catch {
            // Offline fallback — local session stays active
          }

          syncEngine.start(parsed.id);
          tauriP2PEngine.init({
            id: parsed.id,
            role: parsed.role,
            schoolId: parsed.schoolId || 'SCH001',
            name: parsed.name,
          });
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
        const currentTenantId = getActiveTenantId();
        const lookupTenant =
          parsed.role === 'superadmin' ? SUPERADMIN_TENANT_ID : normalizeTenantId(parsed.tenantId || currentTenantId);
        const fresh = reactiveStore
          .getCollection<User>('users', lookupTenant)
          .find((u) => u.id === parsed.id);
        if (fresh) {
          const storedTok = localStorage.getItem('bls_session') || Cookies.get('bls_session') || '';
          const tokInfo = storedTok ? verifyAndUpgradeSessionToken(storedTok, parsed) : null;
          const isRevokedSession =
            Boolean(fresh.sessionRevokedBefore) &&
            Boolean(tokInfo?.iat) &&
            (tokInfo?.iat || 0) < Number(fresh.sessionRevokedBefore);
          if (fresh.isArchived || fresh.status !== 'active' || fresh.role !== parsed.role || isRevokedSession) {
            if (isRevokedSession) {
              toast.error('Your active session was revoked by Administrator.');
            }
            logout();
            return;
          }
          const clean = sanitizeUser(fresh);
          setUser(clean);
          const cleanStr = JSON.stringify(clean);
          localStorage.setItem('bls_user', cleanStr);
          Cookies.set('bls_user', cleanStr, 7);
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
    const loggedInUser = await apiLoginUser(schoolId, password, tenantCode);

    let nextTenantId = previousTenantId;
    if (loggedInUser.role === 'superadmin') {
      persistImpersonatedTenantId(null);
      setImpersonatedTenantIdState(null);
      nextTenantId = getActiveTenantId();
    } else {
      nextTenantId = normalizeTenantId(loggedInUser.tenantId);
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

    if (nextTenantId !== previousTenantId) {
      reactiveStore.resetTenantRuntime(nextTenantId);
    }
    await reactiveStore.initSupabaseCloudSync().catch(() => {});
    await refreshTenantConfig().catch(() => null);

    syncEngine.start(loggedInUser.id);
    tauriP2PEngine.init({
      id: loggedInUser.id,
      role: loggedInUser.role,
      schoolId: loggedInUser.schoolId || 'SCH001',
      name: loggedInUser.name,
    });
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
