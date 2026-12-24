// src/components/ProtectedRoute.tsx
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { getEffectiveTenantStatus, SUPERADMIN_TENANT_ID } from '@/lib/saas/tenantManager';
import type { UserRole } from '@/types';
import { Loader2 } from 'lucide-react';

const ALLOWED_DASHBOARD_ROLES: readonly UserRole[] = [
  'superadmin',
  'admin',
  'principal',
  'vice_principal',
  'teacher',
  'accountant',
  'parent',
];

export interface ProtectedRouteProps {
  allowedRoles?: readonly UserRole[];
  redirectTo?: string;
}

export default function ProtectedRoute({
  allowedRoles,
  redirectTo = '/login',
}: ProtectedRouteProps = {}) {
  const { user, isAuthenticated, isLoading, impersonatedTenantId, activeTenant } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (
    !isAuthenticated ||
    !user ||
    user.isArchived ||
    user.status === 'inactive' ||
    !ALLOWED_DASHBOARD_ROLES.includes(user.role)
  ) {
    return <Navigate to={redirectTo} state={{ from: location }} replace />;
  }

  if (user.role !== 'superadmin' && activeTenant) {
    const effectiveTenantStatus = getEffectiveTenantStatus(activeTenant);
    if (effectiveTenantStatus === 'suspended' || effectiveTenantStatus === 'archived') {
      return <Navigate to={redirectTo} state={{ from: location }} replace />;
    }
  }

  const isSuperAdminImpersonating =
    user.role === 'superadmin' &&
    Boolean(impersonatedTenantId) &&
    impersonatedTenantId !== SUPERADMIN_TENANT_ID;

  if (
    allowedRoles &&
    allowedRoles.length > 0 &&
    !allowedRoles.includes(user.role) &&
    !isSuperAdminImpersonating
  ) {
    return <Navigate to={`/${user.role}/dashboard`} replace />;
  }

  return <Outlet />;
}
