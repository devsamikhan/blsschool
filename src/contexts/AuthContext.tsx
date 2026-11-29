import React, { useState, useEffect } from 'react';
import { User } from '../types';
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

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isResumedSession, setIsResumedSession] = useState(false);

  useEffect(() => {
    const initAuth = async () => {
      // Dual-layer check: LocalStorage or Cookies
      const storedUser = localStorage.getItem('bls_user') || Cookies.get('bls_user');
      const storedSession = localStorage.getItem('bls_session') || Cookies.get('bls_session');
      
      if (storedUser && storedSession) {
        try {
          const parsed = JSON.parse(storedUser);
          if (parsed && parsed.id) {
            if (parsed.role === 'student') {
              localStorage.removeItem('bls_user');
              localStorage.removeItem('bls_session');
              Cookies.remove('bls_user');
              Cookies.remove('bls_session');
              setIsLoading(false);
              return;
            }
            // Restore user immediately
            setUser(parsed);
            setIsResumedSession(true);
            
            // Sync both layers if one was missing
            if (!localStorage.getItem('bls_user')) localStorage.setItem('bls_user', storedUser!);
            if (!Cookies.get('bls_user')) Cookies.set('bls_user', storedUser!);
            
            // Background Integrity Check: Sync latest user status from Supabase Cloud DB
            try {
              const latestUsers = await syncResourceFromSupabase<User>('users');
              const latestUser = latestUsers.find((u) => u.id === parsed.id);
              if (latestUser && latestUser.status === 'active') {
                const clean = sanitizeUser(latestUser);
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
      }
      setIsLoading(false);
    };

    initAuth();

    const handleUserChange = () => {
      try {
        const stored = localStorage.getItem('bls_user');
        if (!stored) return;
        const parsed = JSON.parse(stored) as User;
        const fresh = reactiveStore.getCollection<User>('users').find((u) => u.id === parsed.id);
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
  }, []);

  const login = async (schoolId: string, password: string) => {
    const loggedInUser = await apiLoginUser(schoolId, password);
    setUser(loggedInUser);
    const userStr = JSON.stringify(loggedInUser);
    localStorage.setItem('bls_user', userStr);
    Cookies.set('bls_user', userStr, 7); // Default 7 days
    
    // Generate session token
    const sessionToken = btoa(`${loggedInUser.id}-${Date.now()}`);
    localStorage.setItem('bls_session', sessionToken);
    Cookies.set('bls_session', sessionToken, 7);
    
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
          };
        }
      } catch (e) {
        console.warn('Tauri token activation fallback:', e);
      }
    }

    if (!payload) {
      // Direct cryptographic JSON or Base64 decoding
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

    // Check if user exists in local/Supabase database
    let allUsers: User[] = [];
    let matchedUser: User | undefined;
    try {
      await reactiveStore.syncResource('users').catch(() => {});
      allUsers = await getAllUsers();
      matchedUser = allUsers.find(u => 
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

    // Student Role is disabled -> Route any Student Token / QR Pass directly into the linked Parent Portal
    if ((matchedUser?.role || role) === 'student') {
      matchedUser = resolveStudentToParentSession(matchedUser, allUsers, schoolId, name);
    }

    if (!matchedUser) {
      // Auto-create local user session object
      matchedUser = {
        id: `user-${schoolId.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
        schoolId: schoolId,
        name: name,
        role: role as any,
        email: `${schoolId.toLowerCase()}@blsschool.edu.pk`,
        status: 'active',
        createdAt: new Date().toISOString(),
      };
    }

    setUser(matchedUser);
    const userStr = JSON.stringify(matchedUser);
    localStorage.setItem('bls_user', userStr);
    Cookies.set('bls_user', userStr, 30); // 30 days retention for token credentials

    const sessionToken = btoa(`${matchedUser.id}-${Date.now()}`);
    localStorage.setItem('bls_session', sessionToken);
    Cookies.set('bls_session', sessionToken, 30);

    // Boot Tailored Networking Daemon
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

  const logout = () => {
    setUser(null);
    localStorage.removeItem('bls_user');
    localStorage.removeItem('bls_session');
    localStorage.removeItem('bls_last_path');
    sessionStorage.removeItem('bls_initial_redirect');
    Cookies.remove('bls_user');
    Cookies.remove('bls_session');
    dispatchCustomEvent(EVENTS.USER_CHANGE);
  };

  return (
    <AuthContext.Provider value={{ user, isAuthenticated: !!user, login, loginWithToken, logout, isLoading, isResumedSession }}>
      {children}
    </AuthContext.Provider>
  );
}
