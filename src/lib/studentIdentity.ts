import type { FeeRecord, User, UserRole } from '@/types';

/**
 * Canonical role-based School ID prefixes shared across DataManager, auth, and user creation.
 */
export const ROLE_ID_PREFIXES: Record<UserRole, string> = {
  admin: 'ADM',
  principal: 'PRN',
  vice_principal: 'VP',
  teacher: 'TCH',
  accountant: 'ACC',
  parent: 'PAR',
  student: 'STU',
  superadmin: 'SUP',
};

/**
 * Normalizes a Pakistani NADRA B-Form / CNIC number into standard `XXXXX-XXXXXXX-X` format.
 * Leaves non-13-digit inputs trimmed so validators can reject them explicitly.
 */
export function formatPakistaniBForm(raw?: string | null): string {
  const clean = String(raw || '').trim();
  const digits = clean.replace(/\D/g, '');
  if (digits.length !== 13) return clean;
  return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12, 13)}`;
}

/**
 * Returns true strictly when the given NADRA B-Form / CNIC contains exactly 13 digits.
 */
export function isValidPakistaniBForm(raw?: string | null): boolean {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length === 13;
}

/**
 * Normalizes a login identifier for case- and separator-insensitive matching.
 * - Emails (containing `@`): trimmed and lowercased.
 * - IDs / RegNos (e.g. `bls 27 0144`, `bls-27-0144`, `BLS270144`): strips all
 *   spaces, dashes, underscores, and dots, then uppercases → `BLS270144`.
 */
export function normalizeLoginIdentifier(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) {
    return trimmed.toLowerCase();
  }
  return trimmed.replace(/[\s\-_.]+/g, '').toUpperCase();
}

/**
 * Formats a canonical class-free immutable student registration number:
 * `<PREFIX>-<YY>-<4-digit-seq>` (e.g. `BLS-27-0001`).
 */
export function formatCanonicalStudentRegNo(
  year2Digit: string | number,
  seq: number,
  prefix = 'BLS'
): string {
  const yy = String(year2Digit).slice(-2).padStart(2, '0');
  const safeSeq = Math.max(0, Math.floor(seq));
  return `${prefix.toUpperCase()}-${yy}-${String(safeSeq).padStart(4, '0')}`;
}

const PLACEHOLDER_FATHER_NAMES = new Set([
  'guardian',
  'n/a',
  'na',
  'none',
  'null',
  'undefined',
  'unknown',
  '-',
  '—',
  '--',
  'not recorded',
  'not registered',
  'awaiting link',
  'parent',
  'father',
  'guardian on record',
  'respected parent',
]);

const FATHER_NAME_KEYS = [
  'fatherName',
  'father_name',
  'guardianName',
  'guardian_name',
  'parentName',
  'parent_name',
  'fatherOrGuardian',
];

const REG_NO_KEYS = [
  'regNo',
  'reg_no',
  'registrationNumber',
  'registration_number',
  'admissionNo',
  'admission_no',
  'studentRegNo',
  'student_reg_no',
];

const SCHOOL_ID_KEYS = ['schoolId', 'school_id'];

const PARENT_ID_KEYS = ['parentId', 'parent_id'];

const CHILD_LIST_KEYS = ['studentIds', 'student_ids', 'childIds', 'child_ids', 'children'];

const FAMILY_ID_KEYS = ['householdId', 'household_id', 'familyId', 'family_id'];

const LEADING_FEE_ID_PREFIX_RE = /^(?:fee[-_]?records?|fees?)[-_]?/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readStringKey(obj: unknown, keys: string[]): string {
  if (!isRecord(obj)) return '';
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  for (const nestedKey of ['metadata', 'data']) {
    const nested = obj[nestedKey];
    if (!isRecord(nested)) continue;
    for (const key of keys) {
      const val = nested[key];
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
  }
  return '';
}

function readStringArrayKey(obj: unknown, keys: string[]): string[] {
  if (!isRecord(obj)) return [];
  const results: string[] = [];
  const collect = (source: Record<string, unknown>) => {
    for (const key of keys) {
      const val = source[key];
      if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string' && item.trim()) {
            results.push(item.trim());
          } else if (isRecord(item) && typeof item.id === 'string' && item.id.trim()) {
            results.push(item.id.trim());
          }
        }
      }
    }
  };
  collect(obj);
  for (const nestedKey of ['metadata', 'data']) {
    const nested = obj[nestedKey];
    if (isRecord(nested)) collect(nested);
  }
  return results;
}

function normalizePhoneTail(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  const digits = raw.replace(/\D+/g, '');
  if (digits.length < 10) return '';
  return digits.slice(-10);
}

export function isPlaceholderFatherName(raw: unknown): boolean {
  if (typeof raw !== 'string') return true;
  const normalized = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalized) return true;
  return PLACEHOLDER_FATHER_NAMES.has(normalized);
}

/**
 * Strips placeholder labels like "Guardian" / "N/A" and trailing " (Parent)" suffix.
 * Preserves legitimate names such as "Haseeb Arshad Hashmi" or "Guardian 1".
 */
export function cleanFatherName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\s*\(parent\)\s*$/i, '').trim();
  if (isPlaceholderFatherName(trimmed)) return '';
  return trimmed;
}

function cleanRegValue(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (lower === 'n/a' || lower === 'na' || lower === '-' || lower === '—' || lower === 'none') {
    return '';
  }
  return trimmed;
}

function mergeStudentRecords(base: User, override: User): User {
  const merged: User = { ...base, ...override };
  const preserveKeys: Array<keyof User> = [
    'fatherName',
    'regNo',
    'schoolId',
    'phone',
    'whatsappPhone',
    'classId',
    'householdId',
    'address',
    'fatherCnic',
    'bFormNumber',
    'discountType',
  ];
  for (const key of preserveKeys) {
    const overrideVal = override[key];
    const baseVal = base[key];
    const isEmpty =
      overrideVal === undefined ||
      overrideVal === null ||
      (typeof overrideVal === 'string' && !overrideVal.trim());
    if (isEmpty && baseVal !== undefined && baseVal !== null) {
      if (typeof baseVal !== 'string' || baseVal.trim()) {
        (merged as unknown as Record<string, unknown>)[key] = baseVal;
      }
    }
  }
  // Never let a placeholder fatherName override a real one from the directory.
  if (isPlaceholderFatherName(override.fatherName) && !isPlaceholderFatherName(base.fatherName)) {
    merged.fatherName = base.fatherName;
  }
  return merged;
}

export interface LinkedStudentResolution {
  resolvedStudent: User | null;
  isOrphanedStudent: boolean;
  matchedFromDirectory: boolean;
}

/**
 * Safely resolves the student record for a fee voucher without cross-contaminating
 * different students by name. Merges partial prop records with directory entries
 * matching `fee.studentId` and flags genuinely orphaned fee records.
 */
export function resolveLinkedStudentUser(
  fee?: FeeRecord | null,
  student?: User | null,
  allUsers: User[] = []
): LinkedStudentResolution {
  if (!fee) {
    return {
      resolvedStudent: student || null,
      isOrphanedStudent: !student,
      matchedFromDirectory: false,
    };
  }

  const targetId = (fee.studentId || '').trim();
  const dirMatch = targetId ? allUsers.find((u) => u.id === targetId) || null : null;
  const propMatches = Boolean(student && (!targetId || student.id === targetId));

  if (dirMatch && propMatches && student) {
    return {
      resolvedStudent: mergeStudentRecords(dirMatch, student),
      isOrphanedStudent: false,
      matchedFromDirectory: true,
    };
  }
  if (dirMatch) {
    return {
      resolvedStudent: dirMatch,
      isOrphanedStudent: false,
      matchedFromDirectory: true,
    };
  }
  if (propMatches && student) {
    return {
      resolvedStudent: student,
      isOrphanedStudent: false,
      matchedFromDirectory: false,
    };
  }

  return {
    resolvedStudent: null,
    isOrphanedStudent: true,
    matchedFromDirectory: false,
  };
}

export interface StudentIdentityResolveOptions {
  student?: User | null;
  fee?: FeeRecord | null;
  allUsers?: User[];
  fallback?: string;
}

/**
 * Resolves a student's real Father / Guardian name across:
 * 1. Explicit fields on the student record (`fatherName`, `father_name`, `guardianName`, `parentName`, nested `metadata`/`data`)
 * 2. Matching user entry in `allUsers`
 * 3. Snapshot fields on the `fee` record
 * 4. Linked parent user account (`parentId`, `studentIds`/`childIds`, `householdId`/`familyId`, or unique normalized phone)
 * Ignores empty strings and placeholder values like `'Guardian'` or `'N/A'`.
 */
export function resolveStudentFatherName({
  student,
  fee,
  allUsers = [],
  fallback = '—',
}: StudentIdentityResolveOptions): string {
  const targetStudentId = (student?.id || fee?.studentId || '').trim();
  const dirMatch =
    targetStudentId && allUsers.length > 0
      ? allUsers.find((u) => u.id === targetStudentId) || null
      : null;

  // 1 & 2. Direct fields on passed student and directory record
  for (const candidate of [student, dirMatch]) {
    const direct = cleanFatherName(readStringKey(candidate, FATHER_NAME_KEYS));
    if (direct) return direct;
  }

  // 3. Snapshot fields on fee record
  if (fee) {
    const feeSnapshot = cleanFatherName(readStringKey(fee, FATHER_NAME_KEYS));
    if (feeSnapshot) return feeSnapshot;
  }

  // 4. Linked parent account in directory
  if (allUsers.length > 0) {
    const parents = allUsers.filter((u) => (u.role || '').toLowerCase() === 'parent');

    // 4a. Explicit parentId link on student or directory entry
    const parentId =
      readStringKey(student, PARENT_ID_KEYS) || readStringKey(dirMatch, PARENT_ID_KEYS);
    if (parentId) {
      const parentById = allUsers.find((u) => u.id === parentId);
      const fromParent = cleanFatherName(parentById?.name);
      if (fromParent) return fromParent;
    }

    // 4b. Parent account explicitly referencing studentId in studentIds / childIds / children
    if (targetStudentId) {
      const parentByChild = parents.find((p) =>
        readStringArrayKey(p, CHILD_LIST_KEYS).includes(targetStudentId)
      );
      const fromChildLink = cleanFatherName(parentByChild?.name);
      if (fromChildLink) return fromChildLink;
    }

    // 4c. Matching householdId / familyId
    const familyId =
      readStringKey(student, FAMILY_ID_KEYS) || readStringKey(dirMatch, FAMILY_ID_KEYS);
    if (familyId) {
      const parentByFamily = parents.find(
        (p) => readStringKey(p, FAMILY_ID_KEYS) === familyId
      );
      const fromFamily = cleanFatherName(parentByFamily?.name);
      if (fromFamily) return fromFamily;
    }

    // 4d. Unique matching normalized phone among parent accounts (avoid ambiguous matches)
    const studentPhoneTails = new Set<string>();
    for (const candidate of [student, dirMatch, fee]) {
      const p1 = normalizePhoneTail(readStringKey(candidate, ['whatsappPhone', 'whatsapp_phone']));
      const p2 = normalizePhoneTail(readStringKey(candidate, ['phone', 'parentPhone', 'parent_phone']));
      if (p1) studentPhoneTails.add(p1);
      if (p2) studentPhoneTails.add(p2);
    }
    if (studentPhoneTails.size > 0) {
      const matchedParents = parents.filter((p) => {
        const pp1 = normalizePhoneTail(p.whatsappPhone);
        const pp2 = normalizePhoneTail(p.phone);
        return (pp1 && studentPhoneTails.has(pp1)) || (pp2 && studentPhoneTails.has(pp2));
      });
      if (matchedParents.length === 1) {
        const fromPhone = cleanFatherName(matchedParents[0].name);
        if (fromPhone) return fromPhone;
      }
    }
  }

  return fallback;
}

/**
 * Resolves a student's Registration No / School ID cleanly across student, directory, and fee snapshot.
 */
export function resolveStudentRegNo({
  student,
  fee,
  allUsers = [],
  fallback = 'N/A',
}: StudentIdentityResolveOptions): string {
  const targetStudentId = (student?.id || fee?.studentId || '').trim();
  const dirMatch =
    targetStudentId && allUsers.length > 0
      ? allUsers.find((u) => u.id === targetStudentId) || null
      : null;

  for (const candidate of [student, dirMatch]) {
    const reg = cleanRegValue(readStringKey(candidate, REG_NO_KEYS));
    if (reg) return reg;
  }

  for (const candidate of [student, dirMatch]) {
    const sid = cleanRegValue(readStringKey(candidate, SCHOOL_ID_KEYS));
    if (sid) return sid;
  }

  if (fee) {
    const feeReg = cleanRegValue(readStringKey(fee, REG_NO_KEYS));
    if (feeReg) return feeReg;
    const feeSid = cleanRegValue(readStringKey(fee, SCHOOL_ID_KEYS));
    if (feeSid) return feeSid;
  }

  return fallback;
}

/**
 * Returns a clean challan/voucher reference. Prefers explicit `fee.voucherNo`;
 * avoids ugly truncated prefixes like `#FEERECOR` from auto-generated IDs
 * such as `feeRecords-1796340997816-445`.
 */
export function resolveChallanReference(
  fee?: Pick<FeeRecord, 'id' | 'voucherNo'> | null,
  fallbackRegNo?: string
): string {
  const explicit = (fee?.voucherNo || '').trim();
  if (explicit) return explicit;

  const rawId = (fee?.id || '').trim();
  if (rawId) {
    const withoutPrefix = rawId.replace(LEADING_FEE_ID_PREFIX_RE, '').trim();
    const compact = withoutPrefix.replace(/[^a-zA-Z0-9]+/g, '').toUpperCase();
    if (compact.length > 0) {
      const suffix = compact.length > 8 ? compact.slice(-8) : compact;
      return `CH-${suffix}`;
    }
  }

  const cleanReg = cleanRegValue(fallbackRegNo);
  if (cleanReg) return `CHL-${cleanReg}`;

  return 'CH-0001';
}

export type DuplicateStudentMatchReason =
  | 'b_form'
  | 'reg_no'
  | 'name_and_father'
  | 'name_class_and_phone'
  | 'fuzzy_name_and_father'
  | 'fuzzy_name_class_and_phone';

export interface DuplicateStudentMatch {
  student: User;
  reasons: DuplicateStudentMatchReason[];
  severity: 'hard' | 'strong';
  isFuzzyMatch?: boolean;
  isArchived?: boolean;
  suggestedAction?: 'restore_or_merge' | 'review_existing';
}

export interface DuplicateStudentCandidate {
  name?: string;
  fatherName?: string;
  classId?: string;
  phone?: string;
  whatsappPhone?: string;
  bFormNumber?: string;
  regNo?: string;
  tenantId?: string;
  excludeStudentId?: string;
  /** When true, includes archived/inactive/struck-off student records flagged for restore/merge. */
  includeArchived?: boolean;
}

function normalizeIdentityText(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ');
}

const PHONETIC_TOKEN_MAP: Record<string, string> = {
  mohammad: 'muhammad',
  mohammed: 'muhammad',
  muhammed: 'muhammad',
  mohd: 'muhammad',
  md: 'muhammad',
  aisha: 'ayesha',
  aysha: 'ayesha',
  ayishah: 'ayesha',
  usman: 'osman',
  othman: 'osman',
  zaynab: 'zainab',
  fatimah: 'fatima',
  hussein: 'hussain',
  husain: 'hussain',
  hasan: 'hassan',
  abdulah: 'abdullah',
  abdulrahman: 'abdulrehman',
  yusuf: 'yousaf',
  yousuf: 'yousaf',
  umar: 'umer',
  omar: 'umer',
  sadiq: 'siddique',
  kasim: 'qasim',
  zuber: 'zubair',
  faysal: 'faisal',
  tarik: 'tariq',
  ahmad: 'ahmed',
  khan: 'khan',
};

function toPhoneticCanonical(normalized: string): string {
  if (!normalized) return '';
  return normalized
    .split(' ')
    .map((tok) => {
      const mapped = PHONETIC_TOKEN_MAP[tok];
      if (mapped) return mapped;
      return tok
        .replace(/ph/g, 'f')
        .replace(/aa+/g, 'a')
        .replace(/ee+/g, 'i')
        .replace(/oo+/g, 'u')
        .replace(/(.)\1+/g, '$1');
    })
    .join(' ');
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j];
  }
  return prev[b.length];
}

/**
 * Returns true if two normalized names are likely spelling variants of the same person
 * (e.g., "Mohammad Ali" vs "Muhammad Ali", "Aisha" vs "Ayesha") while remaining sibling-safe
 * (e.g., "Zainab Eman" vs "Arfa Eman" returns false).
 */
function isFuzzyNameSimilar(normA: string, normB: string): boolean {
  if (!normA || !normB || normA.length < 4 || normB.length < 4) return false;
  if (normA === normB) return true;

  const canonA = toPhoneticCanonical(normA);
  const canonB = toPhoneticCanonical(normB);
  if (canonA === canonB) return true;

  const tokensA = normA.split(' ');
  const tokensB = normB.split(' ');
  if (tokensA.length !== tokensB.length) return false;

  // Compare first token carefully so siblings sharing a surname ("Zainab Eman" vs "Arfa Eman") never match.
  const firstA = tokensA[0];
  const firstB = tokensB[0];
  const firstCanonA = toPhoneticCanonical(firstA);
  const firstCanonB = toPhoneticCanonical(firstB);
  if (firstCanonA !== firstCanonB) {
    const firstMinLen = Math.min(firstA.length, firstB.length);
    const firstDist = levenshteinDistance(firstA, firstB);
    const firstMaxDist = firstMinLen >= 6 ? 2 : firstMinLen >= 5 ? 1 : 0;
    if (firstDist > firstMaxDist) return false;
  }

  const maxTotalDist = Math.min(normA.length, normB.length) >= 8 ? 2 : 1;
  return (
    levenshteinDistance(normA, normB) <= maxTotalDist ||
    levenshteinDistance(canonA, canonB) <= maxTotalDist
  );
}

/**
 * Returns true if two person/parent names match exactly or phonetically
 * (e.g., "Mohammad Tariq" vs "Muhammad Tariq", "Aisha" vs "Ayesha"),
 * while rejecting empty or placeholder labels.
 */
export function arePersonNamesPhoneticallyMatching(a?: unknown, b?: unknown): boolean {
  const normA = normalizeIdentityText(cleanFatherName(a));
  const normB = normalizeIdentityText(cleanFatherName(b));
  if (!normA || !normB || normA.length < 2 || normB.length < 2) return false;
  if (normA === normB) return true;
  return isFuzzyNameSimilar(normA, normB);
}

function normalizeCnic13(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  const digits = raw.replace(/\D+/g, '');
  return digits.length === 13 ? digits : '';
}

function isStudentArchivedOrInactive(u: User): boolean {
  if (u.isArchived) return true;
  const status = (u.status || '').toLowerCase();
  if (status === 'inactive' || status === 'archived' || status === 'deleted') return true;
  const lifecycle = (u.studentLifecycleStatus || '').toLowerCase();
  return (
    lifecycle === 'left' ||
    lifecycle === 'struck off' ||
    lifecycle === 'graduated' ||
    lifecycle === 'archived'
  );
}

function isDuplicateScanEligibleStudent(
  u: User,
  tenantId?: string,
  excludeStudentId?: string,
  includeArchived?: boolean
): boolean {
  if (!u || (u.role || '').toLowerCase() !== 'student') return false;
  if (excludeStudentId && u.id === excludeStudentId) return false;
  if (!includeArchived && isStudentArchivedOrInactive(u)) return false;
  if (tenantId) {
    const uTenant = (u.tenantId || '').trim();
    if (uTenant && uTenant !== tenantId) return false;
  }
  return true;
}

/**
 * Sibling-safe duplicate student detector for admission & user creation flows.
 * - `hard` (never overridable): exact 13-digit student B-Form OR exact Reg No.
 * - `strong` (blocked by default, explicit confirmation required):
 *     exact normalized Student Name + Father Name, OR Student Name + Class + PK phone.
 * Intentionally does NOT flag siblings who share only Father Name / Father CNIC / Phone.
 */
export function findDuplicateStudentMatches(
  candidate: DuplicateStudentCandidate,
  existingUsers: User[]
): DuplicateStudentMatch[] {
  const normName = normalizeIdentityText(candidate.name);
  const normFather = normalizeIdentityText(candidate.fatherName);
  const candFatherClean = cleanFatherName(candidate.fatherName);
  const candBForm = normalizeCnic13(candidate.bFormNumber);
  const candRegNo = cleanRegValue(candidate.regNo).toUpperCase();
  const candClassId = (candidate.classId || '').trim();
  const candPhoneTails = new Set<string>();
  const p1 = normalizePhoneTail(candidate.phone);
  const p2 = normalizePhoneTail(candidate.whatsappPhone);
  if (p1) candPhoneTails.add(p1);
  if (p2) candPhoneTails.add(p2);

  const matches: DuplicateStudentMatch[] = [];

  for (const existing of existingUsers) {
    if (
      !isDuplicateScanEligibleStudent(
        existing,
        candidate.tenantId,
        candidate.excludeStudentId,
        candidate.includeArchived
      )
    ) {
      continue;
    }

    const reasons: DuplicateStudentMatchReason[] = [];

    if (candBForm) {
      const existingBForm = normalizeCnic13(
        existing.bFormNumber || readStringKey(existing, ['b_form_number', 'bForm'])
      );
      if (existingBForm && existingBForm === candBForm) {
        reasons.push('b_form');
      }
    }

    if (candRegNo) {
      const existingReg = cleanRegValue(
        existing.regNo || readStringKey(existing, REG_NO_KEYS)
      ).toUpperCase();
      if (existingReg && existingReg === candRegNo) {
        reasons.push('reg_no');
      }
    }

    const existingName = normalizeIdentityText(existing.name);
    const existingFather = normalizeIdentityText(
      cleanFatherName(readStringKey(existing, FATHER_NAME_KEYS))
    );
    const sameClassAndPhone = Boolean(
      candClassId &&
        (existing.classId || '').trim() === candClassId &&
        candPhoneTails.size > 0 &&
        (() => {
          const ep1 = normalizePhoneTail(existing.phone);
          const ep2 = normalizePhoneTail(existing.whatsappPhone);
          return (ep1 && candPhoneTails.has(ep1)) || (ep2 && candPhoneTails.has(ep2));
        })()
    );

    if (normName.length >= 2 && existingName === normName) {
      if (candFatherClean && normFather.length >= 2 && existingFather && existingFather === normFather) {
        reasons.push('name_and_father');
      } else if (
        candFatherClean &&
        normFather.length >= 4 &&
        existingFather &&
        isFuzzyNameSimilar(normFather, existingFather)
      ) {
        reasons.push('fuzzy_name_and_father');
      }

      if (sameClassAndPhone) {
        reasons.push('name_class_and_phone');
      }
    } else if (normName.length >= 4 && existingName && isFuzzyNameSimilar(normName, existingName)) {
      if (
        candFatherClean &&
        normFather.length >= 2 &&
        existingFather &&
        (existingFather === normFather || isFuzzyNameSimilar(normFather, existingFather))
      ) {
        reasons.push('fuzzy_name_and_father');
      }
      if (sameClassAndPhone) {
        reasons.push('fuzzy_name_class_and_phone');
      }
    }

    if (reasons.length > 0) {
      const severity: 'hard' | 'strong' =
        reasons.includes('b_form') || reasons.includes('reg_no') ? 'hard' : 'strong';
      const isFuzzyMatch =
        !reasons.includes('b_form') &&
        !reasons.includes('reg_no') &&
        !reasons.includes('name_and_father') &&
        !reasons.includes('name_class_and_phone') &&
        (reasons.includes('fuzzy_name_and_father') ||
          reasons.includes('fuzzy_name_class_and_phone'));
      const archived = isStudentArchivedOrInactive(existing);
      matches.push({
        student: existing,
        reasons,
        severity,
        ...(isFuzzyMatch ? { isFuzzyMatch: true } : {}),
        ...(archived
          ? { isArchived: true, suggestedAction: 'restore_or_merge' as const }
          : { isArchived: false, suggestedAction: 'review_existing' as const }),
      });
    }
  }

  return matches.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'hard' ? -1 : 1));
}

export function formatDuplicateReasonLabel(reason: DuplicateStudentMatchReason): string {
  switch (reason) {
    case 'b_form':
      return 'Same B-Form / CNIC';
    case 'reg_no':
      return 'Same Registration No';
    case 'name_and_father':
      return 'Same Student & Father Name';
    case 'name_class_and_phone':
      return 'Same Student, Class & Phone';
    case 'fuzzy_name_and_father':
      return 'Similar Student & Father Name (possible spelling variant)';
    case 'fuzzy_name_class_and_phone':
      return 'Similar Student Name, Class & Phone (possible spelling variant)';
  }
}

export function formatDuplicateAdmissionError(match: DuplicateStudentMatch): string {
  const reg = match.student.regNo || match.student.schoolId || match.student.id;
  const father = resolveStudentFatherName({ student: match.student, fallback: '' });
  const reasonText = match.reasons.map(formatDuplicateReasonLabel).join(', ');
  const fatherPart = father ? ` (S/O or D/O ${father})` : '';
  const fuzzyNote = match.isFuzzyMatch
    ? ' Possible duplicate spelling variant — please verify before confirming.'
    : '';
  const archivedNote = match.isArchived
    ? ' Archived record found — please restore or merge it instead of creating a duplicate identity.'
    : '';
  return `Duplicate admission blocked: "${match.student.name}"${fatherPart} [${reg}] already exists (${reasonText}).${fuzzyNote}${archivedNote}`;
}
