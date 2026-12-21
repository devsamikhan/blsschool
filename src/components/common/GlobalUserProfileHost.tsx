import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { UserProfileDrawer } from '@/components/admin/UserProfileDrawer';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { getAllClasses, getAllTeacherClasses, getAllUsers } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  assertTenantIsolation,
  normalizeTenantId,
  SUPERADMIN_TENANT_ID,
} from '@/lib/saas/tenantManager';
import { resolveProfileAccess } from '@/lib/users/profileAccess';
import type { Class, TeacherClass, User } from '@/types';

/**
 * Global RBAC-safe profile drawer host mounted once inside DashboardLayout.
 * Opens whenever `?profile=<userId>` is present in the URL on any route
 * (except `/admin/users`, where UserManagement mounts UserProfileDrawer with full edit/security modals).
 */
export function GlobalUserProfileHost() {
  const { user: authUser, activeTenant, impersonatedTenantId } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();

  const profileId = (searchParams.get('profile') || '').trim();
  // UserManagement manages its own full UserProfileDrawer on /admin/users
  const handledByCurrentPage = location.pathname === '/admin/users';

  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || authUser?.tenantId),
    [activeTenant?.id, authUser?.tenantId]
  );

  const isSuperAdminImpersonating = Boolean(
    authUser?.role === 'superadmin' &&
      impersonatedTenantId &&
      impersonatedTenantId !== SUPERADMIN_TENANT_ID
  );

  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [teacherClasses, setTeacherClasses] = useState<TeacherClass[]>([]);
  const [hydratedForId, setHydratedForId] = useState<string | null>(null);
  const lastDeniedKeyRef = useRef<string>('');

  const syncFromStore = useCallback(() => {
    const storeUsers = reactiveStore
      .getCollection<User>('users', targetTenantId)
      .filter((u) => assertTenantIsolation(u.tenantId, targetTenantId));
    const storeClasses = reactiveStore
      .getCollection<Class>('classes', targetTenantId)
      .filter((c) => assertTenantIsolation(c.tenantId, targetTenantId));
    const storeTeacherClasses = reactiveStore
      .getCollection<TeacherClass>('teacherClasses', targetTenantId)
      .filter((tc) => assertTenantIsolation(tc.tenantId, targetTenantId));

    if (storeUsers.length > 0) setAllUsers(storeUsers);
    if (storeClasses.length > 0) setClasses(storeClasses);
    if (storeTeacherClasses.length > 0) setTeacherClasses(storeTeacherClasses);
  }, [targetTenantId]);

  const hydrateData = useCallback(
    async (requestedProfileId: string) => {
      syncFromStore();
      try {
        const [u, c, tc] = await Promise.all([
          getAllUsers().catch(() => [] as User[]),
          getAllClasses().catch(() => [] as Class[]),
          getAllTeacherClasses().catch(() => [] as TeacherClass[]),
        ]);
        const scopedUsers = u.filter((rec) =>
          assertTenantIsolation(rec.tenantId, targetTenantId)
        );
        const scopedClasses = c.filter((rec) =>
          assertTenantIsolation(rec.tenantId, targetTenantId)
        );
        const scopedTc = tc.filter((rec) =>
          assertTenantIsolation(rec.tenantId, targetTenantId)
        );
        if (scopedUsers.length > 0) setAllUsers(scopedUsers);
        if (scopedClasses.length > 0) setClasses(scopedClasses);
        if (scopedTc.length > 0) setTeacherClasses(scopedTc);
      } finally {
        setHydratedForId(requestedProfileId);
      }
    },
    [syncFromStore, targetTenantId]
  );

  useEffect(() => {
    if (!profileId || handledByCurrentPage || !authUser) {
      lastDeniedKeyRef.current = '';
      return;
    }
    void hydrateData(profileId);
  }, [authUser, handledByCurrentPage, hydrateData, profileId]);

  const handleUserChange = useCallback(() => {
    if (!profileId || handledByCurrentPage) return;
    void hydrateData(profileId);
  }, [handledByCurrentPage, hydrateData, profileId]);

  useEventListener(EVENTS.USER_CHANGE, handleUserChange);
  useEventListener(EVENTS.CLASS_CHANGE, handleUserChange);

  const clearProfileParam = useCallback(() => {
    if (!searchParams.has('profile')) return;
    const next = new URLSearchParams(searchParams);
    next.delete('profile');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const targetUser = useMemo(() => {
    if (!profileId) return null;
    const fromState = allUsers.find((u) => u.id === profileId);
    if (fromState) return fromState;
    const fromStore = reactiveStore
      .getCollection<User>('users', targetTenantId)
      .find((u) => u.id === profileId);
    return fromStore || null;
  }, [allUsers, profileId, targetTenantId]);

  const effectiveUsers = useMemo(() => {
    if (allUsers.length > 0) return allUsers;
    return reactiveStore
      .getCollection<User>('users', targetTenantId)
      .filter((u) => assertTenantIsolation(u.tenantId, targetTenantId));
  }, [allUsers, targetTenantId]);

  const effectiveClasses = useMemo(() => {
    if (classes.length > 0) return classes;
    return reactiveStore
      .getCollection<Class>('classes', targetTenantId)
      .filter((c) => assertTenantIsolation(c.tenantId, targetTenantId));
  }, [classes, targetTenantId]);

  const effectiveTeacherClasses = useMemo(() => {
    if (teacherClasses.length > 0) return teacherClasses;
    return reactiveStore
      .getCollection<TeacherClass>('teacherClasses', targetTenantId)
      .filter((tc) => assertTenantIsolation(tc.tenantId, targetTenantId));
  }, [targetTenantId, teacherClasses]);

  const accessDecision = useMemo(() => {
    if (!profileId || handledByCurrentPage || !authUser || !targetUser) return null;
    return resolveProfileAccess(authUser, targetUser, {
      activeTenant,
      isSuperAdminImpersonating,
      allUsers: effectiveUsers,
      classes: effectiveClasses,
      teacherClasses: effectiveTeacherClasses,
    });
  }, [
    activeTenant,
    authUser,
    effectiveClasses,
    effectiveTeacherClasses,
    effectiveUsers,
    handledByCurrentPage,
    isSuperAdminImpersonating,
    profileId,
    targetUser,
  ]);

  // Enforce RBAC denial / not-found cleanup cleanly once hydrated
  useEffect(() => {
    if (!profileId || handledByCurrentPage || !authUser) return;
    const deniedKey = `${targetTenantId}:${authUser.id}:${profileId}`;
    if (!targetUser) {
      if (hydratedForId === profileId && lastDeniedKeyRef.current !== deniedKey) {
        lastDeniedKeyRef.current = deniedKey;
        toast.error('Requested profile could not be found in this campus.');
        clearProfileParam();
      }
      return;
    }

    if (accessDecision && !accessDecision.allowed) {
      // Wait for hydration before rejecting teacher/parent lookups whose store might be partial
      const mayNeedHydration =
        hydratedForId !== profileId &&
        (authUser.role === 'teacher' || authUser.role === 'parent');
      if (!mayNeedHydration && lastDeniedKeyRef.current !== deniedKey) {
        lastDeniedKeyRef.current = deniedKey;
        toast.error(accessDecision.reason || 'You do not have permission to view this profile.');
        clearProfileParam();
      }
    }
  }, [
    accessDecision,
    authUser,
    clearProfileParam,
    handledByCurrentPage,
    hydratedForId,
    profileId,
    targetTenantId,
    targetUser,
  ]);

  if (!profileId || handledByCurrentPage || !authUser || !targetUser || !accessDecision?.allowed) {
    return null;
  }

  const effectiveRole = isSuperAdminImpersonating ? 'admin' : authUser.role;
  const canOpenAdminActions = effectiveRole === 'admin';

  const openInAdminDirectory = (target: User) => {
    const tab = target.isArchived
      ? 'archived'
      : target.role === 'student'
        ? 'by_class'
        : target.role === 'teacher'
          ? 'teachers'
          : target.role === 'parent'
            ? 'parents'
            : 'staff';
    const token = target.regNo || target.schoolId || target.name;
    navigate(
      `/admin/users?tab=${tab}&search=${encodeURIComponent(token)}&profile=${encodeURIComponent(target.id)}`
    );
  };

  return (
    <UserProfileDrawer
      isOpen={true}
      onClose={clearProfileParam}
      user={targetUser}
      allUsers={effectiveUsers}
      classes={effectiveClasses}
      access={accessDecision}
      onEditUser={canOpenAdminActions && !accessDecision.readOnly ? openInAdminDirectory : undefined}
      onArchivedOrRestored={() => void hydrateData(profileId)}
    />
  );
}
