import {
  assertTenantIsolation,
  hasModuleEnabled,
  normalizeTenantId,
  SUPERADMIN_TENANT_ID,
} from '@/lib/saas/tenantManager';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import { resolveTeacherClassesAndStudents } from '@/lib/teacher/teacherScope';
import type { Class, SaaSTenant, TeacherClass, User } from '@/types';

export interface ProfileAccessDecision {
  allowed: boolean;
  reason?: string;
  headerLabel: string;
  readOnly: boolean;
  showCredentialsSummary: boolean;
  showFinancials: boolean;
  showAttendance: boolean;
  showPayroll: boolean;
  showAuditTrail: boolean;
  showDocumentsChecklist: boolean;
  showSensitiveIds: boolean;
  showFamilyGraph: boolean;
  allowFamilyLinkMutation: boolean;
  allowArchiveRestore: boolean;
  /**
   * null = allowed to switch to any member in the tenant.
   * Set<string> = strictly restricted to switching only within these user IDs.
   */
  allowSwitchToMemberIds: Set<string> | null;
}

export interface ResolveProfileAccessOptions {
  activeTenant?: SaaSTenant | null;
  isSuperAdminImpersonating?: boolean;
  allUsers?: User[];
  classes?: Class[];
  teacherClasses?: TeacherClass[];
}

export const FULL_PROFILE_ACCESS: ProfileAccessDecision = {
  allowed: true,
  headerLabel: '360° Identity & Ledger Profile',
  readOnly: false,
  showCredentialsSummary: true,
  showFinancials: true,
  showAttendance: true,
  showPayroll: true,
  showAuditTrail: true,
  showDocumentsChecklist: true,
  showSensitiveIds: true,
  showFamilyGraph: true,
  allowFamilyLinkMutation: true,
  allowArchiveRestore: true,
  allowSwitchToMemberIds: null,
};

function denied(reason: string): ProfileAccessDecision {
  return {
    allowed: false,
    reason,
    headerLabel: 'User Profile',
    readOnly: true,
    showCredentialsSummary: false,
    showFinancials: false,
    showAttendance: false,
    showPayroll: false,
    showAuditTrail: false,
    showDocumentsChecklist: false,
    showSensitiveIds: false,
    showFamilyGraph: false,
    allowFamilyLinkMutation: false,
    allowArchiveRestore: false,
    allowSwitchToMemberIds: new Set<string>(),
  };
}

function isActiveRecord(u: User): boolean {
  if (u.isArchived || u.status === 'inactive') return false;
  if (u.role === 'student' && u.studentLifecycleStatus && u.studentLifecycleStatus !== 'Active') {
    return false;
  }
  return true;
}

/**
 * Resolves strict RBAC and tenant-isolation access rules for viewing a target user's profile.
 */
export function resolveProfileAccess(
  viewer: User | null | undefined,
  target: User | null | undefined,
  options: ResolveProfileAccessOptions = {}
): ProfileAccessDecision {
  if (!viewer || viewer.isArchived || viewer.status === 'inactive' || viewer.role === 'student') {
    return denied('Your account does not have permission to view profiles.');
  }
  if (!target) {
    return denied('Profile record not found.');
  }

  const {
    activeTenant = null,
    isSuperAdminImpersonating = false,
    allUsers = [],
    classes = [],
    teacherClasses = [],
  } = options;

  const isImpersonating = Boolean(
    viewer.role === 'superadmin' &&
      isSuperAdminImpersonating &&
      activeTenant?.id &&
      activeTenant.id !== SUPERADMIN_TENANT_ID
  );
  const effectiveRole = isImpersonating ? 'admin' : viewer.role;
  const targetTenantId = normalizeTenantId(activeTenant?.id || viewer.tenantId);

  // Enforce strict tenant isolation across all campus-scoped views
  if (effectiveRole !== 'superadmin' && !assertTenantIsolation(target.tenantId, targetTenantId)) {
    return denied('You cannot view profiles belonging to another campus.');
  }

  const isSelf = viewer.id === target.id;
  const feesEnabled = effectiveRole === 'superadmin' || hasModuleEnabled('fees', activeTenant);

  // Platform SuperAdmin (not impersonating a campus)
  if (effectiveRole === 'superadmin') {
    if (!isSelf && target.tenantId && !assertTenantIsolation(target.tenantId, SUPERADMIN_TENANT_ID)) {
      return denied('Switch into the school tenant to inspect campus member profiles.');
    }
    return FULL_PROFILE_ACCESS;
  }

  // Campus Admin (or SuperAdmin impersonating a campus tenant)
  if (effectiveRole === 'admin') {
    if (!isSelf && !hasUserPermission(viewer, 'users.view')) {
      return denied('You do not have permission to view user profiles.');
    }
    const canEdit = hasUserPermission(viewer, 'users.edit');
    const canArchive = hasUserPermission(viewer, 'users.archive');
    return {
      allowed: true,
      headerLabel: '360° Identity & Ledger Profile',
      readOnly: !canEdit && !canArchive,
      showCredentialsSummary: true,
      showFinancials: feesEnabled,
      showAttendance: true,
      showPayroll: true,
      showAuditTrail: true,
      showDocumentsChecklist: true,
      showSensitiveIds: true,
      showFamilyGraph: true,
      allowFamilyLinkMutation: canEdit,
      allowArchiveRestore: canArchive,
      allowSwitchToMemberIds: null,
    };
  }

  // Principal
  if (effectiveRole === 'principal') {
    if (!isSelf && !hasUserPermission(viewer, 'users.view')) {
      return denied('You do not have permission to view user profiles.');
    }
    if (!isSelf && (target.role === 'superadmin' || target.role === 'admin')) {
      return denied('Principal accounts cannot inspect administrator security profiles.');
    }
    const canArchive = hasUserPermission(viewer, 'users.archive');
    if (!isSelf && target.isArchived && !canArchive) {
      return denied('Archived records are restricted to administrators.');
    }
    const allowedMemberIds = new Set<string>(
      allUsers
        .filter(
          (u) =>
            assertTenantIsolation(u.tenantId, targetTenantId) &&
            u.role !== 'superadmin' &&
            u.role !== 'admin' &&
            (u.id === viewer.id || !u.isArchived || canArchive)
        )
        .map((u) => u.id)
    );
    allowedMemberIds.add(target.id);

    return {
      allowed: true,
      headerLabel:
        target.role === 'teacher' ? 'Faculty Profile' : 'Student & Family Profile',
      readOnly: true,
      showCredentialsSummary: hasUserPermission(viewer, 'users.reset_credentials'),
      showFinancials: feesEnabled,
      showAttendance: true,
      showPayroll: target.role !== 'admin' && target.role !== 'superadmin',
      showAuditTrail: true,
      showDocumentsChecklist: true,
      showSensitiveIds: true,
      showFamilyGraph: true,
      allowFamilyLinkMutation: false,
      allowArchiveRestore: false,
      allowSwitchToMemberIds: allUsers.length > 0 ? allowedMemberIds : null,
    };
  }

  // Vice Principal: strictly read-only profile access (attendance & fees view only; no edits/archive/security/credentials/salary)
  if (effectiveRole === 'vice_principal') {
    if (!isSelf && (target.role === 'superadmin' || target.role === 'admin')) {
      return denied('Vice Principal accounts cannot inspect administrator security profiles.');
    }
    if (!isSelf && target.isArchived) {
      return denied('Archived records are restricted to administrators.');
    }
    const allowedMemberIds = new Set<string>(
      allUsers
        .filter(
          (u) =>
            assertTenantIsolation(u.tenantId, targetTenantId) &&
            u.role !== 'superadmin' &&
            u.role !== 'admin' &&
            (u.id === viewer.id || !u.isArchived)
        )
        .map((u) => u.id)
    );
    allowedMemberIds.add(target.id);

    return {
      allowed: true,
      headerLabel:
        target.role === 'teacher'
          ? 'Faculty Profile (Read-Only)'
          : target.role === 'student'
            ? 'Student Profile (Attendance & Fees)'
            : target.role === 'parent'
              ? 'Guardian Profile (Read-Only)'
              : 'Staff Profile (Read-Only)',
      readOnly: true,
      showCredentialsSummary: false,
      showFinancials: feesEnabled,
      showAttendance: true,
      showPayroll: false,
      showAuditTrail: false,
      showDocumentsChecklist: false,
      showSensitiveIds: false,
      showFamilyGraph: target.role === 'student' || target.role === 'parent',
      allowFamilyLinkMutation: false,
      allowArchiveRestore: false,
      allowSwitchToMemberIds: allUsers.length > 0 ? allowedMemberIds : new Set([target.id]),
    };
  }

  // Accountant: read-only student/parent fee-focused profile (NO credentials, NO audit, NO archive/delete)
  if (effectiveRole === 'accountant') {
    if (!isSelf && !feesEnabled) {
      return denied('The fees module is not enabled for this campus.');
    }
    if (!isSelf && target.role !== 'student' && target.role !== 'parent') {
      return denied('Accountant profile view is scoped to students and parents.');
    }
    const allowedFamilyIds = new Set<string>(
      allUsers
        .filter(
          (u) =>
            assertTenantIsolation(u.tenantId, targetTenantId) &&
            (u.role === 'student' || u.role === 'parent') &&
            isActiveRecord(u)
        )
        .map((u) => u.id)
    );
    allowedFamilyIds.add(target.id);

    return {
      allowed: true,
      headerLabel:
        target.role === 'student'
          ? 'Student Profile & Fee Summary'
          : 'Guardian Profile & Fee Summary',
      readOnly: true,
      showCredentialsSummary: false,
      showFinancials: feesEnabled,
      showAttendance: false,
      showPayroll: false,
      showAuditTrail: false,
      showDocumentsChecklist: false,
      showSensitiveIds: true,
      showFamilyGraph: true,
      allowFamilyLinkMutation: false,
      allowArchiveRestore: false,
      allowSwitchToMemberIds: allUsers.length > 0 ? allowedFamilyIds : new Set([target.id]),
    };
  }

  // Teacher: strictly scoped to active students in assigned classes (read-only, no fees/credentials/CNIC/audit)
  if (effectiveRole === 'teacher') {
    if (isSelf) {
      return {
        allowed: true,
        headerLabel: 'My Profile',
        readOnly: true,
        showCredentialsSummary: false,
        showFinancials: false,
        showAttendance: false,
        showPayroll: false,
        showAuditTrail: false,
        showDocumentsChecklist: false,
        showSensitiveIds: false,
        showFamilyGraph: false,
        allowFamilyLinkMutation: false,
        allowArchiveRestore: false,
        allowSwitchToMemberIds: new Set([viewer.id]),
      };
    }

    const scope = resolveTeacherClassesAndStudents(
      viewer,
      classes,
      teacherClasses,
      allUsers
    );
    const assignedStudentIds = new Set(scope.allActiveStudents.map((s) => s.id));
    if (target.role !== 'student' || !assignedStudentIds.has(target.id)) {
      return denied('You can only view profiles of students in your assigned classes.');
    }

    return {
      allowed: true,
      headerLabel: 'Student Profile',
      readOnly: true,
      showCredentialsSummary: false,
      showFinancials: false,
      showAttendance: true,
      showPayroll: false,
      showAuditTrail: false,
      showDocumentsChecklist: false,
      showSensitiveIds: false,
      showFamilyGraph: false,
      allowFamilyLinkMutation: false,
      allowArchiveRestore: false,
      allowSwitchToMemberIds: assignedStudentIds,
    };
  }

  // Parent: strictly scoped to self and explicitly linked active children only
  if (effectiveRole === 'parent') {
    const linkedIds = new Set(Array.isArray(viewer.studentIds) ? viewer.studentIds : []);
    const isLinkedActiveChild =
      target.role === 'student' && linkedIds.has(target.id) && isActiveRecord(target);

    if (!isSelf && !isLinkedActiveChild) {
      return denied('You can only view your own profile and your linked children.');
    }

    const switchable = new Set<string>([viewer.id]);
    for (const u of allUsers) {
      if (
        assertTenantIsolation(u.tenantId, targetTenantId) &&
        u.role === 'student' &&
        linkedIds.has(u.id) &&
        isActiveRecord(u)
      ) {
        switchable.add(u.id);
      }
    }
    switchable.add(target.id);

    return {
      allowed: true,
      headerLabel: isSelf ? 'My Guardian Profile' : 'Child Profile',
      readOnly: true,
      showCredentialsSummary: false,
      showFinancials: feesEnabled,
      showAttendance: true,
      showPayroll: false,
      showAuditTrail: false,
      showDocumentsChecklist: false,
      showSensitiveIds: false,
      showFamilyGraph: isSelf,
      allowFamilyLinkMutation: false,
      allowArchiveRestore: false,
      allowSwitchToMemberIds: switchable,
    };
  }

  return denied('Access denied for this profile.');
}

/**
 * Safely appends `profile=<userId>` to an internal route path without duplicating or clobbering existing query params.
 */
export function buildProfileDeepLinkHref(baseHref: string, userId: string): string {
  const safeId = userId.trim();
  if (!safeId || !baseHref) return baseHref;
  const hashIdx = baseHref.indexOf('#');
  const hash = hashIdx >= 0 ? baseHref.slice(hashIdx) : '';
  const withoutHash = hashIdx >= 0 ? baseHref.slice(0, hashIdx) : baseHref;
  const qIdx = withoutHash.indexOf('?');
  const path = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  const rawQuery = qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '';
  const params = new URLSearchParams(rawQuery);
  params.set('profile', safeId);
  const queryString = params.toString();
  return `${path}${queryString ? `?${queryString}` : ''}${hash}`;
}
