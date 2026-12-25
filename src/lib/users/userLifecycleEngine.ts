import {
  ActivityLogEntry,
  AttendanceRecord,
  FeeRecord,
  StudentLifecycleStatus,
  User,
} from '@/types';
import {
  getAllUsers,
  getUserById,
  recordActivityLog,
  updateUser,
} from '@/lib/api';
import { formatPkPhone } from '@/lib/phoneUtils';
import { assertTenantIsolation, getActiveTenantId } from '@/lib/saas/tenantManager';

export type SuggestedSiblingDiscount = 'Sibling 20%' | 'Sibling 40%' | null;

export interface ArchiveUserOptions {
  archivedBy: string;
  archivedByRole?: string;
  reason?: string;
  lifecycleStatus?: StudentLifecycleStatus;
}

export interface FamilyMatchQuery {
  fatherCnic?: string;
  fatherName?: string;
  phone?: string;
  whatsappPhone?: string;
  excludeUserId?: string;
  users?: User[];
  tenantId?: string;
}

function isActiveEnrolledStudent(u: User): boolean {
  if (u.isArchived) return false;
  const status = (u.status || '').trim().toLowerCase();
  if (status === 'inactive' || status === 'archived' || status === 'deleted') return false;
  const lifecycle = (u.studentLifecycleStatus || '').trim().toLowerCase();
  if (lifecycle && lifecycle !== 'active') return false;
  return true;
}

const PLACEHOLDER_FATHERS = new Set([
  'guardian',
  'n/a',
  'na',
  'none',
  'null',
  'undefined',
  'unknown',
  'father',
  'parent',
]);

function normalizeFatherNameForMatch(raw?: string | null): string {
  if (!raw) return '';
  const cleaned = String(raw)
    .trim()
    .replace(/\s*\(parent\)\s*$/i, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 2 || PLACEHOLDER_FATHERS.has(cleaned)) return '';
  return cleaned;
}

export interface FamilyMatchResult {
  siblings: User[];
  matchingParents: User[];
  suggestedHouseholdId: string;
  suggestedDiscount: SuggestedSiblingDiscount;
}

export interface LinkFamilyHouseholdInput {
  studentIds: string[];
  parentId?: string;
  fatherCnic?: string;
  users?: User[];
  performedBy?: string;
  performedByRole?: string;
}

export interface LinkFamilyHouseholdResult {
  householdId: string;
  updatedCount: number;
}

export interface UserFinancialAndAttendanceSummary {
  totalBilled: number;
  totalPaid: number;
  pendingBalance: number;
  overdueCount: number;
  feeRecordsCount: number;
  presentDays: number;
  lateDays: number;
  absentDays: number;
  leaveDays: number;
  totalMarkedDays: number;
  attendancePercentage: number;
  hasAttendanceData: boolean;
  monthlySalary: number;
}

/**
 * Masks sensitive credentials (PIN, password, parent portal key) so plaintext secrets
 * are never rendered in profile drawers, tables, or audit exports.
 */
export function maskCredentialSecret(
  value?: string | null,
  visibleSuffix = 0
): string {
  if (value === undefined || value === null) return '—';
  const str = String(value).trim();
  if (!str) return '—';

  // Never leak short secrets like 4-digit PINs even if a positive visibleSuffix is requested.
  const safeSuffixLen =
    visibleSuffix > 0 && str.length > 4
      ? Math.min(Math.floor(visibleSuffix), str.length - 4)
      : 0;

  if (safeSuffixLen === 0) {
    return '••••';
  }
  return `••••${str.slice(-safeSuffixLen)}`;
}

/**
 * Strips all non-digit characters from a Pakistani CNIC / B-Form string
 * so hyphenated (`38302-1234567-1`) and raw (`3830212345671`) values compare equally.
 */
export function normalizeCnicDigits(cnic?: string | null): string {
  if (!cnic) return '';
  return String(cnic).replace(/\D/g, '');
}

/**
 * Formats a 13-digit CNIC/B-Form into `XXXXX-XXXXXXX-X` for display.
 */
export function formatCnicDisplay(cnic?: string | null): string {
  const digits = normalizeCnicDigits(cnic);
  if (digits.length === 13) {
    return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`;
  }
  return cnic?.trim() || '—';
}

/**
 * Extracts a canonical 10-digit Pakistani mobile subscriber number (`3xxxxxxxxx`)
 * from `+923...`, `03...`, `923...`, or `00923...` inputs for family graph matching.
 */
export function normalizeMobile10(raw?: string | null): string {
  const formatted = formatPkPhone(raw);
  if (!formatted) return '';
  const digits = formatted.replace(/\D/g, '');
  if (digits.startsWith('92') && digits.length === 12) {
    return digits.slice(2);
  }
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return '';
}

/**
 * Checks whether a user account is a protected system/root administrator
 * that must never be soft-archived.
 */
export function isProtectedRootAccount(user: Pick<User, 'id' | 'role' | 'schoolId'>): boolean {
  const normalizedSchoolId = (user.schoolId || '').trim().toUpperCase();
  return (
    user.role === 'superadmin' ||
    user.id === 'user-root-admin' ||
    user.id === 'user-superadmin' ||
    normalizedSchoolId === 'ADM001' ||
    normalizedSchoolId === 'SUP001'
  );
}

/**
 * Soft-archives a user account by setting `isArchived: true` and `status: 'inactive'`
 * while preserving all historical fee ledgers, attendance records, homework, and submissions.
 */
export async function archiveUserRecord(
  userId: string,
  options: ArchiveUserOptions
): Promise<User> {
  const target = await getUserById(userId);
  if (!target) {
    throw new Error(`User "${userId}" not found.`);
  }

  if (isProtectedRootAccount(target)) {
    throw new Error('Root Admin (ADM001) and SuperAdmin accounts cannot be archived.');
  }

  const archivedAt = new Date().toISOString();
  const revokedAtMs = Date.now();
  const reason = options.reason?.trim() || 'Archived by Administrator';
  const patch: Partial<User> = {
    isArchived: true,
    status: 'inactive',
    archivedAt,
    archivedBy: options.archivedBy,
    archiveReason: reason,
    sessionRevokedBefore: revokedAtMs,
  };

  if (target.role === 'student') {
    patch.studentLifecycleStatus =
      options.lifecycleStatus ||
      (target.studentLifecycleStatus && target.studentLifecycleStatus !== 'Active'
        ? target.studentLifecycleStatus
        : 'Left');
  }

  const updated = await updateUser(userId, patch);

  if (target.role === 'student') {
    const allUsers = await getAllUsers();
    const userById = new Map(allUsers.map((u) => [u.id, u]));
    const targetHouseholdId = target.householdId?.trim() || '';
    const linkedParents = allUsers.filter((u) => {
      if (u.role !== 'parent') return false;
      const inStudentIds = Array.isArray(u.studentIds) && u.studentIds.includes(userId);
      const sharesHousehold = Boolean(
        targetHouseholdId && u.householdId?.trim() === targetHouseholdId
      );
      return inStudentIds || sharesHousehold;
    });
    for (const parent of linkedParents) {
      const parentHouseholdId = parent.householdId?.trim() || '';
      const candidateChildIds = new Set<string>(
        Array.isArray(parent.studentIds) ? parent.studentIds : []
      );
      if (parentHouseholdId) {
        for (const u of allUsers) {
          if (u.role === 'student' && u.householdId?.trim() === parentHouseholdId) {
            candidateChildIds.add(u.id);
          }
        }
      }
      const remainingActiveChildren = Array.from(candidateChildIds).filter((sid) => {
        if (sid === userId) return false;
        const child = userById.get(sid);
        return Boolean(
          child &&
            child.role === 'student' &&
            !child.isArchived &&
            child.status !== 'inactive' &&
            (!child.studentLifecycleStatus || child.studentLifecycleStatus === 'Active')
        );
      });
      if (remainingActiveChildren.length === 0) {
        await updateUser(parent.id, { sessionRevokedBefore: revokedAtMs });
      }
    }
  }

  await recordActivityLog({
    action: `Soft-archived ${target.role} ${target.name} (${target.regNo || target.schoolId}) — ${reason}`,
    user: options.archivedBy,
    role: options.archivedByRole || 'admin',
    type: 'user_management',
    metadata: {
      event: 'user_archived',
      targetUserId: updated.id,
      targetName: updated.name,
      targetRole: updated.role,
      targetSchoolId: updated.schoolId,
      targetRegNo: updated.regNo || null,
      reason,
      archivedAt,
    },
  });

  return updated;
}

/**
 * Restores a previously soft-archived user back to active status and records an audit log entry.
 */
export async function restoreArchivedUser(
  userId: string,
  restoredBy: string,
  restoredByRole?: string
): Promise<User> {
  const target = await getUserById(userId);
  if (!target) {
    throw new Error(`User "${userId}" not found.`);
  }

  const patch: Partial<User> = {
    isArchived: false,
    status: 'active',
    archivedAt: '',
    archivedBy: '',
    archiveReason: '',
  };

  if (target.role === 'student') {
    patch.studentLifecycleStatus = 'Active';
  }

  const updated = await updateUser(userId, patch);

  await recordActivityLog({
    action: `Restored archived ${target.role} ${target.name} (${target.regNo || target.schoolId}) to active status`,
    user: restoredBy,
    role: restoredByRole || 'admin',
    type: 'user_management',
    metadata: {
      event: 'user_restored',
      targetUserId: updated.id,
      targetName: updated.name,
      targetRole: updated.role,
      targetSchoolId: updated.schoolId,
      targetRegNo: updated.regNo || null,
    },
  });

  return updated;
}

/**
 * Pure family-graph matching engine.
 * Detects Active enrolled siblings in the same tenant strictly by:
 * - normalized 13-digit Father CNIC, OR
 * - normalized 10-digit PK mobile number (`phone` / `whatsappPhone`) + normalized `fatherName`
 * Never grants sibling matches or discounts to Left/Struck-Off/archived students or phone-only collisions.
 */
export function findFamilyMatches({
  fatherCnic,
  fatherName,
  phone,
  whatsappPhone,
  excludeUserId,
  users = [],
  tenantId,
}: FamilyMatchQuery): FamilyMatchResult {
  const effectiveTenantId = tenantId || getActiveTenantId();
  const targetCnic = normalizeCnicDigits(fatherCnic);
  const hasValidCnic = targetCnic.length === 13;
  const targetFatherNorm = normalizeFatherNameForMatch(fatherName);

  const phone10 = normalizeMobile10(phone);
  const wa10 = normalizeMobile10(whatsappPhone);
  const targetPhones = new Set([phone10, wa10].filter(Boolean));

  const tenantUsers = users.filter(
    (u) => !u.isArchived && assertTenantIsolation(u.tenantId, effectiveTenantId)
  );

  const siblings =
    hasValidCnic || (targetPhones.size > 0 && Boolean(targetFatherNorm))
      ? tenantUsers.filter((u) => {
          if (u.role !== 'student' || u.id === excludeUserId) return false;
          if (!isActiveEnrolledStudent(u)) return false;
          const cnicMatch =
            hasValidCnic && normalizeCnicDigits(u.fatherCnic) === targetCnic;
          const uPhone10 = normalizeMobile10(u.phone);
          const uWa10 = normalizeMobile10(u.whatsappPhone);
          const uFatherNorm = normalizeFatherNameForMatch(u.fatherName);
          const phoneAndFatherMatch =
            targetPhones.size > 0 &&
            Boolean(targetFatherNorm) &&
            Boolean(uFatherNorm) &&
            uFatherNorm === targetFatherNorm &&
            ((uPhone10 && targetPhones.has(uPhone10)) ||
              (uWa10 && targetPhones.has(uWa10)));
          return cnicMatch || phoneAndFatherMatch;
        })
      : [];

  const siblingIds = new Set(siblings.map((s) => s.id));

  const matchingParents = tenantUsers.filter((u) => {
    if (u.role !== 'parent' || u.id === excludeUserId) return false;
    const linkedStudentIds = Array.isArray(u.studentIds) ? u.studentIds : [];
    const linkedToSibling = linkedStudentIds.some((sid) => siblingIds.has(sid));
    const linkedToExcluded = Boolean(excludeUserId && linkedStudentIds.includes(excludeUserId));

    const parentCnicMatch =
      hasValidCnic &&
      (normalizeCnicDigits(u.fatherCnic) === targetCnic ||
        normalizeCnicDigits(u.cnic) === targetCnic);

    const pPhone10 = normalizeMobile10(u.phone);
    const pWa10 = normalizeMobile10(u.whatsappPhone);
    const parentPhoneMatch =
      targetPhones.size > 0 &&
      ((pPhone10 && targetPhones.has(pPhone10)) ||
        (pWa10 && targetPhones.has(pWa10)));

    return linkedToSibling || linkedToExcluded || parentCnicMatch || parentPhoneMatch;
  });

  const existingHouseholdId =
    siblings.find((s) => s.householdId?.trim())?.householdId?.trim() ||
    matchingParents.find((p) => p.householdId?.trim())?.householdId?.trim() ||
    '';

  let suggestedHouseholdId = existingHouseholdId;
  if (!suggestedHouseholdId) {
    if (hasValidCnic) {
      suggestedHouseholdId = `hh-${targetCnic}`;
    } else if (phone10) {
      suggestedHouseholdId = `hh-${phone10}`;
    } else if (wa10) {
      suggestedHouseholdId = `hh-${wa10}`;
    }
  }

  let suggestedDiscount: SuggestedSiblingDiscount = null;
  if (siblings.length >= 2) {
    suggestedDiscount = 'Sibling 40%';
  } else if (siblings.length === 1) {
    suggestedDiscount = 'Sibling 20%';
  }

  return {
    siblings,
    matchingParents,
    suggestedHouseholdId,
    suggestedDiscount,
  };
}

/**
 * Links a group of sibling student IDs (and optional parent account) under a unified
 * deterministic `householdId`, merging `parent.studentIds` without duplicates.
 */
export async function linkFamilyHousehold({
  studentIds,
  parentId,
  fatherCnic,
  users,
  performedBy = 'Administrator',
  performedByRole = 'admin',
}: LinkFamilyHouseholdInput): Promise<LinkFamilyHouseholdResult> {
  const uniqueStudentIds = Array.from(new Set(studentIds.filter(Boolean)));
  if (uniqueStudentIds.length === 0 && !parentId) {
    throw new Error('At least one studentId or parentId is required to link a household.');
  }

  const allUsers = users ?? (await getAllUsers());
  const userMap = new Map(allUsers.map((u) => [u.id, u]));

  const resolveUser = async (id: string): Promise<User | undefined> => {
    return userMap.get(id) ?? (await getUserById(id).catch(() => undefined));
  };

  const activeTenantId = getActiveTenantId();
  const studentRecords: User[] = [];
  for (const sid of uniqueStudentIds) {
    const rec = await resolveUser(sid);
    if (rec) {
      if (!assertTenantIsolation(rec.tenantId, activeTenantId)) {
        throw new Error(`Cross-tenant family link denied for student "${sid}".`);
      }
      if (rec.role !== 'student') {
        throw new Error(`Invalid family link: user "${sid}" is not a student account.`);
      }
      studentRecords.push(rec);
    }
  }

  const parentRecord = parentId ? await resolveUser(parentId) : undefined;
  if (parentRecord) {
    if (!assertTenantIsolation(parentRecord.tenantId, activeTenantId)) {
      throw new Error(`Cross-tenant family link denied for parent "${parentId}".`);
    }
    if (parentRecord.role !== 'parent') {
      throw new Error(`Invalid family link: user "${parentId}" is not a parent account.`);
    }
  }

  const existingHousehold =
    studentRecords.find((s) => s.householdId?.trim())?.householdId?.trim() ||
    parentRecord?.householdId?.trim();

  const cnicDigits =
    normalizeCnicDigits(fatherCnic).length === 13
      ? normalizeCnicDigits(fatherCnic)
      : studentRecords
          .map((s) => normalizeCnicDigits(s.fatherCnic))
          .find((d) => d.length === 13) ||
        (parentRecord ? normalizeCnicDigits(parentRecord.fatherCnic || parentRecord.cnic) : '');

  const firstPhone10 =
    studentRecords
      .map((s) => normalizeMobile10(s.phone) || normalizeMobile10(s.whatsappPhone))
      .find(Boolean) ||
    (parentRecord ? normalizeMobile10(parentRecord.phone) : '');

  const householdId =
    existingHousehold ||
    (cnicDigits.length === 13
      ? `hh-${cnicDigits}`
      : firstPhone10
      ? `hh-${firstPhone10}`
      : `hh-${uniqueStudentIds[0] || parentId}`);

  let updatedCount = 0;

  for (const sid of uniqueStudentIds) {
    const existing = studentRecords.find((s) => s.id === sid);
    if (!existing || existing.householdId !== householdId) {
      await updateUser(sid, { householdId });
      updatedCount += 1;
    }
  }

  if (parentId) {
    const currentLinked = Array.isArray(parentRecord?.studentIds)
      ? parentRecord.studentIds
      : [];
    const mergedStudentIds = Array.from(new Set([...currentLinked, ...uniqueStudentIds]));
    const needsParentUpdate =
      !parentRecord ||
      parentRecord.householdId !== householdId ||
      mergedStudentIds.length !== currentLinked.length ||
      mergedStudentIds.some((id, idx) => currentLinked[idx] !== id);

    if (needsParentUpdate) {
      await updateUser(parentId, {
        studentIds: mergedStudentIds,
        householdId,
      });
      updatedCount += 1;
    }
  }

  if (updatedCount > 0) {
    await recordActivityLog({
      action: `Linked ${uniqueStudentIds.length} student(s)${
        parentRecord ? ` and parent ${parentRecord.name}` : ''
      } to household ${householdId}`,
      user: performedBy,
      role: performedByRole,
      type: 'user_management',
      metadata: {
        event: 'family_household_linked',
        householdId,
        studentIds: uniqueStudentIds,
        parentId: parentId || null,
        updatedCount,
      },
    });
  }

  return { householdId, updatedCount };
}

/**
 * Pure aggregation helper computing fee ledger totals and attendance percentages
 * for a given user (student, parent across linked children, or salaried staff).
 */
export function buildUserFinancialAndAttendanceSummary(
  user: User,
  fees: FeeRecord[],
  attendanceRecords: Array<Partial<AttendanceRecord>>
): UserFinancialAndAttendanceSummary {
  const targetStudentIds =
    user.role === 'parent'
      ? new Set(user.studentIds || [])
      : user.role === 'student'
      ? new Set([user.id])
      : new Set<string>();

  const relevantFees = (fees || []).filter(
    (f) => !f.isDeleted && targetStudentIds.has(f.studentId)
  );

  const todayIso = new Date().toISOString().split('T')[0];

  let totalBilled = 0;
  let totalPaid = 0;
  let pendingBalance = 0;
  let overdueCount = 0;

  for (const fee of relevantFees) {
    const totalFee = Number(fee.totalFee) || 0;
    const paid = Number(fee.paid) || 0;
    const balance =
      fee.balance !== undefined && fee.balance !== null
        ? Math.max(0, Number(fee.balance) || 0)
        : Math.max(0, totalFee - paid);

    totalBilled += totalFee;
    totalPaid += paid;
    pendingBalance += balance;

    if (fee.status === 'overdue' || (balance > 0 && fee.dueDate && fee.dueDate < todayIso)) {
      overdueCount += 1;
    }
  }

  let presentDays = 0;
  let lateDays = 0;
  let absentDays = 0;
  let leaveDays = 0;

  if (targetStudentIds.size > 0) {
    for (const dayRecord of attendanceRecords || []) {
      const entries = Array.isArray(dayRecord.records) ? dayRecord.records : [];
      for (const entry of entries) {
        if (!targetStudentIds.has(entry.studentId)) continue;
        if (entry.status === 'present') presentDays += 1;
        else if (entry.status === 'late') lateDays += 1;
        else if (entry.status === 'absent') absentDays += 1;
        else if (entry.status === 'leave') leaveDays += 1;
      }
    }
  }

  const totalMarkedDays = presentDays + lateDays + absentDays + leaveDays;
  const attendancePercentage =
    totalMarkedDays > 0
      ? Math.round(((presentDays + lateDays) / totalMarkedDays) * 100)
      : 0;

  return {
    totalBilled,
    totalPaid,
    pendingBalance,
    overdueCount,
    feeRecordsCount: relevantFees.length,
    presentDays,
    lateDays,
    absentDays,
    leaveDays,
    totalMarkedDays,
    attendancePercentage,
    hasAttendanceData: totalMarkedDays > 0,
    monthlySalary: Number(user.monthlySalary) || 0,
  };
}

/**
 * Filters and sorts the most recent activity log entries associated with a specific user.
 */
export function filterUserActivityLogs(
  user: User,
  logs: ActivityLogEntry[],
  limit = 15
): ActivityLogEntry[] {
  const tokens = [user.id, user.schoolId, user.regNo, user.name]
    .map((v) => (v || '').trim().toLowerCase())
    .filter((v) => v.length >= 2);

  if (tokens.length === 0) return [];

  return (logs || [])
    .filter((entry) => {
      const meta = entry.metadata || {};
      if (
        meta.targetUserId === user.id ||
        meta.studentId === user.id ||
        meta.parentId === user.id
      ) {
        return true;
      }
      const haystack = `${entry.action || ''} ${entry.user || ''}`.toLowerCase();
      return tokens.some((token) => haystack.includes(token));
    })
    .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
    .slice(0, limit);
}
