import React, { useState, useEffect, useCallback } from 'react';
import { toast } from 'sonner';
import { SaaSTenant, User } from '../types';
import {
  loginUser as apiLoginUser,
  getAllUsers,
  sanitizeUser,
  syncResourceFromSupabase,
  resolveStudentToParentSession,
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
  assertTenantIsolation,
  fetchAllSaasTenants,
  getActiveTenantId,
  getActiveTenantRecord,
  getDefaultTenantRecord,
  getImpersonatedTenantId,
  normalizeTenantId,
  setActiveTenantId as persistActiveTenantId,
  setImpersonatedTenantId as persistImpersonatedTenantId,
} from '../lib/saas/tenantManager';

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
          if (parsed && parsed.id) {
            if (parsed.role === 'student') {
              localStorage.removeItem('bls_user');
              localStorage.removeItem('bls_session');
              Cookies.remove('bls_user');
              Cookies.remove('bls_session');
              setIsLoading(false);
              return;
            }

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

            // Sync both layers if one was missing
            if (!localStorage.getItem('bls_user')) localStorage.setItem('bls_user', storedUser);
            if (!Cookies.get('bls_user')) Cookies.set('bls_user', storedUser);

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
              const latestUser = latestUsers.find((u) => u.id === parsed.id);
              if (latestUser && latestUser.status === 'active') {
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
              } else if (latestUser && latestUser.status === 'inactive') {
                logout();
              } else if (parsed.id?.startsWith('parent-')) {
                const linkedStuId = parsed.id.replace(/^parent-/, '');
                const linkedStu = latestUsers.find((u) => u.id === linkedStuId);
                if (linkedStu && linkedStu.status === 'inactive') {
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
          }
        } catch (e) {
          console.error('Session Integrity Corrupted', e);
        }
      } else {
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
          if (fresh.status === 'inactive') {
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

    const sessionToken = btoa(`${loggedInUser.id}-${Date.now()}`);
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

  const loginWithToken = async (tokenBundle: string): Promise<User> => {
    let payload: any = null;
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

    if (isTauri) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const session: any = await invoke('activate_user_session', { tokenBundle });
        if (session && (session.user_id || session.school_id)) {
          payload = {
            user_id: session.user_id,
            school_id: session.school_id,
            name: session.name,
            role: session.role,
            permissions: session.permissions,
            tenant_id: session.tenant_id,
          };
        }
      } catch (e) {
        console.warn('Tauri token activation fallback:', e);
      }
    }

    if (!payload) {
      try {
        const clean = tokenBundle.trim();
        const parsed = JSON.parse(clean);
        if (parsed.payload_b64) {
          payload = JSON.parse(atob(parsed.payload_b64));
        } else {
          payload = parsed;
        }
      } catch {
        try {
          payload = JSON.parse(atob(tokenBundle.trim()));
        } catch {
          throw new Error('Invalid or corrupted Token Bundle format.');
        }
      }
    }

    if (!payload || (!payload.user_id && !payload.school_id && !payload.userId && !payload.schoolId)) {
      throw new Error('Unrecognized token structure.');
    }

    const schoolId = (payload.school_id || payload.schoolId || payload.user_id || payload.userId || '').toUpperCase();
    const name = payload.name || payload.userName || 'Authenticated Member';
    const role = (payload.role || 'student').toLowerCase();
    const tokenTenantId = normalizeTenantId(payload.tenant_id || payload.tenantId || getActiveTenantId());

    persistImpersonatedTenantId(null);
    persistActiveTenantId(tokenTenantId);
    setImpersonatedTenantIdState(null);
    setActiveTenantIdState(tokenTenantId);

    const tenants = await fetchAllSaasTenants().catch(() => []);
    const matchedTenant = tenants.find((t) => t.id === tokenTenantId);
    if (matchedTenant?.status === 'suspended' || matchedTenant?.status === 'archived') {
      throw new Error(`Campus "${matchedTenant.schoolName}" is currently ${matchedTenant.status}.`);
    }

    let allUsers: User[] = [];
    let matchedUser: User | undefined;
    try {
      await reactiveStore.syncResource('users', tokenTenantId).catch(() => {});
      allUsers = (await getAllUsers()).filter((u) =>
        assertTenantIsolation(u.tenantId, tokenTenantId)
      );
      matchedUser = allUsers.find(
        (u) =>
          (u.schoolId && u.schoolId.toUpperCase() === schoolId) ||
          (u.regNo && u.regNo.toUpperCase() === schoolId) ||
          (u.id && u.id.toLowerCase() === schoolId.toLowerCase())
      );
      if (matchedUser && matchedUser.status === 'inactive') {
        throw new Error('Account has been deactivated by Administrator.');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('deactivated')) {
        throw err;
      }
    }

    if ((matchedUser?.role || role) === 'student') {
      matchedUser = resolveStudentToParentSession(
        matchedUser ? { ...matchedUser, tenantId: tokenTenantId } : undefined,
        allUsers,
        schoolId,
        name
      );
    }

    if (!matchedUser) {
      matchedUser = {
        id: `user-${schoolId.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
        schoolId: schoolId,
        name: name,
        role: role as User['role'],
        password: '',
        email: `${schoolId.toLowerCase()}@blsschool.edu.pk`,
        phone: '',
        address: '',
        classId: '',
        subjects: [],
        profilePic: '',
        status: 'active',
        tenantId: tokenTenantId,
        createdAt: new Date().toISOString(),
      };
    }

    setUser(matchedUser);
    const userStr = JSON.stringify(matchedUser);
    localStorage.setItem('bls_user', userStr);
    Cookies.set('bls_user', userStr, 30);

    const sessionToken = btoa(`${matchedUser.id}-${Date.now()}`);
    localStorage.setItem('bls_session', sessionToken);
    Cookies.set('bls_session', sessionToken, 30);

    await reactiveStore.initSupabaseCloudSync().catch(() => {});
    await refreshTenantConfig().catch(() => null);

    syncEngine.start(matchedUser.id);
    tauriP2PEngine.init({
      id: matchedUser.id,
      role: matchedUser.role,
      schoolId: matchedUser.schoolId || 'SCH001',
      name: matchedUser.name,
    });

    dispatchCustomEvent(EVENTS.USER_CHANGE);
    return matchedUser;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        login,
        loginWithToken,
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
