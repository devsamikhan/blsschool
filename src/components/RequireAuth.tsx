import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext/AuthContext';
import { getEffectiveTenantStatus, SUPERADMIN_TENANT_ID } from '../lib/saas/tenantManager';
import { UserRole } from '../types';

const ALLOWED_DASHBOARD_ROLES: readonly UserRole[] = [
  'superadmin',
  'admin',
  'principal',
  'vice_principal',
  'teacher',
  'accountant',
  'parent',
];

interface RequireAuthProps {
  children: JSX.Element;
  allowedRoles?: UserRole[];
}

export function RequireAuth({ children, allowedRoles }: RequireAuthProps) {
  const { isAuthenticated, user, isLoading, impersonatedTenantId, activeTenant } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return <div className="min-h-screen flex items-center justify-center">Loading...</div>;
  }

  if (
    !isAuthenticated ||
    !user ||
    user.isArchived ||
    user.status === 'inactive' ||
    user.role === 'student'
  ) {
    // Redirect them to the /login page, but save the current location they were
    // trying to go to when they were redirected. This allows us to send them
    // along to that page after they login, which is a nicer user experience
    // than dropping them off on the home page.
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (user.role !== 'superadmin' && activeTenant) {
    const effectiveTenantStatus = getEffectiveTenantStatus(activeTenant);
    if (effectiveTenantStatus === 'suspended' || effectiveTenantStatus === 'archived') {
      return <Navigate to="/login" state={{ from: location }} replace />;
    }
  }

  if (!ALLOWED_DASHBOARD_ROLES.includes(user.role)) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  const isSuperAdminImpersonating =
    user.role === 'superadmin' &&
    Boolean(impersonatedTenantId) &&
    impersonatedTenantId !== SUPERADMIN_TENANT_ID;

  if (allowedRoles && !allowedRoles.includes(user.role) && !isSuperAdminImpersonating) {
    // Role not allowed, redirect to their appropriate dashboard if allowlisted
    if (!ALLOWED_DASHBOARD_ROLES.includes(user.role)) {
      return <Navigate to="/login" state={{ from: location }} replace />;
    }
    return <Navigate to={`/${user.role}/dashboard`} replace />;
  }

  return children;
}
