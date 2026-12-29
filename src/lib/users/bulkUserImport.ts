import { Class, StudentLifecycleStatus, User, UserRole } from '@/types';
import { formatPkPhone, isValidPkPhone } from '@/lib/phoneUtils';
import {
  ROLE_ID_PREFIXES,
  allocateNextRegNoFromIndex,
  allocateNextSchoolIdFromIndex,
  buildUserIdentifierIndex,
  createUserWithRelations,
} from '@/lib/DataManager';
import { reactiveStore } from '@/lib/reactiveStore';
import { checkTenantQuota, getActiveTenantId, normalizeTenantId } from '@/lib/saas/tenantManager';
import { allocateAtomicCampusIdentifier } from '@/lib/supabase/supabaseSync';
import {
  hashCredentialSecretsBatch,
  validatePasswordStrength,
} from '@/lib/security/credentialCrypto';
import { getActiveAuthenticatedUser, hasUserPermission } from '@/lib/security/rbacEngine';
import { generateDefaultParentFourDigitPin, recordActivityLog, updateUser } from '@/lib/api';
import { findFamilyMatches } from '@/lib/users/userLifecycleEngine';
import {
  arePersonNamesPhoneticallyMatching,
  findDuplicateStudentMatches,
  formatDuplicateReasonLabel,
  formatPakistaniBForm,
  isValidPakistaniBForm,
} from '@/lib/studentIdentity';

export type BulkImportTemplateMode = 'student' | 'staff';
export type BulkRowStatus = 'valid' | 'warning' | 'error';

export type BulkCanonicalField =
  | 'name'
  | 'role'
  | 'className'
  | 'section'
  | 'phone'
  | 'whatsappPhone'
  | 'fatherName'
  | 'fatherCnic'
  | 'bFormNumber'
  | 'cnic'
  | 'email'
  | 'regNo'
  | 'monthlyFee'
  | 'monthlySalary'
  | 'designation'
  | 'discountType'
  | 'address'
  | 'qualification'
  | 'password'
  | 'pin';

export interface ParsedBulkUserRow {
  rowNumber: number;
  raw: Record<string, string>;
  name: string;
  role: string;
  className: string;
  section: string;
  phone: string;
  whatsappPhone: string;
  fatherName: string;
  fatherCnic: string;
  bFormNumber?: string;
  cnic: string;
  email: string;
  regNo: string;
  monthlyFee?: number;
  monthlySalary?: number;
  monthlyFeeRaw: string;
  monthlySalaryRaw: string;
  designation: string;
  discountType: string;
  address: string;
  qualification: string;
  password: string;
  pin: string;
}

export interface ParsedUsersCsvResult {
  delimiter: ',' | '\t';
  headers: string[];
  mappedHeaders: Record<string, BulkCanonicalField | null>;
  rows: ParsedBulkUserRow[];
}

export interface ValidatedBulkUserRow {
  rowNumber: number;
  status: BulkRowStatus;
  canImport: boolean;
  errors: string[];
  warnings: string[];
  messages: string[];
  raw: ParsedBulkUserRow;
  normalized: {
    name: string;
    role: UserRole;
    classId: string;
    classLabel: string;
    phone: string;
    whatsappPhone: string;
    fatherName: string;
    fatherCnic: string;
    bFormNumber?: string;
    cnic: string;
    email: string;
    regNo: string;
    monthlyFee?: number;
    monthlySalary?: number;
    designation: string;
    discountType: string;
    address: string;
    qualification: string;
    password?: string;
    pin?: string;
    studentLifecycleStatus?: StudentLifecycleStatus;
  };
}

export interface ValidateBulkUserRowsParams {
  rows: ParsedBulkUserRow[];
  existingUsers: User[];
  classes: Class[];
  defaultRole?: Exclude<UserRole, 'superadmin' | 'admin'>;
  actorRole?: string;
}

export interface ValidateBulkUserRowsResult {
  rows: ValidatedBulkUserRow[];
  summary: {
    total: number;
    valid: number;
    warning: number;
    error: number;
    importable: number;
  };
}

export interface ExecuteBulkUserImportParams {
  validRows: ValidatedBulkUserRow[];
  existingUsers: User[];
  classes: Class[];
  actorName: string;
  actorRole: string;
  tenantId?: string;
}

export interface IssuedBulkCredential {
  id: string;
  name: string;
  role: string;
  schoolId: string;
  regNo?: string;
  phone?: string;
  issuedPassword?: string;
  issuedPin?: string;
}

export interface ExecuteBulkUserImportResult {
  created: User[];
  failed: Array<{ rowNumber: number; name: string; error: string }>;
  issuedCredentials?: IssuedBulkCredential[];
}

const ALLOWED_IMPORT_ROLES: ReadonlySet<UserRole> = new Set([
  'student',
  'teacher',
  'principal',
  'vice_principal',
  'accountant',
  'parent',
]);

const PRIVILEGED_STAFF_IMPORT_ROLES: ReadonlySet<UserRole> = new Set([
  'principal',
  'vice_principal',
  'accountant',
]);

const BULK_IMPORT_ALLOWED_ACTORS: ReadonlySet<UserRole> = new Set([
  'superadmin',
  'admin',
  'principal',
]);

const HEADER_ALIASES: Record<string, BulkCanonicalField> = {
  name: 'name',
  fullname: 'name',
  studentname: 'name',
  staffname: 'name',
  teachername: 'name',
  username: 'name',

  role: 'role',
  userrole: 'role',
  accounttype: 'role',
  usertype: 'role',

  class: 'className',
  classname: 'className',
  grade: 'className',
  classsection: 'className',
  standard: 'className',

  section: 'section',
  sec: 'section',

  phone: 'phone',
  phonenumber: 'phone',
  mobile: 'phone',
  mobilenumber: 'phone',
  contact: 'phone',
  contactno: 'phone',
  cell: 'phone',
  emergencyphone: 'phone',

  whatsapp: 'whatsappPhone',
  whatsappphone: 'whatsappPhone',
  whatsappno: 'whatsappPhone',
  whatsappnumber: 'whatsappPhone',
  waphone: 'whatsappPhone',
  wa: 'whatsappPhone',

  fathername: 'fatherName',
  guardian: 'fatherName',
  guardianname: 'fatherName',
  parentname: 'fatherName',
  so: 'fatherName',

  fathercnic: 'fatherCnic',
  guardiancnic: 'fatherCnic',

  bform: 'bFormNumber',
  bformno: 'bFormNumber',
  bformnumber: 'bFormNumber',
  studentbform: 'bFormNumber',

  cnic: 'cnic',
  nationalid: 'cnic',

  email: 'email',
  emailaddress: 'email',

  regno: 'regNo',
  registrationno: 'regNo',
  registrationnumber: 'regNo',
  admissionno: 'regNo',
  rollno: 'regNo',

  monthlyfee: 'monthlyFee',
  tuitionfee: 'monthlyFee',
  fee: 'monthlyFee',

  monthlysalary: 'monthlySalary',
  salary: 'monthlySalary',
  basicsalary: 'monthlySalary',
  pay: 'monthlySalary',

  designation: 'designation',
  jobtitle: 'designation',
  post: 'designation',
  title: 'designation',

  discounttype: 'discountType',
  discount: 'discountType',
  concession: 'discountType',
  concessiontype: 'discountType',

  address: 'address',
  homeaddress: 'address',
  streetaddress: 'address',
  location: 'address',

  qualification: 'qualification',
  degree: 'qualification',
  education: 'qualification',

  password: 'password',
  initialpassword: 'password',

  pin: 'pin',
  pin4digit: 'pin',
  portalpin: 'pin',
  parentpin: 'pin',
  quickpin: 'pin',
};

function normalizeHeaderKey(rawHeader: string): string {
  return rawHeader
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function detectDelimiter(text: string): ',' | '\t' {
  const firstLineEnd = text.search(/\r?\n|\r/);
  const headerLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);

  let inQuotes = false;
  let tabs = 0;
  let commas = 0;
  for (let i = 0; i < headerLine.length; i += 1) {
    const ch = headerLine[i];
    if (ch === '"') {
      if (inQuotes && headerLine[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === '\t') tabs += 1;
      else if (ch === ',') commas += 1;
    }
  }

  return tabs > 0 && tabs >= commas ? '\t' : ',';
}

function parseDelimitedMatrix(rawText: string, delimiter: ',' | '\t'): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i];

    if (inQuotes) {
      if (ch === '"') {
        if (rawText[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && rawText[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentField.trim());
      currentField = '';
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
    } else {
      currentField += ch;
    }
  }

  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell.length > 0)) {
    rows.push(currentRow);
  }

  return rows;
}

function parseOptionalNumber(raw: string): number | undefined {
  const cleaned = raw.replace(/[,RsPKR\s]/gi, '').trim();
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : Number.NaN;
}

/**
 * Parses CSV (RFC-4180) or Excel tab-separated (TSV) text with BOM/CRLF handling
 * and flexible case-insensitive column header aliasing.
 */
export function parseUsersCsvText(rawText: string): ParsedUsersCsvResult {
  const cleanedText = (rawText || '').replace(/^\uFEFF/, '').trim();
  if (!cleanedText) {
    return { delimiter: ',', headers: [], mappedHeaders: {}, rows: [] };
  }

  const delimiter = detectDelimiter(cleanedText);
  const matrix = parseDelimitedMatrix(cleanedText, delimiter);
  if (matrix.length === 0) {
    return { delimiter, headers: [], mappedHeaders: {}, rows: [] };
  }

  const headers = matrix[0].map((h) => h.replace(/^\uFEFF/, '').trim());
  const mappedHeaders: Record<string, BulkCanonicalField | null> = {};
  const colFields: Array<BulkCanonicalField | null> = headers.map((header) => {
    const canonical = HEADER_ALIASES[normalizeHeaderKey(header)] ?? null;
    mappedHeaders[header] = canonical;
    return canonical;
  });

  const rows: ParsedBulkUserRow[] = [];
  for (let r = 1; r < matrix.length; r += 1) {
    const cells = matrix[r];
    if (!cells.some((c) => c.trim().length > 0)) continue;

    const raw: Record<string, string> = {};
    const record: Record<BulkCanonicalField, string> = {
      name: '',
      role: '',
      className: '',
      section: '',
      phone: '',
      whatsappPhone: '',
      fatherName: '',
      fatherCnic: '',
      bFormNumber: '',
      cnic: '',
      email: '',
      regNo: '',
      monthlyFee: '',
      monthlySalary: '',
      designation: '',
      discountType: '',
      address: '',
      qualification: '',
      password: '',
      pin: '',
    };

    for (let c = 0; c < headers.length; c += 1) {
      const value = (cells[c] ?? '').trim();
      const header = headers[c] || `Column_${c + 1}`;
      raw[header] = value;
      const field = colFields[c];
      if (field && !record[field] && value) {
        record[field] = value;
      }
    }

    const combinedClass =
      record.className && record.section && !record.className.toLowerCase().includes(record.section.toLowerCase())
        ? `${record.className} (${record.section})`
        : record.className;

    rows.push({
      rowNumber: r + 1,
      raw,
      name: record.name,
      role: record.role,
      className: combinedClass,
      section: record.section,
      phone: record.phone,
      whatsappPhone: record.whatsappPhone,
      fatherName: record.fatherName,
      fatherCnic: record.fatherCnic || (record.role.toLowerCase() === 'student' ? record.cnic : ''),
      bFormNumber:
        record.bFormNumber || (record.role.toLowerCase() === 'student' ? record.cnic : ''),
      cnic: record.cnic,
      email: record.email,
      regNo: record.regNo,
      monthlyFee: parseOptionalNumber(record.monthlyFee),
      monthlySalary: parseOptionalNumber(record.monthlySalary),
      monthlyFeeRaw: record.monthlyFee,
      monthlySalaryRaw: record.monthlySalary,
      designation: record.designation,
      discountType: record.discountType,
      address: record.address,
      qualification: record.qualification,
      password: record.password,
      pin: record.pin,
    });
  }

  return { delimiter, headers, mappedHeaders, rows };
}

function normalizeClassToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\b(class|grade|std|standard|section|sec)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Resolves a free-form class/section label (e.g. `"Class 5"`, `"5 (A)"`, `"5-A"`)
 * against the campus `Class[]` roster.
 */
export function resolveClassIdFromLabel(
  classInput: string,
  classes: Class[]
): { classId: string; classLabel: string; matched: boolean } {
  const cleaned = classInput.trim();
  if (!cleaned || classes.length === 0) {
    return { classId: '', classLabel: cleaned ? 'Unmatched' : '', matched: false };
  }

  const lower = cleaned.toLowerCase();
  const byId = classes.find((c) => c.id.toLowerCase() === lower);
  if (byId) {
    return {
      classId: byId.id,
      classLabel: byId.section ? `${byId.name} (${byId.section})` : byId.name,
      matched: true,
    };
  }

  const normInput = normalizeClassToken(cleaned);

  // 1. Exact full match with name + section (e.g. "Class 5 (A)" or "5A")
  for (const cls of classes) {
    const fullWithSec = normalizeClassToken(`${cls.name} ${cls.section || ''}`);
    if (fullWithSec && fullWithSec === normInput) {
      return {
        classId: cls.id,
        classLabel: cls.section ? `${cls.name} (${cls.section})` : cls.name,
        matched: true,
      };
    }
  }

  // 2. Match class name alone (e.g. "Class 5" -> first section of Class 5)
  for (const cls of classes) {
    const nameOnly = normalizeClassToken(cls.name);
    if (nameOnly && nameOnly === normInput) {
      return {
        classId: cls.id,
        classLabel: cls.section ? `${cls.name} (${cls.section})` : cls.name,
        matched: true,
      };
    }
  }

  // 3. Partial fallback for exact raw containment
  const partial = classes.find((cls) => {
    const label = `${cls.name} ${cls.section || ''}`.trim().toLowerCase();
    return label === lower || label.includes(lower) || lower.includes(cls.name.trim().toLowerCase());
  });
  if (partial) {
    return {
      classId: partial.id,
      classLabel: partial.section ? `${partial.name} (${partial.section})` : partial.name,
      matched: true,
    };
  }

  return { classId: '', classLabel: cleaned, matched: false };
}

/**
 * Validates parsed CSV/TSV rows against existing directory users and campus classes.
 * Marks each row `'valid' | 'warning' | 'error'` with specific human-readable messages.
 */
export function validateBulkUserRows({
  rows,
  existingUsers,
  classes,
  defaultRole,
  actorRole,
}: ValidateBulkUserRowsParams): ValidateBulkUserRowsResult {
  const activeUser = getActiveAuthenticatedUser();
  const callerRoleLower = (activeUser?.role || actorRole || '').trim().toLowerCase();

  const existingRegIds = new Set<string>();
  const existingEmails = new Set<string>();

  for (const user of existingUsers) {
    if (user.regNo?.trim()) existingRegIds.add(user.regNo.trim().toUpperCase());
    if (user.schoolId?.trim()) existingRegIds.add(user.schoolId.trim().toUpperCase());
    if (user.email?.trim()) existingEmails.add(user.email.trim().toLowerCase());
  }

  const seenRegNos = new Map<string, number>();
  const seenEmails = new Map<string, number>();
  const seenComposites = new Map<string, number>();

  const validatedRows: ValidatedBulkUserRow[] = rows.map((row) => {
    const errors: string[] = [];
    const warnings: string[] = [];

    const name = row.name.trim();
    if (!name) {
      errors.push('Full name is required.');
    }

    const rawRoleLower = row.role.trim().toLowerCase();
    let resolvedRole: UserRole = defaultRole ?? 'student';

    if (!rawRoleLower) {
      if (defaultRole) {
        warnings.push(`Role was empty; defaulted to "${defaultRole}".`);
      } else {
        errors.push('Role is required (student, teacher, principal, vice_principal, accountant, or parent).');
      }
    } else if (rawRoleLower === 'superadmin' || rawRoleLower === 'admin') {
      errors.push(`Role "${rawRoleLower}" is restricted and cannot be bulk-imported.`);
    } else if (!ALLOWED_IMPORT_ROLES.has(rawRoleLower as UserRole)) {
      errors.push(
        `Invalid role "${row.role}". Allowed: student, teacher, principal, vice_principal, accountant, parent.`
      );
    } else {
      resolvedRole = rawRoleLower as UserRole;
    }

    if (
      errors.length === 0 &&
      PRIVILEGED_STAFF_IMPORT_ROLES.has(resolvedRole) &&
      callerRoleLower &&
      callerRoleLower !== 'admin' &&
      callerRoleLower !== 'superadmin'
    ) {
      errors.push(
        `Role "${resolvedRole}" can only be bulk-imported by an Admin or SuperAdmin.`
      );
    }

    // Class mapping
    const classMatch = resolveClassIdFromLabel(row.className, classes);
    if (row.className && !classMatch.matched) {
      warnings.push(`Class "${row.className}" did not match an existing class; left unassigned.`);
    } else if (resolvedRole === 'student' && !row.className) {
      warnings.push('No class specified for student.');
    }

    // Phone & WhatsApp normalization (+923...)
    const normalizedPhone = formatPkPhone(row.phone);
    const hasAlphaInPhone = /[a-z]/i.test(row.phone || '');
    if (row.phone && hasAlphaInPhone) {
      errors.push(`Phone "${row.phone}" contains invalid characters and cannot be imported.`);
    } else if (row.phone && !isValidPkPhone(normalizedPhone)) {
      warnings.push(`Phone "${row.phone}" is not a standard +923xxxxxxxxx mobile number.`);
    }

    const rawWa = row.whatsappPhone || row.phone;
    const normalizedWhatsapp = formatPkPhone(rawWa) || normalizedPhone;
    const hasAlphaInWa = /[a-z]/i.test(row.whatsappPhone || '');
    if (row.whatsappPhone && hasAlphaInWa) {
      errors.push(`WhatsApp "${row.whatsappPhone}" contains invalid characters and cannot be imported.`);
    } else if (row.whatsappPhone && !isValidPkPhone(normalizedWhatsapp)) {
      warnings.push(
        `WhatsApp "${row.whatsappPhone}" is not a standard +923xxxxxxxxx mobile number.`
      );
    }

    // Numeric checks
    let monthlyFee = row.monthlyFee;
    if (row.monthlyFeeRaw && (monthlyFee === undefined || Number.isNaN(monthlyFee) || monthlyFee < 0)) {
      errors.push(`Monthly fee "${row.monthlyFeeRaw}" is invalid (must be a non-negative number).`);
      monthlyFee = undefined;
    }

    let monthlySalary = row.monthlySalary;
    if (
      row.monthlySalaryRaw &&
      (monthlySalary === undefined || Number.isNaN(monthlySalary) || monthlySalary < 0)
    ) {
      errors.push(`Monthly salary "${row.monthlySalaryRaw}" is invalid (must be a non-negative number).`);
      monthlySalary = undefined;
    }

    // Duplicate RegNo check (existing directory + within CSV)
    const regNo = row.regNo.trim();
    if (regNo) {
      const regKey = regNo.toUpperCase();
      if (existingRegIds.has(regKey)) {
        errors.push(`Duplicate Reg No "${regNo}" already exists in the directory.`);
      } else if (seenRegNos.has(regKey)) {
        errors.push(`Duplicate Reg No "${regNo}" found in CSV (row ${seenRegNos.get(regKey)}).`);
      } else {
        seenRegNos.set(regKey, row.rowNumber);
      }
    }

    // Duplicate Email check (existing directory + within CSV)
    const email = row.email.trim().toLowerCase();
    if (email) {
      if (existingEmails.has(email)) {
        errors.push(`Duplicate email "${row.email.trim()}" already exists in the directory.`);
      } else if (seenEmails.has(email)) {
        errors.push(
          `Duplicate email "${row.email.trim()}" found in CSV (row ${seenEmails.get(email)}).`
        );
      } else {
        seenEmails.set(email, row.rowNumber);
      }
    }

    // Duplicate person row check within CSV
    if (name) {
      const identityToken =
        row.fatherName.trim().toLowerCase() ||
        normalizedPhone ||
        email ||
        regNo.toLowerCase();
      const compositeKey = `${name.toLowerCase()}|${resolvedRole}|${identityToken}`;
      if (identityToken && seenComposites.has(compositeKey)) {
        errors.push(
          `Duplicate row in CSV matching row ${seenComposites.get(compositeKey)} (${name}).`
        );
      } else if (identityToken) {
        seenComposites.set(compositeKey, row.rowNumber);
      }
    }

    // Optional password strength validation
    const cleanPassword = (row.password || '').trim();
    if (cleanPassword) {
      const passwordCheck = validatePasswordStrength(cleanPassword, 'password');
      if (!passwordCheck.valid) {
        errors.push(passwordCheck.reason || 'Password does not meet security requirements.');
      }
    }

    // Optional 4-digit PIN validation
    const cleanPin = (row.pin || '').trim();
    if (cleanPin) {
      const pinCheck = validatePasswordStrength(cleanPin, 'pin');
      if (!pinCheck.valid) {
        errors.push(pinCheck.reason || `PIN "${cleanPin}" must be 4 to 6 strong numeric digits.`);
      }
    }

    const resolvedFatherCnic =
      row.fatherCnic.trim() || (resolvedRole === 'student' ? row.cnic.trim() : '');
    const rawResolvedBForm =
      (row.bFormNumber || '').trim() ||
      (resolvedRole === 'student' && !row.fatherCnic.trim() ? row.cnic.trim() : '');
    const resolvedBForm = isValidPakistaniBForm(rawResolvedBForm)
      ? formatPakistaniBForm(rawResolvedBForm)
      : rawResolvedBForm;

    if (resolvedRole === 'student' && !isValidPakistaniBForm(resolvedBForm)) {
      errors.push(
        'NADRA B-Form Number (13 digits, e.g. 38301-1234567-1) is required for student admission.'
      );
    }

    // Duplicate student detection (B-Form hard block + fuzzy name/father/class/phone warnings)
    if (resolvedRole === 'student' && name) {
      const dupMatches = findDuplicateStudentMatches(
        {
          name,
          fatherName: row.fatherName.trim(),
          classId: classMatch.classId,
          phone: normalizedPhone,
          whatsappPhone: normalizedWhatsapp,
          bFormNumber: resolvedBForm,
          regNo,
        },
        existingUsers
      );
      for (const match of dupMatches) {
        const nonRedundantReasons = match.reasons.filter(
          (reason) =>
            !(
              reason === 'reg_no' &&
              errors.some((e) => e.toLowerCase().includes('duplicate reg no'))
            )
        );
        if (nonRedundantReasons.length === 0) continue;
        const reasonText = nonRedundantReasons.map(formatDuplicateReasonLabel).join(', ');
        if (match.severity === 'hard' && nonRedundantReasons.includes('b_form')) {
          errors.push(
            `Duplicate student "${match.student.name}" (${reasonText}) already exists in the directory.`
          );
        } else {
          warnings.push(
            `Possible duplicate student "${match.student.name}" (${reasonText}) already exists — please verify before importing.`
          );
        }
      }
    }

    const status: BulkRowStatus =
      errors.length > 0 ? 'error' : warnings.length > 0 ? 'warning' : 'valid';

    return {
      rowNumber: row.rowNumber,
      status,
      canImport: status !== 'error',
      errors,
      warnings,
      messages: [...errors, ...warnings],
      raw: row,
      normalized: {
        name,
        role: resolvedRole,
        classId: classMatch.classId,
        classLabel: classMatch.matched ? classMatch.classLabel : classMatch.classLabel || 'Unassigned',
        phone: normalizedPhone,
        whatsappPhone: normalizedWhatsapp,
        fatherName: row.fatherName.trim(),
        fatherCnic: resolvedFatherCnic,
        bFormNumber: resolvedBForm || undefined,
        cnic: row.cnic.trim(),
        email: row.email.trim(),
        regNo,
        monthlyFee,
        monthlySalary,
        designation: row.designation.trim(),
        discountType: row.discountType.trim() || 'None',
        address: row.address.trim(),
        qualification: row.qualification.trim(),
        password: cleanPassword || undefined,
        pin: cleanPin || undefined,
        studentLifecycleStatus: resolvedRole === 'student' ? 'Active' : undefined,
      },
    };
  });

  const valid = validatedRows.filter((r) => r.status === 'valid').length;
  const warning = validatedRows.filter((r) => r.status === 'warning').length;
  const error = validatedRows.filter((r) => r.status === 'error').length;

  return {
    rows: validatedRows,
    summary: {
      total: validatedRows.length,
      valid,
      warning,
      error,
      importable: valid + warning,
    },
  };
}

/**
 * Generates ready-to-download CSV templates with realistic Pakistani BLS School sample rows
 * formatted with canonical `+923...` phone numbers.
 */
export function buildCsvTemplate(mode: BulkImportTemplateMode): string {
  if (mode === 'staff') {
    const headers = [
      'name',
      'role',
      'designation',
      'class',
      'phone',
      'whatsapp',
      'email',
      'cnic',
      'monthly_salary',
      'qualification',
      'address',
    ];
    const sampleRows = [
      [
        'Ustad Tariq Mahmood',
        'teacher',
        'Senior Mathematics Teacher',
        'Class 5 (A)',
        '+923001122334',
        '+923001122334',
        'tariq.mahmood@blsschool.edu.pk',
        '38302-1234567-1',
        '38000',
        'M.Sc Mathematics',
        'Mohalla Eidgah, Esakhel, Mianwali',
      ],
      [
        'Sadia Parveen',
        'teacher',
        'English & Islamiat Lecturer',
        'Class 4 (A)',
        '+923334455667',
        '+923334455667',
        'sadia.parveen@blsschool.edu.pk',
        '38302-7654321-2',
        '35000',
        'M.A English',
        'Main Bazar Road, Esakhel, Mianwali',
      ],
      [
        'Haji Muhammad Aslam',
        'accountant',
        'Campus Accounts Officer',
        '',
        '+923459876543',
        '+923459876543',
        'aslam.accounts@blsschool.edu.pk',
        '38302-5544332-3',
        '42000',
        'B.Com',
        'Civil Lines, Esakhel, Mianwali',
      ],
    ];
    return [headers.join(','), ...sampleRows.map((r) => r.map(escapeCsvCell).join(','))].join('\r\n');
  }

  const headers = [
    'name',
    'role',
    'class',
    'reg_no',
    'father_name',
    'father_cnic',
    'phone',
    'whatsapp',
    'email',
    'discount_type',
    'monthly_fee',
    'address',
  ];
  const sampleRows = [
    [
      'Muhammad Bilal',
      'student',
      'Class 5 (A)',
      '',
      'Haji Abdul Rehman',
      '38302-1122334-5',
      '+923001234567',
      '+923001234567',
      '',
      'None',
      '3000',
      'Mohalla Qureshiyan, Esakhel, Mianwali',
    ],
    [
      'Ayesha Siddiqa',
      'student',
      'Class 4 (A)',
      '',
      'Ghulam Abbas Khan',
      '38302-9988776-1',
      '+923127654321',
      '+923127654321',
      '',
      'Sibling 20%',
      '2500',
      'Chashma Road, Esakhel, Mianwali',
    ],
  ];
  return [headers.join(','), ...sampleRows.map((r) => r.map(escapeCsvCell).join(','))].join('\r\n');
}

function escapeCsvCell(value: string): string {
  const safe = value ?? '';
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Executes bulk user creation via `createUserWithRelations` with an upfront O(N)
 * `UserIdentifierIndex`, upfront quota enforcement, strict actor RBAC checks, and
 * chunked parallel PBKDF2 password hashing.
 */
export async function executeBulkUserImport({
  validRows,
  existingUsers,
  classes,
  actorName,
  actorRole,
  tenantId,
}: ExecuteBulkUserImportParams): Promise<ExecuteBulkUserImportResult> {
  const activeUser = getActiveAuthenticatedUser();
  let effectiveActorRole: UserRole;
  let effectiveActorName = actorName;

  if (activeUser) {
    if (activeUser.isArchived || activeUser.status === 'inactive') {
      throw new Error('Permission denied: active user account is inactive or archived.');
    }
    if (
      !BULK_IMPORT_ALLOWED_ACTORS.has(activeUser.role) ||
      !hasUserPermission(activeUser, 'users.create')
    ) {
      throw new Error(
        `Permission denied: role "${activeUser.role}" is not authorized to bulk-import users.`
      );
    }
    effectiveActorRole = activeUser.role;
    effectiveActorName = activeUser.name || actorName;
  } else {
    const normalizedActorRole = (actorRole || '').trim().toLowerCase() as UserRole;
    if (!BULK_IMPORT_ALLOWED_ACTORS.has(normalizedActorRole)) {
      throw new Error(
        `Permission denied: invalid or unauthorized actorRole "${actorRole}" for bulk user import.`
      );
    }
    effectiveActorRole = normalizedActorRole;
  }

  const targetTenantId = normalizeTenantId(tenantId || getActiveTenantId());
  if (
    activeUser &&
    activeUser.role !== 'superadmin' &&
    normalizeTenantId(activeUser.tenantId || getActiveTenantId()) !== targetTenantId
  ) {
    throw new Error(
      `Permission denied: cannot bulk-import users into a different campus (${targetTenantId}).`
    );
  }
  const importableRows = validRows.filter((row) => row.canImport && row.status !== 'error');

  const created: User[] = [];
  const failed: Array<{ rowNumber: number; name: string; error: string }> = [];
  const issuedCredentials: IssuedBulkCredential[] = [];

  // Single O(N) upfront index across store users + passed existingUsers
  const storeUsers = reactiveStore.getCollection<User>('users', targetTenantId);
  const mergedMap = new Map<string, User>();
  const extraUsers: User[] = [];
  for (const u of [...storeUsers, ...existingUsers]) {
    if (u.id) {
      mergedMap.set(u.id, u);
    } else {
      extraUsers.push(u);
    }
  }
  const userIndex = buildUserIdentifierIndex([...mergedMap.values(), ...extraUsers], targetTenantId);
  const householdPool: User[] = [...mergedMap.values(), ...extraUsers];
  const classById = new Map<string, Class>(classes.map((c) => [c.id, c]));

  const studentQuota = checkTenantQuota('students', targetTenantId);
  const teacherQuota = checkTenantQuota('teachers', targetTenantId);
  let reservedStudents = 0;
  let reservedTeachers = 0;

  const eligibleRows: ValidatedBulkUserRow[] = [];
  for (const row of importableRows) {
    const { normalized } = row;
    if (normalized.role === 'admin' || normalized.role === 'superadmin') {
      failed.push({
        rowNumber: row.rowNumber,
        name: normalized.name || `Row ${row.rowNumber}`,
        error: `Role "${normalized.role}" is restricted and cannot be bulk-imported.`,
      });
      continue;
    }
    if (
      PRIVILEGED_STAFF_IMPORT_ROLES.has(normalized.role) &&
      effectiveActorRole !== 'admin' &&
      effectiveActorRole !== 'superadmin'
    ) {
      failed.push({
        rowNumber: row.rowNumber,
        name: normalized.name || `Row ${row.rowNumber}`,
        error: `Role "${normalized.role}" can only be bulk-imported by an Admin or SuperAdmin.`,
      });
      continue;
    }
    if (normalized.role === 'student') {
      if (!studentQuota.allowed || studentQuota.current + reservedStudents >= studentQuota.max) {
        failed.push({
          rowNumber: row.rowNumber,
          name: normalized.name || `Row ${row.rowNumber}`,
          error: `Campus student quota reached (${studentQuota.current + reservedStudents}/${studentQuota.max}).`,
        });
        continue;
      }
      reservedStudents += 1;
    } else if (normalized.role === 'teacher') {
      if (!teacherQuota.allowed || teacherQuota.current + reservedTeachers >= teacherQuota.max) {
        failed.push({
          rowNumber: row.rowNumber,
          name: normalized.name || `Row ${row.rowNumber}`,
          error: `Campus teacher quota reached (${teacherQuota.current + reservedTeachers}/${teacherQuota.max}).`,
        });
        continue;
      }
      reservedTeachers += 1;
    }
    eligibleRows.push(row);
  }

  const pinTargetIndices: number[] = [];
  const pinSecretsToHash: string[] = [];
  const plainPasswordByIndex = new Map<number, string>();
  const plainPinByIndex = new Map<number, string>();
  for (let i = 0; i < eligibleRows.length; i += 1) {
    const { normalized } = eligibleRows[i];
    const resolvedPlainPassword = normalized.password || 'welcome123';
    plainPasswordByIndex.set(i, resolvedPlainPassword);

    const resolvedPin =
      normalized.pin ||
      (normalized.role === 'student' || normalized.role === 'parent'
        ? generateDefaultParentFourDigitPin(normalized.phone)
        : undefined);
    if (resolvedPin) {
      pinTargetIndices.push(i);
      pinSecretsToHash.push(resolvedPin);
      plainPinByIndex.set(i, resolvedPin);
    }
  }

  const [passwordHashes, defaultPinHashes] = await Promise.all([
    hashCredentialSecretsBatch(
      eligibleRows.map((_, i) => plainPasswordByIndex.get(i) || 'welcome123'),
      25
    ),
    pinSecretsToHash.length > 0
      ? hashCredentialSecretsBatch(pinSecretsToHash, 25)
      : Promise.resolve([] as string[]),
  ]);
  const pinHashByIndex = new Map<number, string>();
  for (let j = 0; j < pinTargetIndices.length; j += 1) {
    pinHashByIndex.set(pinTargetIndices[j], defaultPinHashes[j]);
  }
  const passwordUpdatedAt = new Date().toISOString();
  const refDate = new Date();

  for (let i = 0; i < eligibleRows.length; i += 1) {
    const row = eligibleRows[i];
    const { normalized } = row;
    try {
      const cls = normalized.classId ? classById.get(normalized.classId) : undefined;
      const classLabelForReg = cls ? `${cls.name} ${cls.section || ''}`.trim() : undefined;

      let resolvedRegNo: string | undefined;
      if (normalized.role === 'student') {
        if (normalized.regNo) {
          resolvedRegNo = normalized.regNo;
          userIndex.usedIds.add(resolvedRegNo.toUpperCase());
        } else {
          const yy = String(Math.max(27, refDate.getFullYear() % 100)).padStart(2, '0');
          const atomicRegNo = await allocateAtomicCampusIdentifier({
            tenantId: targetTenantId,
            kind: 'student_reg',
            prefix: `BLS-${yy}-`,
            pad: 4,
          });
          if (atomicRegNo && !userIndex.usedIds.has(atomicRegNo.toUpperCase())) {
            resolvedRegNo = atomicRegNo;
            userIndex.usedIds.add(atomicRegNo.toUpperCase());
          } else {
            resolvedRegNo = allocateNextRegNoFromIndex(userIndex, classLabelForReg, refDate);
          }
        }
      }

      const rolePrefix = ROLE_ID_PREFIXES[normalized.role] || 'USR';
      const atomicSchoolId = await allocateAtomicCampusIdentifier({
        tenantId: targetTenantId,
        kind: `school_id_${normalized.role}`,
        prefix: rolePrefix,
        pad: 3,
      });
      const allocatedSchoolId =
        atomicSchoolId && !userIndex.usedIds.has(atomicSchoolId.toUpperCase())
          ? atomicSchoolId
          : allocateNextSchoolIdFromIndex(userIndex, normalized.role);
      userIndex.usedIds.add(allocatedSchoolId.toUpperCase());

      const usedDefaultPassword = !normalized.password;
      const saved = await createUserWithRelations({
        name: normalized.name,
        role: normalized.role,
        schoolId: allocatedSchoolId,
        passwordHash: passwordHashes[i],
        pinHash: pinHashByIndex.get(i),
        mustChangePassword: usedDefaultPassword ? true : undefined,
        passwordUpdatedAt,
        skipUserScan: true,
        classId: normalized.classId || undefined,
        email: normalized.email || undefined,
        phone: normalized.phone || undefined,
        whatsappPhone: normalized.whatsappPhone || normalized.phone || undefined,
        address: normalized.address || undefined,
        regNo: resolvedRegNo,
        fatherName: normalized.fatherName || undefined,
        fatherCnic: normalized.fatherCnic || undefined,
        bFormNumber: normalized.bFormNumber || undefined,
        cnic: normalized.cnic || undefined,
        discountType: normalized.discountType || undefined,
        monthlyFee: normalized.monthlyFee,
        monthlySalary: normalized.monthlySalary,
        designation: normalized.designation || undefined,
        qualification: normalized.qualification || undefined,
        studentLifecycleStatus: normalized.studentLifecycleStatus,
        tenantId: targetTenantId,
      });

      let finalSaved = saved;
      if (normalized.role === 'student') {
        const familyMatch = findFamilyMatches({
          fatherCnic: normalized.fatherCnic,
          fatherName: normalized.fatherName,
          phone: normalized.phone,
          whatsappPhone: normalized.whatsappPhone || normalized.phone,
          excludeUserId: saved.id,
          users: householdPool,
          tenantId: targetTenantId,
        });
        const cnicDigits = (normalized.fatherCnic || '').replace(/\D/g, '');
        const phoneDigits = formatPkPhone(
          normalized.phone || normalized.whatsappPhone
        ).replace(/\D/g, '');
        const phoneTail = phoneDigits.length >= 10 ? phoneDigits.slice(-10) : '';
        const resolvedHouseholdId =
          familyMatch.suggestedHouseholdId ||
          (cnicDigits.length === 13
            ? `hh-${cnicDigits}`
            : phoneTail
            ? `hh-${phoneTail}`
            : `hh-${saved.id}`);

        if (finalSaved.householdId !== resolvedHouseholdId) {
          try {
            finalSaved = await updateUser(saved.id, {
              householdId: resolvedHouseholdId,
            });
          } catch {
            // Non-blocking household link update failure
          }
        }
      }
      householdPool.push(finalSaved);

      created.push(finalSaved);
      issuedCredentials.push({
        id: finalSaved.id,
        name: finalSaved.name,
        role: finalSaved.role,
        schoolId: finalSaved.schoolId,
        regNo: finalSaved.regNo || undefined,
        phone: finalSaved.phone || undefined,
        issuedPassword: plainPasswordByIndex.get(i),
        issuedPin: plainPinByIndex.get(i),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create user record.';
      failed.push({
        rowNumber: row.rowNumber,
        name: normalized.name || `Row ${row.rowNumber}`,
        error: message,
      });
    }
  }

  // Link imported parent records to matching newly created or existing student rows
  const normalizeLinkName = (val?: string): string =>
    (val || '')
      .normalize('NFKC')
      .trim()
      .toLowerCase()
      .replace(/\s*\(parent\)\s*$/i, '')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ');
  const normalizeLinkPhoneTail = (val?: string): string => {
    const digits = formatPkPhone(val).replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : '';
  };
  const normalizeLinkCnic = (val?: string): string => {
    const digits = (val || '').replace(/\D/g, '');
    return digits.length === 13 ? digits : '';
  };

  const importedParents = created.filter((u) => u.role === 'parent');
  if (importedParents.length > 0) {
    const studentPool = new Map<string, User>();
    for (const s of [...storeUsers, ...existingUsers, ...created]) {
      if (s && s.id && s.role === 'student' && !s.isArchived && s.status !== 'inactive') {
        studentPool.set(s.id, s);
      }
    }
    const activeStudents = Array.from(studentPool.values());
    for (let pIdx = 0; pIdx < importedParents.length; pIdx += 1) {
      const parent = importedParents[pIdx];
      const pName = normalizeLinkName(parent.name);
      const pPhones = new Set(
        [normalizeLinkPhoneTail(parent.phone), normalizeLinkPhoneTail(parent.whatsappPhone)].filter(Boolean)
      );
      const pCnic = normalizeLinkCnic(parent.fatherCnic || parent.cnic);

      const matchedStudents = activeStudents.filter((stu) => {
        const sCnic = normalizeLinkCnic(stu.fatherCnic);
        if (pCnic && sCnic && pCnic === sCnic) return true;
        const sPhones = [
          normalizeLinkPhoneTail(stu.phone),
          normalizeLinkPhoneTail(stu.whatsappPhone),
        ].filter(Boolean);
        const phoneMatches = sPhones.some((sp) => pPhones.has(sp));
        if (!phoneMatches) return false;
        const sFather = normalizeLinkName(stu.fatherName);
        return Boolean(
          pName && sFather && arePersonNamesPhoneticallyMatching(parent.name, stu.fatherName)
        );
      });
      const matchedStudentIds = matchedStudents.map((stu) => stu.id);

      if (matchedStudentIds.length > 0) {
        const existingHouseholdId =
          parent.householdId?.trim() ||
          matchedStudents.find((stu) => stu.householdId?.trim())?.householdId?.trim() ||
          '';
        const firstPhoneTail =
          normalizeLinkPhoneTail(parent.phone) ||
          normalizeLinkPhoneTail(parent.whatsappPhone) ||
          matchedStudents
            .map(
              (stu) =>
                normalizeLinkPhoneTail(stu.phone) ||
                normalizeLinkPhoneTail(stu.whatsappPhone)
            )
            .find(Boolean) ||
          '';
        const resolvedHouseholdId =
          existingHouseholdId ||
          (pCnic
            ? `hh-${pCnic}`
            : firstPhoneTail
            ? `hh-${firstPhoneTail}`
            : `hh-${parent.id}`);

        const mergedIds = Array.from(new Set([...(parent.studentIds || []), ...matchedStudentIds]));
        try {
          const updatedParent = await updateUser(parent.id, {
            studentIds: mergedIds,
            householdId: resolvedHouseholdId,
          });
          const createdIdx = created.findIndex((u) => u.id === parent.id);
          if (createdIdx >= 0) created[createdIdx] = updatedParent;
        } catch {
          // Non-blocking link update failure
        }

        for (const stu of matchedStudents) {
          if (stu.householdId === resolvedHouseholdId) continue;
          try {
            const updatedStudent = await updateUser(stu.id, {
              householdId: resolvedHouseholdId,
            });
            studentPool.set(updatedStudent.id, updatedStudent);
            const stuCreatedIdx = created.findIndex((u) => u.id === updatedStudent.id);
            if (stuCreatedIdx >= 0) created[stuCreatedIdx] = updatedStudent;
          } catch {
            // Non-blocking link update failure
          }
        }
      }
    }
  }

  try {
    await recordActivityLog({
      action: `Bulk User Import: Created ${created.length} user(s)${failed.length > 0 ? `, ${failed.length} failed` : ''}`,
      user: effectiveActorName || 'System Admin',
      role: effectiveActorRole,
      type: 'user_management',
      tenantId: targetTenantId,
      metadata: {
        event: 'BULK_USER_IMPORT',
        createdCount: created.length,
        failedCount: failed.length,
        rolesCreated: created.reduce<Record<string, number>>((acc, u) => {
          acc[u.role] = (acc[u.role] || 0) + 1;
          return acc;
        }, {}),
      },
    });
  } catch {
    // Non-blocking audit log write
  }

  return { created, failed, issuedCredentials };
}
