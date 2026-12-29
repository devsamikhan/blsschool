import type { Class, User } from '@/types';
import { calculateDiscountedFee } from '@/lib/financeEngine';
import { escapeCsvCell } from '@/lib/rustReports';
import { resolveStudentFatherName, resolveStudentRegNo } from '@/lib/studentIdentity';

/**
 * Formats a Pakistani mobile number into clean local hyphenated `0300-1234567` format
 * for CSV/Excel exports so:
 *  - It does NOT start with `+` (avoiding formula-escape `'+92...` apostrophes in Excel)
 *  - Excel preserves the leading `0` as readable text instead of scientific notation (`3.00E+09`).
 */
export function formatPkPhoneForCsv(raw?: string | null): string {
  if (!raw) return '';
  const digits = String(raw).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('009203') && digits.length === 15) {
    const local = `0${digits.slice(5)}`;
    return `${local.slice(0, 4)}-${local.slice(4)}`;
  }
  if (digits.startsWith('00923') && digits.length === 14) {
    const local = `0${digits.slice(4)}`;
    return `${local.slice(0, 4)}-${local.slice(4)}`;
  }
  if (digits.startsWith('9203') && digits.length === 13) {
    const local = `0${digits.slice(3)}`;
    return `${local.slice(0, 4)}-${local.slice(4)}`;
  }
  if (digits.startsWith('923') && digits.length === 12) {
    const local = `0${digits.slice(2)}`;
    return `${local.slice(0, 4)}-${local.slice(4)}`;
  }
  if (digits.startsWith('03') && digits.length === 11) {
    return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  }
  if (digits.startsWith('3') && digits.length === 10) {
    const local = `0${digits}`;
    return `${local.slice(0, 4)}-${local.slice(4)}`;
  }
  return String(raw).trim();
}

function formatDateYmd(raw?: string | null): string {
  if (!raw) return '';
  const clean = String(raw).trim();
  const ymd = /^(\d{4}-\d{2}-\d{2})/.exec(clean);
  if (ymd) return ymd[1];
  return clean;
}

function formatDocumentChecklist(docs?: User['documents']): string {
  if (!docs) return 'None';
  const items: string[] = [];
  if (docs.formBAttached) items.push('Form-B');
  if (docs.fatherCnicAttached) items.push('Father CNIC');
  if (docs.schoolCertAttached) items.push('School Cert');
  if (docs.picsAttached) items.push('Pics');
  return items.length > 0 ? items.join('; ') : 'None';
}

function sanitizeFilenameSegment(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
}

export function buildRosterCsvFilename(
  prefix: string,
  targetClass?: Pick<Class, 'name' | 'section'> | null,
  dateStr: string = new Date().toISOString().slice(0, 10)
): string {
  if (targetClass?.name) {
    const clsPart = sanitizeFilenameSegment(
      `${targetClass.name}_${targetClass.section || ''}`
    );
    return `bls_roster_${clsPart || 'class'}_${dateStr}.csv`;
  }
  const cleanPrefix = sanitizeFilenameSegment(prefix) || 'bls_roster';
  return `${cleanPrefix}_${dateStr}.csv`;
}

export interface BuildRosterCsvOptions {
  classes: Class[];
  allUsers: User[];
  /** 'student' = crisp 26-column Class/Student Roster; 'directory' = full Student + Staff + Parent details */
  mode?: 'student' | 'directory';
}

export interface BuiltRosterCsv {
  headers: string[];
  rows: string[][];
  csv: string;
}

/**
 * Builds a complete, Excel-ready, formula-injection-safe CSV string for a Class Roster
 * or User Directory export.
 *
 * Security: NEVER exports password, passwordHash, pin, pinHash, or parentAccessPassword.
 */
export function buildRosterCsvData(
  chosen: User[],
  options: BuildRosterCsvOptions
): BuiltRosterCsv {
  const { classes, allUsers } = options;
  const mode = options.mode ?? (chosen.every((u) => u.role === 'student') ? 'student' : 'directory');

  const classById = new Map<string, Class>();
  for (const cls of classes) {
    if (cls?.id) classById.set(cls.id, cls);
  }

  const parentsByStudentId = new Map<string, User[]>();
  const studentById = new Map<string, User>();
  for (const u of allUsers) {
    if (!u) continue;
    if (u.role === 'student' && u.id) {
      studentById.set(u.id, u);
    }
    if (u.role === 'parent' && !u.isArchived && Array.isArray(u.studentIds)) {
      for (const sid of u.studentIds) {
        if (!sid) continue;
        const list = parentsByStudentId.get(sid) || [];
        list.push(u);
        parentsByStudentId.set(sid, list);
      }
    }
  }

  const sorted = [...chosen].sort((a, b) => {
    const clsA = classById.get(a.classId);
    const clsB = classById.get(b.classId);
    const gradeCmp = (clsA?.name || 'zzz').localeCompare(clsB?.name || 'zzz', undefined, {
      numeric: true,
    });
    if (gradeCmp !== 0) return gradeCmp;
    const secCmp = (clsA?.section || '').localeCompare(clsB?.section || '');
    if (secCmp !== 0) return secCmp;
    return (a.name || '').localeCompare(b.name || '');
  });

  const headers =
    mode === 'student'
      ? [
          'Sr #',
          'Reg No',
          'School ID',
          'Student Name',
          'Father Name',
          'Class',
          'Section',
          'B-Form Number',
          'Father CNIC',
          'Call Phone',
          'WhatsApp Number',
          'Email',
          'Address',
          'Date of Birth',
          'Admission Date',
          'Previous School',
          'Status',
          'Account Status',
          'Monthly Fee (Rs)',
          'Discount Policy',
          'Net Monthly Fee (Rs)',
          'Admission Fee (Rs)',
          'Annual Charges (Rs)',
          'Other Charges (Rs)',
          'Household ID',
          'Documents Verified',
        ]
      : [
          'Sr #',
          'School ID',
          'Reg No',
          'Name',
          'Role',
          'Father Name',
          'Class',
          'Section',
          'B-Form / CNIC',
          'Father CNIC',
          'Call Phone',
          'WhatsApp Number',
          'Email',
          'Address',
          'Date of Birth',
          'Admission / Joining Date',
          'Previous School',
          'Lifecycle Status',
          'Account Status',
          'Monthly Fee (Rs)',
          'Discount Policy',
          'Net Monthly Fee (Rs)',
          'Admission Fee (Rs)',
          'Annual Charges (Rs)',
          'Other Charges (Rs)',
          'Household ID',
          'Documents Verified',
          'Designation',
          'Qualification',
          'Monthly Salary (Rs)',
          'Linked Students',
        ];

  const rows = sorted.map((u, idx) => {
    const cls = u.classId ? classById.get(u.classId) : undefined;
    const linkedParents = u.role === 'student' ? parentsByStudentId.get(u.id) || [] : [];
    const primaryParent = linkedParents[0];

    const regNo =
      u.role === 'student'
        ? resolveStudentRegNo({ student: u, allUsers, fallback: '' })
        : u.regNo || '';
    const fatherName =
      u.role === 'student'
        ? resolveStudentFatherName({ student: u, allUsers, fallback: '' })
        : u.fatherName || '';
    const rawCallPhone = u.phone || primaryParent?.phone || '';
    const rawWhatsapp = u.whatsappPhone || primaryParent?.whatsappPhone || u.phone || primaryParent?.phone || '';
    const callPhone = formatPkPhoneForCsv(rawCallPhone);
    const whatsappPhone = formatPkPhoneForCsv(rawWhatsapp);
    const fatherCnic = (u.fatherCnic || primaryParent?.fatherCnic || primaryParent?.cnic || '').trim();
    const bFormNumber = (u.bFormNumber || '').trim();
    const dob = formatDateYmd((u as User & { dateOfBirth?: string; dob?: string }).dateOfBirth || (u as User & { dob?: string }).dob);
    const admDate = formatDateYmd(u.admissionDate || u.joiningDate);
    const lifecycleStatus = u.isArchived
      ? 'Archived'
      : u.studentLifecycleStatus || (u.status === 'inactive' ? 'Inactive' : 'Active');
    const accountStatus = u.isArchived ? 'archived' : u.status || 'active';

    const monthlyFee = u.role === 'student' ? Number(u.monthlyFee ?? cls?.defaultMonthlyFee ?? 0) || 0 : 0;
    const discountType = u.role === 'student' ? String(u.discountType || 'None') : '';
    const netMonthlyFee =
      u.role === 'student' ? calculateDiscountedFee(monthlyFee, discountType) : 0;
    const admissionFee = u.role === 'student' ? Number(u.admissionFee ?? 0) || 0 : 0;
    const annualCharges = u.role === 'student' ? Number(u.annualCharges ?? 0) || 0 : 0;
    const otherCharges = u.role === 'student' ? Number(u.otherCharges ?? 0) || 0 : 0;
    const docsText = u.role === 'student' ? formatDocumentChecklist(u.documents) : '';

    if (mode === 'student') {
      return [
        String(idx + 1),
        regNo,
        u.schoolId || '',
        u.name || '',
        fatherName,
        cls?.name || '',
        cls?.section || '',
        bFormNumber,
        fatherCnic,
        callPhone,
        whatsappPhone,
        u.email || '',
        u.address || '',
        dob,
        admDate,
        u.previousSchoolName || '',
        lifecycleStatus,
        accountStatus,
        String(monthlyFee),
        discountType,
        String(netMonthlyFee),
        String(admissionFee),
        String(annualCharges),
        String(otherCharges),
        u.householdId || '',
        docsText,
      ];
    }

    const linkedStudentNames =
      u.role === 'parent' && Array.isArray(u.studentIds)
        ? u.studentIds
            .map((sid) => {
              const s = studentById.get(sid);
              return s ? `${s.name}${s.regNo ? ` (${s.regNo})` : ''}` : '';
            })
            .filter(Boolean)
            .join('; ')
        : '';

    return [
      String(idx + 1),
      u.schoolId || '',
      regNo,
      u.name || '',
      u.role || '',
      fatherName,
      cls?.name || '',
      cls?.section || '',
      u.role === 'student' ? bFormNumber : (u.cnic || bFormNumber),
      fatherCnic,
      callPhone,
      whatsappPhone,
      u.email || '',
      u.address || '',
      dob,
      admDate,
      u.previousSchoolName || '',
      lifecycleStatus,
      accountStatus,
      u.role === 'student' ? String(monthlyFee) : '',
      discountType,
      u.role === 'student' ? String(netMonthlyFee) : '',
      u.role === 'student' ? String(admissionFee) : '',
      u.role === 'student' ? String(annualCharges) : '',
      u.role === 'student' ? String(otherCharges) : '',
      u.householdId || '',
      docsText,
      u.designation || '',
      u.qualification || '',
      u.monthlySalary !== undefined ? String(u.monthlySalary) : '',
      linkedStudentNames,
    ];
  });

  const csvLines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ];
  return {
    headers,
    rows,
    csv: '\uFEFF' + csvLines.join('\r\n'),
  };
}

export function downloadRosterCsv(
  chosen: User[],
  filename: string,
  options: BuildRosterCsvOptions
): boolean {
  if (chosen.length === 0) return false;
  const { csv } = buildRosterCsvData(chosen, options);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return true;
}
