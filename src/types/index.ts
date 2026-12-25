export type UserRole =
  | 'superadmin'
  | 'admin'
  | 'teacher'
  | 'student'
  | 'principal'
  | 'vice_principal'
  | 'accountant'
  | 'parent';

export type DiscountPolicyType =
  | 'None'
  | 'Sibling 20%'
  | 'Sibling 40%'
  | 'Orphan 50%'
  | 'Teacher son 50%'
  | 'Poor Free'
  | 'Owner Discount 100%'
  | 'Special Discount 10%';

export type StudentLifecycleStatus = 'Active' | 'Left' | 'Alumni' | 'Struck Off';

export interface StudentDocumentsChecklist {
  schoolCertAttached: boolean;
  formBAttached: boolean;
  fatherCnicAttached: boolean;
  picsAttached: boolean;
}

export type UserPermissionKey =
  | 'users.view'
  | 'users.create'
  | 'users.edit'
  | 'users.archive'
  | 'users.reset_credentials'
  | 'users.manage_permissions'
  | 'fees.collect'
  | 'fees.waive'
  | 'salary.disburse'
  | 'attendance.unlock'
  | 'reports.export'
  | 'approvals.review';

export interface UserApprovalRequest {
  id: string;
  actionType:
    | 'fee_concession_change'
    | 'salary_change'
    | 'student_strike_off'
    | 'user_archive'
    | 'permission_escalation';
  targetUserId: string;
  targetUserName: string;
  requestedBy: string;
  requestedById?: string;
  requestedByRole: UserRole;
  requestedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  reason: string;
  payload: Record<string, unknown>;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
  tenantId?: string;
}

export interface UserSessionRecord {
  sessionId: string;
  userId: string;
  deviceLabel: string;
  platform: 'windows' | 'android' | 'web';
  issuedAt: number;
  lastSeenAt: number;
  revoked?: boolean;
}

export interface User {
  id: string;
  name: string;
  role: UserRole;
  schoolId: string;
  password: string;
  email: string;
  phone: string;
  address: string;
  classId: string;
  studentIds?: string[]; // For parents to link to their children
  subjects: string[];
  profilePic: string;
  status: 'active' | 'inactive';
  createdAt: string;
  // Extended Student & Staff fields ported from BLS Cash Record
  regNo?: string;
  whatsappPhone?: string;
  parentAccessPassword?: string;
  fatherName?: string;
  bFormNumber?: string;
  fatherCnic?: string;
  previousSchoolName?: string;
  admissionDate?: string;
  studentLifecycleStatus?: StudentLifecycleStatus;
  discountType?: DiscountPolicyType | string;
  monthlyFee?: number;
  admissionFee?: number;
  annualCharges?: number;
  otherCharges?: number;
  documents?: StudentDocumentsChecklist;
  // Teacher / Staff Payroll fields
  designation?: string;
  cnic?: string;
  qualification?: string;
  monthlySalary?: number;
  insuranceDeduction?: number;
  defaultAllowance?: number;
  joiningDate?: string;
  pin?: string; // 4-digit numeric PIN ported from BLS Cash Record
  // Phase 1: Soft-Archive & Family Graph
  isArchived?: boolean;
  archivedAt?: string;
  archivedBy?: string;
  archiveReason?: string;
  householdId?: string;
  // Phase 3: Enterprise RBAC, Credential Hashing & Session Security
  permissions?: UserPermissionKey[];
  passwordHash?: string;
  pinHash?: string;
  hasPassword?: boolean;
  hasPin?: boolean;
  hasParentPin?: boolean;
  mustChangePassword?: boolean;
  passwordUpdatedAt?: string;
  sessionRevokedBefore?: number;
  lastLoginAt?: string;
  lastLoginDevice?: string;
  tenantId?: string;
}

export interface Class {
  id: string;
  name: string;
  section: string;
  teacherId?: string;
  subjects?: string[];
  studentIds?: string[];
  maxStudents: number;
  defaultMonthlyFee?: number;
  defaultAdmissionFee?: number;
  defaultAnnualCharges?: number;
  defaultOtherCharges?: number;
  dueDayOfMonth?: number;
  defaultLateFine?: number;
  tenantId?: string;
  createdAt: string;
}

export interface Homework {
  id: string;
  title: string;
  subject: string;
  description: string;
  classId: string;
  className?: string;
  dueDate: string;
  diaryDate?: string;
  createdBy: string;
  teacherName: string;
  attachments: string[];
  imageAttachments?: string[];
  aiSummary?: string;
  approvalStatus?: 'pending_principal' | 'approved' | 'rejected';
  approvedBy?: string;
  approvedAt?: string;
  publishedToParents?: boolean;
  status: 'active' | 'closed';
  totalMarks: number;
  tenantId?: string;
  createdAt: string;
}

export interface Submission {
  id: string;
  homeworkId: string;
  studentId: string;
  studentName: string;
  submissionText: string;
  attachments: string[];
  submittedAt: string;
  status: 'pending' | 'checked' | 'returned';
  marks: number | null;
  totalMarks: number | null;
  feedback: string;
  checkedAt: string;
  checkedBy: string;
  tenantId?: string;
}

export interface TeacherClass {
  id: string;
  teacherId: string;
  classId: string;
  subject: string;
  tenantId?: string;
  createdAt?: string;
}

export interface FeeRecord {
  id: string;
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  feeType: 'monthly' | 'quarterly' | 'annual' | 'admission' | 'exam' | 'transport' | 'other';
  baseFee?: number;
  totalFee: number;
  paid: number;
  balance: number;
  dueDate: string;
  status: 'paid' | 'partial' | 'pending' | 'overdue';
  month: string;
  year: string;
  payments: Payment[];
  concessionAmount?: number;
  concessionType?: string;
  lateFine?: number;
  voucherNo?: string;
  paymentMode?: 'cash' | 'bank';
  recordedBy?: string;
  description?: string;
  isDeleted?: boolean;
  isLeakage?: boolean;
  targetMonth?: string;
  targetYear?: string;
  appliedToFeeIds?: string[];
  isEstimatedUnbilled?: boolean;
  tenantId?: string;
  createdAt: string;
}

export interface Payment {
  id: string;
  amount: number;
  date: string;
  method: 'cash' | 'bank' | 'online' | 'cheque' | 'advance';
  receiptNo: string;
  receivedBy: string;
}

export interface Expense {
  id: string;
  date: string;
  category:
    | 'salary'
    | 'teachers_pay'
    | 'building_rent'
    | 'electricity'
    | 'water'
    | 'maintenance'
    | 'supplies'
    | 'entertainment'
    | 'transport'
    | 'events'
    | 'bank_deposit'
    | 'cash_withdrawal'
    | 'other';
  amount: number;
  description: string;
  paidTo: string;
  paymentMethod: 'cash' | 'bank' | 'online' | 'cheque';
  receiptNo: string;
  approvedBy: string;
  teacherId?: string;
  invoiceNo?: string;
  isContra?: boolean;
  contraDirection?: 'cash_to_bank' | 'bank_to_cash';
  pairVoucherNo?: string;
  recordedBy?: string;
  isDeleted?: boolean;
  tenantId?: string;
  createdAt: string;
}

export interface DailyClosing {
  id: string;
  dateString: string; // YYYY-MM-DD
  openingCash: number;
  openingBank: number;
  totalIncomeCash: number;
  totalIncomeBank: number;
  totalExpenseCash: number;
  totalExpenseBank: number;
  closingCash: number;
  closingBank: number;
  isClosed: boolean;
  closedBy: string;
  closedAt: string;
  tenantId?: string;
}

export interface ActivityLogEntry {
  id: string;
  action: string;
  user: string;
  role: string;
  timestamp: string;
  type: 'security' | 'user_management' | 'content' | 'finance' | 'agent' | 'system';
  metadata?: Record<string, unknown>;
  tenantId?: string;
}

export interface Announcement {
  id: string;
  title: string;
  message: string;
  type: 'general' | 'urgent' | 'holiday' | 'event' | 'exam';
  priority: 'low' | 'normal' | 'high';
  targetRoles: string[];
  targetClasses: string[];
  createdBy: string;
  createdByName: string;
  createdByRole: string;
  isActive: boolean;
  tenantId?: string;
  createdAt: string;
  expiresAt: string;
}

export interface AttendanceRecord {
  id: string;
  classId: string;
  className?: string;
  date: string;
  records: StudentAttendance[];
  markedBy: string;
  markedByName?: string;
  isLocked?: boolean;
  submittedAt?: string;
  approvalStatus?: 'open_window' | 'pending_principal' | 'approved';
  approvedBy?: string;
  approvedByName?: string;
  approvedAt?: string;
  parentReportSentAt?: string;
  windowClosedAt?: string;
  tenantId?: string;
  createdAt: string;
}

export interface StudentAttendance {
  studentId: string;
  studentName: string;
  regNo?: string;
  phone?: string;
  whatsappPhone?: string;
  status: 'present' | 'absent' | 'late' | 'leave';
  checkInTime?: string;
  scanMethod?: 'qr' | 'manual' | 'usb';
}

export interface ParentAttendanceReportData {
  className: string;
  date: string;
  status: 'present' | 'absent' | 'late' | 'leave';
  checkInTime?: string;
  scanMethod?: 'qr' | 'manual' | 'usb';
  presentCount?: number;
  absentCount?: number;
  lateCount?: number;
  leaveCount?: number;
  totalEnrolled?: number;
  approvedByName?: string;
  approvedAt?: string;
}

export interface ParentNotification {
  id: string;
  studentId: string;
  studentName: string;
  studentRegNo?: string;
  classId: string;
  className?: string;
  title: string;
  message: string;
  type: 'absent' | 'fee' | 'homework' | 'result' | 'general';
  senderName: string;
  senderRole: string;
  channel?: 'push' | 'whatsapp' | 'sms' | 'in-app';
  targetDate?: string;
  attendanceStatus?: 'present' | 'absent' | 'late' | 'leave';
  checkInTime?: string;
  approvedByName?: string;
  reportData?: ParentAttendanceReportData;
  isRead: boolean;
  tenantId?: string;
  createdAt: string;
}

export interface ExamResult {
  id: string;
  studentId: string;
  classId: string;
  session: string;
  exams: {
    subject: string;
    totalMarks: number;
    obtainedMarks: number;
    grade: string;
  }[];
  attendance: number;
  rank: string;
  standing: 'PROMOTED' | 'HELD' | 'PROBATION';
  remarks: string;
  isPublished?: boolean;
  publishedAt?: string;
  publishedBy?: string;
  tenantId?: string;
  createdAt: string;
}

export interface AdmissionApplication {
  id: string;
  studentName: string;
  fatherName: string;
  dateOfBirth: string;
  gender: 'male' | 'female' | 'other';
  previousSchool: string;
  gradeAppliedFor: string;
  address: string;
  parentPhone: string;
  parentEmail: string;
  status: 'pending' | 'reviewed' | 'approved' | 'rejected';
  tenantId?: string;
  submittedAt: string;
}

export interface ContactInquiry {
  id: string;
  name: string;
  email: string;
  message: string;
  status: 'unread' | 'read' | 'resolved';
  tenantId?: string;
  submittedAt: string;
}

export interface NewsItem {
  id: string;
  title: string;
  content: string;
  category: 'academic' | 'event' | 'sports' | 'announcement';
  imageUrl: string;
  author: string;
  publishedAt: string;
  isActive: boolean;
  tenantId?: string;
}

export interface InventoryItem {
  id: string;
  name: string;
  category: 'furniture' | 'electronics' | 'books' | 'sports' | 'stationary' | 'other';
  quantity: number;
  condition: 'new' | 'good' | 'fair' | 'poor' | 'broken';
  location: string;
  assignedTo?: string; // staff name or room
  purchaseDate: string;
  cost: number;
  lastChecked: string;
  status: 'in-use' | 'stored' | 'repair' | 'retired';
  tenantId?: string;
}

export interface Notification {
  id: string;
  type: 'inquiry' | 'fee' | 'system' | 'homework';
  title: string;
  message: string;
  time: string;
  icon: React.ElementType;
  color: string;
  tenantId?: string;
}

// ───────────────────────────────────────────────────────────────
// MULTI-TENANT SAAS CONTROL PLANE & OTA RELEASE TYPES
// ───────────────────────────────────────────────────────────────

export type SaaSModuleKey =
  | 'fees'
  | 'diaries'
  | 'attendance'
  | 'inventory'
  | 'p2p_mesh'
  | 'cloud_sync'
  | 'ai_agents'
  | 'pro_print';

export type TenantStatus =
  | 'active'
  | 'trial'
  | 'grace_period'
  | 'suspended'
  | 'archived';

export interface SaaSPlan {
  id: string;
  name: string;
  description?: string;
  monthlyPricePkr: number;
  annualPricePkr: number;
  maxStudents: number;
  maxTeachers: number;
  maxLanPeers: number;
  aiMonthlyCallQuota: number;
  defaultModules: Partial<Record<SaaSModuleKey, boolean>>;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface SaaSTenantQuotaOverrides {
  maxStudents?: number;
  maxTeachers?: number;
  maxLanPeers?: number;
  aiMonthlyCallQuota?: number;
}

export interface SaaSTenant {
  id: string;
  schoolCode: string;
  schoolName: string;
  address?: string;
  phone?: string;
  email?: string;
  logoUrl?: string;
  academicYear: string;
  planId: string;
  status: TenantStatus;
  trialEndsAt?: string | null;
  graceEndsAt?: string | null;
  subscriptionExpiresAt?: string | null;
  quotaOverrides?: SaaSTenantQuotaOverrides;
  enabledModules: Partial<Record<SaaSModuleKey, boolean>>;
  aiCallsThisMonth: number;
  aiQuotaResetMonth?: string;
  cloudSyncMode: 'lan_only' | 'firebase_rtdb' | 'saas_postgres_gateway';
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface SaaSInvoice {
  id: string;
  tenantId: string;
  planId: string;
  billingPeriod: string;
  amountPkr: number;
  status: 'pending' | 'paid' | 'overdue' | 'waived';
  dueDate: string;
  paidAt?: string | null;
  paymentMethod?: string;
  referenceNo?: string;
  notes?: string;
  data?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface AppRelease {
  id: string;
  platform: 'windows' | 'android' | 'pwa' | 'all';
  channel: 'stable' | 'beta';
  version: string;
  buildNumber: number;
  minSupportedVersion: string;
  isMandatory: boolean;
  isActive: boolean;
  downloadUrl: string;
  updaterManifestUrl?: string;
  updaterSignature?: string;
  sha256?: string;
  fileSizeBytes: number;
  releaseNotes: string;
  publishedBy: string;
  publishedAt: string;
  createdAt?: string;
  updatedAt?: string;
}