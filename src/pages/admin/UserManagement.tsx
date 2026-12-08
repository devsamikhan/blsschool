import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { User, UserRole, Class } from '@/types';
import { getAllUsers, getAllClasses, getFeeRecordsByStudent, recordActivityLog, updateUser } from '@/lib/api';
import {
  createUserWithRelations,
  updateUserWithRelations,
  deleteUserWithRelations,
  generateNextRegNo,
  generateParentAccessPassword,
} from '@/lib/DataManager';
import { DISCOUNT_POLICIES } from '@/lib/financeEngine';
import { formatPkPhone, formatPkPhoneInput } from '@/lib/phoneUtils';
import { EVENTS, useEventListener } from '@/lib/events';
import { useActivation } from '@/contexts/ActivationContext';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { UserWelcomeSlipModal } from '@/components/admin/UserWelcomeSlipModal';
import { StudentAdmissionModal } from '@/components/admin/StudentAdmissionModal';
import { QuickAccountGeneratorModal } from '@/components/admin/QuickAccountGeneratorModal';
import { UserProfileDrawer } from '@/components/admin/UserProfileDrawer';
import { BulkUserImportModal } from '@/components/admin/BulkUserImportModal';
import {
  UserBulkToolbar,
  DirectoryFilters,
  DEFAULT_DIRECTORY_FILTERS,
  filterDirectoryUsers,
} from '@/components/admin/UserBulkToolbar';
import { UserSecurityRbacModal } from '@/components/admin/UserSecurityRbacModal';
import { ApprovalQueuePanel } from '@/components/admin/ApprovalQueuePanel';
import {
  archiveUserRecord,
  isProtectedRootAccount,
  maskCredentialSecret,
  restoreArchivedUser,
} from '@/lib/users/userLifecycleEngine';
import { downloadOrPrintA4IdCards } from '@/lib/pdf/idCardPrinter';
import { listApprovalRequests } from '@/lib/security/rbacEngine';
import { SchoolLeavingCertificateModal } from '@/components/reports/SchoolLeavingCertificateModal';
import { Button } from '@/components/ui/button';
import {
  UserPlus, Edit2, Trash2, CheckCircle2, XCircle,
  GraduationCap, Users, ShieldAlert, Sparkles, FolderOpen,
  ChevronDown, ChevronRight, QrCode, Award, KeyRound, Send,
  Phone, MessageCircle, RefreshCw, AlertTriangle, Shield,
  Upload, IdCard, Archive, ArchiveRestore, ClipboardCheck, Eye
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton, TableSkeleton } from '@/components/ui/SkeletonLoader';
import { BLS_OFFICIAL_SUBJECTS } from '@/lib/constants';
import { checkTenantQuota, getTenantUsageMetrics } from '@/lib/saas/tenantManager';

const ROLES: UserRole[] = ['admin', 'principal', 'teacher', 'accountant', 'student', 'parent'];
const SUBJECTS = [...BLS_OFFICIAL_SUBJECTS];

type ViewTab = 'by_class' | 'all' | 'teachers' | 'staff' | 'parents' | 'archived' | 'approvals';

const VALID_TABS: ViewTab[] = ['by_class', 'all', 'teachers', 'staff', 'parents', 'archived', 'approvals'];

export function UserManagement() {
  const { user: authUser } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [users, setUsers] = useState<User[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const initialTabParam = searchParams.get('tab') as ViewTab | null;
  const [activeTab, setActiveTab] = useState<ViewTab>(() =>
    initialTabParam && VALID_TABS.includes(initialTabParam) ? initialTabParam : 'by_class'
  );
  const [expandedClasses, setExpandedClasses] = useState<Record<string, boolean>>({});
  const [directoryFilters, setDirectoryFilters] = useState<DirectoryFilters>(DEFAULT_DIRECTORY_FILTERS);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [pendingApprovalCount, setPendingApprovalCount] = useState(0);

  useEffect(() => {
    const tabParam = searchParams.get('tab') as ViewTab | null;
    if (tabParam && VALID_TABS.includes(tabParam)) {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  const handleTabChange = (tab: ViewTab) => {
    setActiveTab(tab);
    const next = new URLSearchParams(searchParams);
    if (tab === 'by_class') {
      next.delete('tab');
    } else {
      next.set('tab', tab);
    }
    setSearchParams(next, { replace: true });
  };

  // Enterprise Phase 1 / 2 / 3 Modals & Drawers
  const [profileDrawerUser, setProfileDrawerUser] = useState<User | null>(null);
  const [isBulkImportOpen, setIsBulkImportOpen] = useState(false);
  const [securityModalUser, setSecurityModalUser] = useState<User | null>(null);

  const { generateToken } = useActivation();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);

  // Digital Slip Modal State
  const [slipModalOpen, setSlipModalOpen] = useState(false);
  const [slipUser, setSlipUser] = useState<User | null>(null);
  const [slipToken, setSlipToken] = useState<string>('');
  const [slipPassword, setSlipPassword] = useState<string>('');

  // SLC / Exit Settlement Modal State
  const [slcStudent, setSlcStudent] = useState<User | null>(null);
  const [slcPendingBalance, setSlcPendingBalance] = useState<number>(0);

  // BLS-Cash-Record Admission Wizard & Quick PIN Generator Modal States
  const [isAdmissionWizardOpen, setIsAdmissionWizardOpen] = useState(false);
  const [admissionDefaultClassId, setAdmissionDefaultClassId] = useState<string>('');
  const [isQuickPinModalOpen, setIsQuickPinModalOpen] = useState(false);
  const [userToShareCredentials, setUserToShareCredentials] = useState<User | null>(null);

  // Delete Confirmation Modal State
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const handleOpenSlc = async (student: User) => {
    try {
      const stuFees = await getFeeRecordsByStudent(student.id);
      const pending = stuFees.reduce((s, f) => s + (Number(f.balance) || 0), 0);
      setSlcPendingBalance(pending);
      setSlcStudent(student);
    } catch {
      setSlcPendingBalance(0);
      setSlcStudent(student);
    }
  };

  // Form State
  const [formData, setFormData] = useState<Partial<User>>({
    name: '',
    role: 'teacher',
    email: '',
    phone: '',
    whatsappPhone: '',
    address: '',
    classId: '',
    regNo: '',
    parentAccessPassword: '',
    studentIds: [],
    subjects: [],
    status: 'active',
    password: ''
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleOpenSlip = async (targetUser: User, pass?: string) => {
    try {
      const token = await generateToken({
        schoolId: targetUser.schoolId || 'BLS-ESAKHEL-01',
        userId: targetUser.schoolId || targetUser.id,
        name: targetUser.name,
        role: targetUser.role,
        permissions: ['all'],
        validityDays: 365,
      });
      setSlipUser(targetUser);
      setSlipToken(token);
      setSlipPassword(
        pass ||
          targetUser.parentAccessPassword ||
          targetUser.pin ||
          ''
      );
      setSlipModalOpen(true);
    } catch (e: any) {
      console.error('[UserManagement] Token Generation Error:', e);
      toast.error(`Failed to generate provisioning token bundle: ${e?.message || 'Error'}`);
    }
  };

  const fetchUsers = useCallback(async () => {
    setIsLoading(true);
    try {
      const [u, c] = await Promise.all([getAllUsers(), getAllClasses()]);
      setUsers(u);
      setClasses(c);
      // Auto-expand all classes initially
      const expandMap: Record<string, boolean> = {};
      c.forEach((cls) => { expandMap[cls.id] = true; });
      expandMap['unassigned'] = true;
      setExpandedClasses(expandMap);
      const approvals = listApprovalRequests(authUser?.tenantId);
      setPendingApprovalCount(approvals.filter((a) => a.status === 'pending').length);
    } catch (error) {
      toast.error('Failed to load user records');
    } finally {
      setIsLoading(false);
    }
  }, [authUser?.tenantId]);

  const refreshApprovalBadge = useCallback(() => {
    const approvals = listApprovalRequests(authUser?.tenantId);
    setPendingApprovalCount(approvals.filter((a) => a.status === 'pending').length);
  }, [authUser?.tenantId]);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  useEventListener(EVENTS.USER_CHANGE, fetchUsers);
  useEventListener(EVENTS.CLASS_CHANGE, fetchUsers);
  useEventListener(EVENTS.ACTIVITY_LOG_CHANGE, refreshApprovalBadge);

  const toggleSelectUser = (userId: string) => {
    setSelectedUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const handlePrintIdCardsBatch = async (targetIds?: string[]) => {
    const chosenIds = targetIds && targetIds.length > 0 ? targetIds : selectedUserIds;
    const targetUsers =
      chosenIds.length > 0
        ? users.filter((u) => chosenIds.includes(u.id))
        : filteredDirectoryUsers.filter((u) => !u.isArchived);
    if (targetUsers.length === 0) {
      toast.info('Select users or ensure active users are visible to generate A4 ID Cards.');
      return;
    }
    const res = await downloadOrPrintA4IdCards(targetUsers, classes, {
      classes,
      printedByName: authUser?.name,
      printedByRole: authUser?.role,
    });
    if (res.mode === 'python_pdf') {
      toast.success(`Downloaded Python A4 ID Cards PDF (${res.count} cards).`);
    } else if (res.mode === 'print_preview') {
      toast.success(`Opened A4 ID Cards Print Preview (${res.count} cards).`);
    } else if (res.mode === 'popup_blocked') {
      toast.error('Pop-up blocked. Please allow pop-ups or start Python PDF server for A4 ID cards.');
    }
  };

  const handleBulkActivateOrDeactivate = async (userIds: string[], nextStatus: 'active' | 'inactive') => {
    let updatedCount = 0;
    for (const id of userIds) {
      const target = users.find((u) => u.id === id);
      if (!target || isProtectedRootAccount(target)) continue;
      try {
        await updateUser(id, { status: nextStatus });
        updatedCount += 1;
      } catch {
        // skip individual failures safely
      }
    }
    if (updatedCount > 0) {
      await recordActivityLog({
        action: `Bulk status update (${nextStatus}) applied to ${updatedCount} user(s)`,
        user: authUser?.name || 'Administrator',
        role: authUser?.role || 'admin',
        type: 'user_management',
      });
      toast.success(`${updatedCount} user(s) marked ${nextStatus}.`);
      setSelectedUserIds([]);
      fetchUsers();
    } else {
      toast.info('No eligible users updated (Root Admin & SuperAdmin are protected).');
    }
  };

  const handleBulkArchive = async (userIds: string[]) => {
    let archivedCount = 0;
    for (const id of userIds) {
      const target = users.find((u) => u.id === id);
      if (!target || isProtectedRootAccount(target) || target.isArchived) continue;
      try {
        await archiveUserRecord(id, {
          archivedBy: authUser?.name || 'Administrator',
          archivedByRole: authUser?.role || 'admin',
          reason: 'Bulk archived via User Directory',
        });
        archivedCount += 1;
      } catch {
        // skip errors safely
      }
    }
    if (archivedCount > 0) {
      toast.success(`Archived ${archivedCount} user(s) safely (historical records preserved).`);
      setSelectedUserIds([]);
      fetchUsers();
    } else {
      toast.info('No eligible users archived.');
    }
  };

  const handleBulkExportCsv = (userIds: string[]) => {
    const chosen = users.filter((u) => userIds.includes(u.id));
    if (chosen.length === 0) return;
    const headers = ['School ID', 'Reg No', 'Name', 'Role', 'Call Phone', 'WhatsApp', 'Email', 'Status'];
    const escapeCsv = (val?: string) => `"${String(val || '').replace(/"/g, '""')}"`;
    const rows = chosen.map((u) =>
      [
        u.schoolId,
        u.regNo || '',
        u.name,
        u.role,
        formatPkPhone(u.phone),
        formatPkPhone(u.whatsappPhone || u.phone),
        u.email || '',
        u.isArchived ? 'archived' : u.status,
      ]
        .map(escapeCsv)
        .join(',')
    );
    const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bls_selected_users_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast.success(`Exported ${chosen.length} user(s) to CSV.`);
  };

  const handleSoftArchiveSingle = async (targetUser: User) => {
    try {
      await archiveUserRecord(targetUser.id, {
        archivedBy: authUser?.name || 'Administrator',
        archivedByRole: authUser?.role || 'admin',
        reason: 'Archived from User Directory',
      });
      toast.success(`"${targetUser.name}" moved to Archived Trash (ledgers preserved).`);
      fetchUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to archive user');
    }
  };

  const handleRestoreArchivedSingle = async (targetUser: User) => {
    try {
      await restoreArchivedUser(
        targetUser.id,
        authUser?.name || 'Administrator',
        authUser?.role || 'admin'
      );
      toast.success(`Restored "${targetUser.name}" to Active directory.`);
      fetchUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to restore user');
    }
  };

  const toggleClassExpand = (classId: string) => {
    setExpandedClasses((prev) => ({
      ...prev,
      [classId]: !prev[classId],
    }));
  };

  const handleOpenAdmissionWizard = (defaultClassId = '') => {
    const quota = checkTenantQuota('students');
    if (!quota.allowed) {
      toast.error(
        `Student enrollment quota reached (${quota.current}/${quota.max}) on your current SaaS plan. Upgrade plan or contact SuperAdmin.`
      );
      return;
    }
    setAdmissionDefaultClassId(defaultClassId);
    setIsAdmissionWizardOpen(true);
  };

  const handleOpenModal = (user?: User, defaultRole: UserRole = 'teacher', defaultClassId: string = '') => {
    if (!user && (defaultRole === 'student' || defaultRole === 'teacher')) {
      const kind = defaultRole === 'student' ? 'students' : 'teachers';
      const quota = checkTenantQuota(kind);
      if (!quota.allowed) {
        toast.error(
          `${defaultRole === 'student' ? 'Student' : 'Teacher'} quota reached (${quota.current}/${quota.max}) on your current SaaS plan.`
        );
        return;
      }
    }
    if (user) {
      setEditingUser(user);
      setFormData({
        ...user,
        phone: formatPkPhone(user.phone),
        whatsappPhone: formatPkPhone(user.whatsappPhone || user.phone),
        regNo: user.regNo || '',
        parentAccessPassword: user.parentAccessPassword || '',
        status: user.status || 'active',
        password: '',
      });
    } else {
      setEditingUser(null);
      const defaultClassObj = defaultClassId
        ? classes.find((c) => c.id === defaultClassId)
        : undefined;
      setFormData({
        name: '',
        role: defaultRole,
        email: '',
        phone: '',
        whatsappPhone: '',
        address: '',
        classId: defaultClassId,
        regNo: defaultRole === 'student' ? generateNextRegNo(users, defaultClassObj?.name) : '',
        parentAccessPassword:
          defaultRole === 'student' || defaultRole === 'parent'
            ? generateParentAccessPassword()
            : '',
        monthlyFee: defaultRole === 'student' ? defaultClassObj?.defaultMonthlyFee : undefined,
        studentIds: [],
        subjects: [],
        status: 'active',
        password: ''
      });
    }
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setIsSubmitting(true);
      const normalizedPhone = formatPkPhone(formData.phone);
      const resolvedWhatsapp = formatPkPhone(formData.whatsappPhone) || normalizedPhone;
      if (editingUser) {
        await updateUserWithRelations(editingUser.id, {
          name: formData.name?.trim() || '',
          subjects: formData.subjects,
          newClassId: formData.classId,
          oldClassId: editingUser.classId,
          studentIds: formData.studentIds,
          email: formData.email?.trim(),
          phone: normalizedPhone,
          whatsappPhone: resolvedWhatsapp,
          status: formData.status,
          regNo: editingUser.role === 'student' ? formData.regNo?.trim() : undefined,
          parentAccessPassword:
            editingUser.role === 'student' || editingUser.role === 'parent'
              ? formData.parentAccessPassword
              : undefined,
          password:
            editingUser.role === 'parent' && formData.parentAccessPassword?.trim()
              ? formData.parentAccessPassword.trim()
              : undefined,
          address: formData.address,
          fatherName: formData.fatherName,
          fatherCnic: formData.fatherCnic,
          bFormNumber: formData.bFormNumber,
          discountType: formData.discountType,
          monthlyFee: formData.monthlyFee,
          documents: formData.documents,
          designation: formData.designation,
          cnic: formData.cnic,
          qualification: formData.qualification,
          monthlySalary: formData.monthlySalary,
        });
        toast.success('User updated successfully');
        setIsModalOpen(false);
        fetchUsers();
      } else {
        const targetRole = formData.role || 'student';
        if (targetRole === 'student' || targetRole === 'teacher') {
          const kind = targetRole === 'student' ? 'students' : 'teachers';
          const quota = checkTenantQuota(kind);
          if (!quota.allowed) {
            toast.error(
              `${targetRole === 'student' ? 'Student' : 'Teacher'} quota reached (${quota.current}/${quota.max}) on your current SaaS plan.`
            );
            setIsSubmitting(false);
            return;
          }
        }
        const customPass = formData.password?.trim() || 'welcome123';
        const resolvedParentPass =
          targetRole === 'student' || targetRole === 'parent'
            ? formData.parentAccessPassword?.trim() || generateParentAccessPassword()
            : undefined;
        const selectedClsName = formData.classId
          ? classes.find((c) => c.id === formData.classId)?.name
          : undefined;
        const resolvedRegNo =
          targetRole === 'student'
            ? formData.regNo?.trim() || generateNextRegNo(users, selectedClsName)
            : undefined;

        const saved = await createUserWithRelations({
          name: formData.name?.trim() || '',
          role: formData.role || 'student',
          password:
            formData.role === 'parent' && resolvedParentPass ? resolvedParentPass : customPass,
          classId: formData.classId,
          studentIds: formData.studentIds,
          subjects: formData.subjects,
          email: formData.email?.trim(),
          phone: normalizedPhone,
          whatsappPhone: resolvedWhatsapp,
          regNo: resolvedRegNo,
          parentAccessPassword: resolvedParentPass,
          address: formData.address,
          fatherName: formData.fatherName,
          fatherCnic: formData.fatherCnic,
          bFormNumber: formData.bFormNumber,
          discountType: formData.discountType,
          monthlyFee: formData.monthlyFee,
          documents: formData.documents,
          designation: formData.designation,
          cnic: formData.cnic,
          qualification: formData.qualification,
          monthlySalary: formData.monthlySalary,
        });

        setIsModalOpen(false);
        fetchUsers();
        toast.success(`User ${saved.name} created! Generating access pass...`);

        // Automatically launch the Digital Welcome Pass with signed QR & Token!
        const slipPass =
          formData.role === 'parent' && resolvedParentPass
            ? resolvedParentPass
            : customPass;
        await handleOpenSlip(saved, slipPass);
      }
    } catch (error) {
      const err = error as Error;
      toast.error(`Failed to save user: ${err?.message || 'Error occurred.'}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const requestDelete = (targetUser: User) => {
    if (targetUser.role === 'admin' || targetUser.schoolId === 'ADM001' || targetUser.id === 'user-root-admin') {
      toast.error('Immutable Account Protection', {
        description: 'The Institutional Root Admin (ADM001) cannot be deleted under any circumstances.',
      });
      return;
    }
    setDeleteTarget(targetUser);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await deleteUserWithRelations(deleteTarget.id);
      toast.success(`User "${deleteTarget.name}" deleted successfully`);
      setDeleteTarget(null);
      fetchUsers();
    } catch {
      toast.error('Failed to delete user');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleToggleStatus = async (user: User) => {
    try {
      const newStatus = user.status === 'active' ? 'inactive' : 'active';
      const { updateUser } = await import('@/lib/api');
      await updateUser(user.id, { status: newStatus });
      toast.success(`User marked as ${newStatus}`);
      fetchUsers();
    } catch (error) {
      toast.error('Failed to update user status');
    }
  };

  // Student specific Columns
  const studentColumns: Column<User>[] = [
    {
      header: 'Select',
      className: 'w-10 text-center',
      cell: (student) => (
        <div onClick={(e) => e.stopPropagation()} className="flex items-center justify-center">
          <input
            type="checkbox"
            checked={selectedUserIds.includes(student.id)}
            onChange={() => toggleSelectUser(student.id)}
            aria-label={`Select ${student.name}`}
            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
          />
        </div>
      ),
    },
    {
      header: 'Student Name',
      accessorKey: 'name',
      sortable: true,
      className: 'min-w-[180px]',
      cell: (student) => (
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 flex items-center justify-center font-bold text-xs border border-blue-100 dark:border-blue-800 shrink-0">
            {student.name.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{student.name}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400 font-mono mt-0.5">
              {student.regNo && (
                <span className="px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold">
                  {student.regNo}
                </span>
              )}
              <span>{student.schoolId}</span>
            </div>
          </div>
        </div>
      ),
    },
    {
      header: 'Contact / Parent Info',
      accessorKey: 'email',
      className: 'min-w-[175px]',
      cell: (student) => (
        <div className="space-y-0.5">
          <div className="text-xs text-slate-700 dark:text-slate-200 font-medium break-all">{student.email || '—'}</div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-end md:justify-start gap-x-2 gap-y-0.5">
            <span>Call: <span className="font-mono">{formatPkPhone(student.phone) || '—'}</span></span>
            {formatPkPhone(student.whatsappPhone) && formatPkPhone(student.whatsappPhone) !== formatPkPhone(student.phone) && (
              <span className="text-emerald-600 dark:text-emerald-400">
                WA: <span className="font-mono">{formatPkPhone(student.whatsappPhone)}</span>
              </span>
            )}
          </div>
          {student.parentAccessPassword && (
            <div className="text-[10px] font-mono font-bold text-blue-600 dark:text-blue-400">
              Parent Key: {maskCredentialSecret(student.parentAccessPassword)}
            </div>
          )}
        </div>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      sortable: true,
      className: 'md:whitespace-nowrap',
      cell: (student) => (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleToggleStatus(student);
          }}
          className={cn(
            'inline-flex items-center gap-1.5 px-3 min-h-[44px] py-1.5 text-[11px] font-semibold rounded-lg border transition-colors md:whitespace-nowrap',
            student.status === 'active'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
              : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/50'
          )}
        >
          {student.status === 'active' ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          ) : (
            <XCircle className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
          )}
          <span>{student.status === 'active' ? 'Active' : 'Inactive'}</span>
        </button>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right md:whitespace-nowrap',
      cell: (student) => (
        <div onClick={(e) => e.stopPropagation()} className="flex flex-wrap items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setProfileDrawerUser(student)}
            className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Open 360° Student Profile"
          >
            <Eye className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleOpenSlip(student)}
            className="h-11 min-h-[44px] px-3 rounded-lg text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-xs font-bold flex items-center gap-1 whitespace-nowrap"
            title="Generate & Share Access Pass / QR"
          >
            <QrCode className="h-4 w-4 shrink-0" />
            <span>Pass / QR</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleOpenSlc(student)}
            className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
            title="Exit Settlement & School Leaving Certificate (SLC)"
          >
            <Award className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleOpenModal(student)}
            className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Edit Student"
          >
            <Edit2 className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleSoftArchiveSingle(student)}
            className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40"
            title="Soft Archive Student (Preserves Fees & Attendance)"
          >
            <Archive className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => requestDelete(student)}
            className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Student"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  // Universal Columns for All / Staff Tabs
  const universalColumns: Column<User>[] = [
    {
      header: 'Select',
      className: 'w-10 text-center',
      cell: (user) => (
        <div onClick={(e) => e.stopPropagation()} className="flex items-center justify-center">
          <input
            type="checkbox"
            checked={selectedUserIds.includes(user.id)}
            onChange={() => toggleSelectUser(user.id)}
            aria-label={`Select ${user.name}`}
            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
          />
        </div>
      ),
    },
    {
      header: 'Member Name',
      accessorKey: 'name',
      sortable: true,
      className: 'min-w-[180px]',
      cell: (user) => (
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 flex items-center justify-center font-bold text-xs border border-indigo-100 dark:border-indigo-800 shrink-0">
            {user.name.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{user.name}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400 font-mono mt-0.5">
              {user.role === 'student' && user.regNo && (
                <span className="px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold">
                  {user.regNo}
                </span>
              )}
              <span>{user.schoolId}</span>
            </div>
          </div>
        </div>
      ),
    },
    {
      header: 'Role & Assignment',
      accessorKey: 'role',
      sortable: true,
      className: 'min-w-[130px]',
      cell: (user) => {
        const cls = user.classId ? classes.find((c) => c.id === user.classId) : null;
        return (
          <div className="space-y-1 flex flex-col items-end md:items-start">
            <span
              className={cn(
                'px-2 py-0.5 text-[10px] font-semibold rounded-md border capitalize inline-block',
                user.role === 'admin' && 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-900/20 dark:text-purple-300 dark:border-purple-800',
                user.role === 'principal' && 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-800',
                user.role === 'teacher' && 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-300 dark:border-emerald-800',
                user.role === 'student' && 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/20 dark:text-blue-300 dark:border-blue-800',
                user.role === 'accountant' && 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-900/20 dark:text-teal-300 dark:border-teal-800',
                user.role === 'parent' && 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
              )}
            >
              {user.role}
            </span>
            {cls && (
              <p className="text-[11px] text-slate-500 font-medium">
                {cls.name} ({cls.section})
              </p>
            )}
            {user.role === 'teacher' && user.subjects && user.subjects.length > 0 && (
              <p className="text-[10px] text-slate-400">
                Subjects: {user.subjects.join(', ')}
              </p>
            )}
          </div>
        );
      },
    },
    {
      header: 'Contact Info',
      accessorKey: 'email',
      className: 'min-w-[175px]',
      cell: (user) => (
        <div className="space-y-0.5">
          <div className="text-xs text-slate-700 dark:text-slate-200 font-medium break-all">{user.email || '—'}</div>
          <div className="text-[11px] text-slate-400 flex flex-wrap items-center justify-end md:justify-start gap-x-2 gap-y-0.5">
            <span>Call: <span className="font-mono">{formatPkPhone(user.phone) || '—'}</span></span>
            {formatPkPhone(user.whatsappPhone) && formatPkPhone(user.whatsappPhone) !== formatPkPhone(user.phone) && (
              <span className="text-emerald-600 dark:text-emerald-400">
                WA: <span className="font-mono">{formatPkPhone(user.whatsappPhone)}</span>
              </span>
            )}
            {user.pin && (
              <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-mono text-[10px] font-bold">
                PIN: {maskCredentialSecret(user.pin)}
              </span>
            )}
            {user.parentAccessPassword && (
              <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-mono text-[10px] font-bold">
                Key: {maskCredentialSecret(user.parentAccessPassword)}
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      sortable: true,
      className: 'md:whitespace-nowrap',
      cell: (user) => (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void handleToggleStatus(user);
          }}
          className={cn(
            'inline-flex items-center gap-1.5 px-3 min-h-[44px] py-1.5 text-xs font-semibold rounded-lg border transition-colors md:whitespace-nowrap',
            user.status === 'active'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
              : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800 hover:bg-rose-100 dark:hover:bg-rose-900/50'
          )}
        >
          {user.status === 'active' ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          ) : (
            <XCircle className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
          )}
          <span>{user.status === 'active' ? 'Active' : 'Inactive'}</span>
        </button>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right md:whitespace-nowrap',
      cell: (user) => {
        const isRootMaster =
          user.id === 'user-root-admin' ||
          user.schoolId === 'ADM001' ||
          user.email?.trim().toLowerCase() === 'admin@blsschool.edu.pk';
        return (
          <div onClick={(e) => e.stopPropagation()} className="flex flex-wrap items-center justify-end gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setProfileDrawerUser(user)}
              className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Open 360° Profile Drawer"
            >
              <Eye className="h-4 w-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => handleOpenSlip(user)}
              className="h-11 min-h-[44px] px-3 rounded-lg text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-xs font-bold flex items-center gap-1 whitespace-nowrap"
              title="Generate & Share Access Pass / QR"
            >
              <QrCode className="h-4 w-4 shrink-0" />
              <span>Pass / QR</span>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSecurityModalUser(user)}
              className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-950/40"
              title="Permissions, Credential Reset & Force Logout"
            >
              <Shield className="h-4 w-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setUserToShareCredentials(user);
                setIsQuickPinModalOpen(true);
              }}
              className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
              title="Send PIN / Login Access"
            >
              <Send className="h-4 w-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => handleOpenModal(user)}
              className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Edit User"
            >
              <Edit2 className="h-4 w-4" />
            </Button>
            {isRootMaster ? (
              <span
                className="px-2 py-1 rounded text-[10px] font-bold uppercase bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 border border-purple-200 dark:border-purple-800 cursor-not-allowed whitespace-nowrap"
                title="Root Administrator account is immutable and protected."
              >
                🔒 Root Master
              </span>
            ) : user.isArchived ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => handleRestoreArchivedSingle(user)}
                className="h-11 min-h-[44px] px-3 rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-xs font-bold flex items-center gap-1 whitespace-nowrap"
                title="Restore Archived User"
              >
                <ArchiveRestore className="h-4 w-4 shrink-0" />
                <span>Restore</span>
              </Button>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => handleSoftArchiveSingle(user)}
                  className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40"
                  title="Soft Archive User"
                >
                  <Archive className="h-4 w-4" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => requestDelete(user)}
                  className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  title="Delete User"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </>
            )}
          </div>
        );
      },
    },
  ];

  const students = useMemo(() => users.filter((u) => u.role === 'student' && !u.isArchived), [users]);
  const teachers = useMemo(() => users.filter((u) => u.role === 'teacher' && !u.isArchived), [users]);
  const staff = useMemo(
    () => users.filter((u) => ['admin', 'principal', 'accountant'].includes(u.role) && !u.isArchived),
    [users]
  );
  const parents = useMemo(() => users.filter((u) => u.role === 'parent' && !u.isArchived), [users]);
  const archivedUsers = useMemo(() => users.filter((u) => Boolean(u.isArchived)), [users]);
  const filteredDirectoryUsers = useMemo(
    () => filterDirectoryUsers(users, directoryFilters),
    [users, directoryFilters]
  );
  const filteredActiveStudents = useMemo(
    () => filteredDirectoryUsers.filter((u) => u.role === 'student' && !u.isArchived),
    [filteredDirectoryUsers]
  );
  const filteredArchivedUsers = useMemo(
    () => filteredDirectoryUsers.filter((u) => Boolean(u.isArchived)),
    [filteredDirectoryUsers]
  );
  const hasActiveDirectoryFilter = useMemo(
    () =>
      directoryFilters.searchQuery.trim() !== '' ||
      directoryFilters.roleFilter !== 'all' ||
      directoryFilters.statusFilter !== 'all' ||
      directoryFilters.quickFlag !== 'all' ||
      directoryFilters.classFilter !== 'all',
    [directoryFilters]
  );
  const visibleClassesByFilter = useMemo(() => {
    if (directoryFilters.classFilter === 'unassigned') return [];
    const scopedClasses =
      directoryFilters.classFilter === 'all'
        ? classes
        : classes.filter((c) => c.id === directoryFilters.classFilter);
    if (!hasActiveDirectoryFilter) return scopedClasses;
    return scopedClasses.filter((cls) =>
      filteredActiveStudents.some((s) => s.classId === cls.id)
    );
  }, [classes, directoryFilters.classFilter, hasActiveDirectoryFilter, filteredActiveStudents]);
  const visibleUnassignedStudents = useMemo(() => {
    if (directoryFilters.classFilter !== 'all' && directoryFilters.classFilter !== 'unassigned') {
      return [];
    }
    return filteredActiveStudents.filter((s) => !s.classId);
  }, [directoryFilters.classFilter, filteredActiveStudents]);
  const studentQuota = checkTenantQuota('students');
  const teacherQuota = checkTenantQuota('teachers');
  const usageMetrics = getTenantUsageMetrics();

  if (isLoading) {
    return (
      <div className="space-y-6 pb-12">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="flex gap-2 overflow-hidden">
          {[1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-11 w-36 rounded-xl shrink-0" />
          ))}
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
          <TableSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              {usageMetrics.tier.name}
            </span>
            <span
              className={cn(
                'px-2.5 py-0.5 rounded-md text-[11px] font-semibold border',
                studentQuota.allowed
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                  : 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200 dark:border-rose-800'
              )}
            >
              Students: {studentQuota.current}/{studentQuota.max}
            </span>
            <span
              className={cn(
                'px-2.5 py-0.5 rounded-md text-[11px] font-semibold border',
                teacherQuota.allowed
                  ? 'bg-slate-50 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  : 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200 dark:border-rose-800'
              )}
            >
              Teachers: {teacherQuota.current}/{teacherQuota.max}
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            User Accounts &amp; Directory
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm">
            BLS Admission Wizard, 4-Digit PIN Account Generator, class rosters &amp; staff directory.
          </p>
        </div>
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-stretch sm:items-center gap-2 w-full lg:w-auto shrink-0">
          <Button
            onClick={() => handleOpenAdmissionWizard('')}
            className="col-span-2 sm:w-auto min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 text-center leading-snug"
          >
            <GraduationCap className="h-4 w-4 shrink-0" /> <span>BLS Student Admission</span>
          </Button>
          <Button
            variant="outline"
            onClick={() => setIsBulkImportOpen(true)}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl border-emerald-200 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300 text-xs font-semibold flex items-center justify-center gap-2 text-center leading-snug"
          >
            <Upload className="h-4 w-4 shrink-0" /> <span>Bulk CSV Import</span>
          </Button>
          <Button
            variant="outline"
            onClick={() => void handlePrintIdCardsBatch()}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl border-slate-200 text-slate-700 dark:border-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 text-center leading-snug"
          >
            <IdCard className="h-4 w-4 shrink-0" />
            <span>
              A4 ID Cards{selectedUserIds.length > 0 ? ` (${selectedUserIds.length})` : ''}
            </span>
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setUserToShareCredentials(null);
              setIsQuickPinModalOpen(true);
            }}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl border-indigo-200 text-indigo-700 dark:border-indigo-800 dark:text-indigo-300 text-xs font-semibold flex items-center justify-center gap-2 text-center leading-snug"
          >
            <KeyRound className="h-4 w-4 shrink-0" /> <span>Quick PIN Account</span>
          </Button>
          <Button
            onClick={() => handleOpenModal()}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 text-center leading-snug"
          >
            <UserPlus className="h-4 w-4 shrink-0" /> <span>Add User Account</span>
          </Button>
        </div>
      </div>

      {/* Directory Section Navigation Tabs (Scrollable on mobile, wrapping on md+) */}
      <div className="relative">
        <div className="flex flex-nowrap md:flex-wrap overflow-x-auto md:overflow-visible scroll-touch gap-2 border-b border-slate-200 dark:border-slate-800 pb-3 pr-8 md:pr-0 no-scrollbar">
          <button
            onClick={() => handleTabChange('by_class')}
            className={cn(
              'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border whitespace-nowrap shrink-0',
              activeTab === 'by_class'
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <GraduationCap className="h-4 w-4 shrink-0" />
            <span>Students by Class ({students.length})</span>
          </button>

          <button
            onClick={() => handleTabChange('all')}
            className={cn(
              'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border whitespace-nowrap shrink-0',
              activeTab === 'all'
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <Users className="h-4 w-4 shrink-0" />
            <span>All Users Directory ({users.length})</span>
          </button>

          <button
            onClick={() => handleTabChange('teachers')}
            className={cn(
              'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border whitespace-nowrap shrink-0',
              activeTab === 'teachers'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <Sparkles className="h-4 w-4 shrink-0" />
            <span>Teaching Faculty ({teachers.length})</span>
          </button>

          <button
            onClick={() => handleTabChange('staff')}
            className={cn(
              'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border whitespace-nowrap shrink-0',
              activeTab === 'staff'
                ? 'bg-purple-600 text-white border-purple-600 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>Management &amp; Staff ({staff.length})</span>
          </button>

          <button
            onClick={() => handleTabChange('parents')}
            className={cn(
              'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border whitespace-nowrap shrink-0',
              activeTab === 'parents'
                ? 'bg-slate-800 text-white border-slate-800 dark:bg-slate-700 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <Users className="h-4 w-4 shrink-0" />
            <span>Parents &amp; Guardians ({parents.length})</span>
          </button>

          <button
            onClick={() => handleTabChange('archived')}
            className={cn(
              'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border whitespace-nowrap shrink-0',
              activeTab === 'archived'
                ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <Archive className="h-4 w-4 shrink-0" />
            <span>Archived Trash ({archivedUsers.length})</span>
          </button>

          <button
            onClick={() => handleTabChange('approvals')}
            className={cn(
              'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border whitespace-nowrap shrink-0',
              activeTab === 'approvals'
                ? 'bg-rose-600 text-white border-rose-600 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800'
            )}
          >
            <ClipboardCheck className="h-4 w-4 shrink-0" />
            <span>
              Approvals Queue{pendingApprovalCount > 0 ? ` (${pendingApprovalCount})` : ''}
            </span>
          </button>
        </div>
        <div className="pointer-events-none absolute right-0 top-0 bottom-3 w-8 bg-gradient-to-l from-slate-50 dark:from-slate-950 to-transparent md:hidden" />
      </div>

      {activeTab !== 'approvals' && (
        <UserBulkToolbar
          users={users}
          classes={classes}
          filters={directoryFilters}
          onFiltersChange={setDirectoryFilters}
          selectedUserIds={selectedUserIds}
          onPrintIdCards={(ids) => void handlePrintIdCardsBatch(ids)}
          onBulkActivate={(ids) => void handleBulkActivateOrDeactivate(ids, 'active')}
          onBulkDeactivate={(ids) => void handleBulkActivateOrDeactivate(ids, 'inactive')}
          onBulkArchive={(ids) => void handleBulkArchive(ids)}
          onBulkWhatsAppPass={(ids) => {
            const selectedList = users.filter((u) => ids.includes(u.id));
            if (selectedList.length === 0) return;
            if (selectedList.length > 1) {
              toast.info(
                `Opening credential pass for ${selectedList[0].name} (1 of ${selectedList.length} selected — WhatsApp credential passes open 1-by-1).`
              );
            }
            setUserToShareCredentials(selectedList[0]);
            setIsQuickPinModalOpen(true);
          }}
          onExportCsv={handleBulkExportCsv}
          onClearSelection={() => setSelectedUserIds([])}
        />
      )}

      {/* ── TAB 1: STUDENTS ORGANIZED BY CLASS SECTIONS ── */}
      {activeTab === 'by_class' && (
        <div className="space-y-6">
          {classes.length === 0 ? (
            <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
              <FolderOpen className="h-10 w-10 text-slate-400 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">No classes created yet</p>
              <p className="text-xs text-slate-400 mt-1">Please create classes in the Class Management module first.</p>
            </div>
          ) : visibleClassesByFilter.length === 0 && visibleUnassignedStudents.length === 0 ? (
            <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
              <FolderOpen className="h-10 w-10 text-slate-400 mx-auto" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                No active students match the current filters
              </p>
              <p className="text-xs text-slate-400">
                Try clearing your search, class filter, or audit flags to view class rosters.
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDirectoryFilters(DEFAULT_DIRECTORY_FILTERS)}
                className="min-h-[44px] rounded-xl px-4 text-xs font-semibold"
              >
                Reset Filters
              </Button>
            </div>
          ) : (
            visibleClassesByFilter.map((cls) => {
              const classStudents = filteredActiveStudents.filter((s) => s.classId === cls.id);
              const isExpanded = expandedClasses[cls.id] ?? true;

              return (
                <div
                  key={cls.id}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden"
                >
                  {/* Class Section Header */}
                  <div
                    onClick={() => toggleClassExpand(cls.id)}
                    className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 cursor-pointer select-none bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100/70 dark:hover:bg-slate-800/70 transition-colors border-b border-slate-200 dark:border-slate-800"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="h-10 w-10 rounded-xl bg-blue-600 text-white flex items-center justify-center font-extrabold text-sm shadow-sm shrink-0">
                        {cls.name.charAt(0)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-base font-bold text-slate-900 dark:text-white tracking-tight truncate">
                            {cls.name} <span className="text-slate-400 font-normal">({cls.section})</span>
                          </h2>
                          <span className="px-2.5 py-0.5 bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-xs font-semibold rounded-md border border-blue-200 dark:border-blue-800 shrink-0 whitespace-nowrap">
                            {classStudents.length} Students
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Capacity: {classStudents.length} / {cls.maxStudents || 40} students enrolled
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenAdmissionWizard(cls.id);
                        }}
                        className="min-h-[44px] h-auto py-2 px-3 rounded-lg text-xs font-semibold border-slate-200 dark:border-slate-700 whitespace-normal text-center leading-tight"
                      >
                        <UserPlus className="h-3.5 w-3.5 mr-1 text-blue-600 dark:text-blue-400 shrink-0" /> Add Student to {cls.name}
                      </Button>
                      <div className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 shrink-0">
                        {isExpanded ? <ChevronDown className="h-5 w-5" /> : <ChevronRight className="h-5 w-5" />}
                      </div>
                    </div>
                  </div>

                  {/* Class Students Table */}
                  {isExpanded && (
                    <div className="p-2.5 sm:p-4">
                      {classStudents.length === 0 ? (
                        <div className="text-center py-8 text-slate-400 text-xs">
                          No students enrolled in {cls.name} yet. Click "Add Student to {cls.name}" to register.
                        </div>
                      ) : (
                        <DataTable
                          data={classStudents}
                          columns={studentColumns}
                          searchPlaceholder={`Search ${cls.name} students...`}
                          searchKeys={['name', 'regNo', 'email', 'phone', 'whatsappPhone', 'schoolId']}
                          exportFilename={`students_${cls.name.toLowerCase().replace(/\s+/g, '_')}`}
                          pageSize={8}
                          onRowClick={(stu) => setProfileDrawerUser(stu)}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {/* Unassigned Students Section (If Any) */}
          {visibleUnassignedStudents.length > 0 && (
            <div className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/50 rounded-2xl shadow-sm overflow-hidden">
              <div
                onClick={() => toggleClassExpand('unassigned')}
                className="p-4 sm:p-5 flex items-center justify-between gap-3 cursor-pointer select-none bg-amber-50/50 dark:bg-amber-950/20 border-b border-amber-200 dark:border-amber-900/50"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="h-10 w-10 rounded-xl bg-amber-500 text-white flex items-center justify-center font-extrabold text-sm shrink-0">
                    ?
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-bold text-slate-900 dark:text-white tracking-tight truncate">
                      Unassigned Students
                    </h2>
                    <p className="text-xs text-amber-700 dark:text-amber-400 mt-0.5">
                      {visibleUnassignedStudents.length} students without an assigned class
                    </p>
                  </div>
                </div>
                <div className="p-1 text-slate-400 shrink-0">
                  {expandedClasses['unassigned'] ? <ChevronDown className="h-5 w-5" /> : <ChevronRight className="h-5 w-5" />}
                </div>
              </div>

              {expandedClasses['unassigned'] && (
                <div className="p-2.5 sm:p-4">
                  <DataTable
                    data={visibleUnassignedStudents}
                    columns={studentColumns}
                    searchPlaceholder="Search unassigned students..."
                    exportFilename="unassigned_students"
                    pageSize={8}
                    onRowClick={(stu) => setProfileDrawerUser(stu)}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── TAB 2: MASTER DIRECTORY (ALL USERS) ── */}
      {activeTab === 'all' && (
        <DataTable
          data={filteredDirectoryUsers}
          columns={universalColumns}
          hideToolbar
          exportFilename="all_school_users"
          pageSize={12}
          onRowClick={(u) => setProfileDrawerUser(u)}
        />
      )}

      {/* ── TAB 3: TEACHING FACULTY ── */}
      {activeTab === 'teachers' && (
        <DataTable
          data={filteredDirectoryUsers.filter((u) => u.role === 'teacher' && !u.isArchived)}
          columns={universalColumns}
          hideToolbar
          exportFilename="teaching_faculty"
          pageSize={10}
          onRowClick={(u) => setProfileDrawerUser(u)}
        />
      )}

      {/* ── TAB 4: MANAGEMENT & STAFF ── */}
      {activeTab === 'staff' && (
        <DataTable
          data={filteredDirectoryUsers.filter((u) => ['admin', 'principal', 'accountant'].includes(u.role) && !u.isArchived)}
          columns={universalColumns}
          hideToolbar
          exportFilename="management_staff"
          pageSize={10}
          onRowClick={(u) => setProfileDrawerUser(u)}
        />
      )}

      {/* ── TAB 5: PARENTS & GUARDIANS ── */}
      {activeTab === 'parents' && (
        <DataTable
          data={filteredDirectoryUsers.filter((u) => u.role === 'parent' && !u.isArchived)}
          columns={universalColumns}
          hideToolbar
          exportFilename="parents_directory"
          pageSize={10}
          onRowClick={(u) => setProfileDrawerUser(u)}
        />
      )}

      {/* ── TAB 6: SOFT-ARCHIVED USERS (RESTORE WITHOUT DATA LOSS) ── */}
      {activeTab === 'archived' && (
        <DataTable
          data={filteredArchivedUsers}
          columns={universalColumns}
          hideToolbar
          exportFilename="archived_users"
          pageSize={10}
          onRowClick={(u) => setProfileDrawerUser(u)}
          emptyState={
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No archived users in trash. Archived members retain all historical fee vouchers and attendance logs.
            </div>
          }
        />
      )}

      {/* ── TAB 7: MAKER-CHECKER APPROVALS QUEUE ── */}
      {activeTab === 'approvals' && (
        <ApprovalQueuePanel
          currentUser={authUser}
          tenantId={authUser?.tenantId}
          onApprovedAction={() => {
            refreshApprovalBadge();
            fetchUsers();
          }}
        />
      )}

      {/* Accessible Creation & Edit Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingUser ? 'Edit User Details' : 'Create New User Account'}
        subtitle="Fill in the member details and permissions below."
        maxWidth="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Full Name *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. Ali Ahmed"
                value={formData.name || ''}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Role *
              </label>
              <select
                disabled={!!editingUser}
                value={formData.role}
                onChange={(e) => {
                  const nextRole = e.target.value as UserRole;
                  setFormData((prev) => ({
                    ...prev,
                    role: nextRole,
                    classId: '',
                    subjects: [],
                    regNo: nextRole === 'student' ? prev.regNo : '',
                    parentAccessPassword:
                      nextRole === 'student' || nextRole === 'parent'
                        ? prev.parentAccessPassword
                        : '',
                  }));
                }}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              >
                {(editingUser
                  ? ROLES
                  : ROLES.filter((r) => r !== 'admin' && r !== 'parent' && r !== 'student')
                ).map((r) => (
                  <option key={r} value={r} className="capitalize">
                    {r.charAt(0).toUpperCase() + r.slice(1)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                {formData.role === 'student' ? 'Email Address (Optional)' : 'Email Address *'}
              </label>
              <input
                required={formData.role !== 'student'}
                type="email"
                placeholder="e.g. user@blsschool.edu.pk"
                value={formData.email || ''}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {editingUser && (
              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Account Status
                </label>
                <select
                  value={formData.status || 'active'}
                  onChange={(e) =>
                    setFormData({ ...formData, status: e.target.value as 'active' | 'inactive' })
                  }
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </div>
            )}

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                <Phone className="h-3 w-3 text-slate-500" />
                Call Phone Number
              </label>
              <input
                type="tel"
                inputMode="tel"
                placeholder="+923001234567"
                value={formData.phone || ''}
                onChange={(e) => setFormData({ ...formData, phone: formatPkPhoneInput(e.target.value) })}
                onBlur={() => setFormData((prev) => ({ ...prev, phone: formatPkPhone(prev.phone) }))}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
                  <MessageCircle className="h-3 w-3 text-emerald-600" />
                  WhatsApp Number
                </label>
                {formData.phone && formatPkPhone(formData.whatsappPhone) !== formatPkPhone(formData.phone) && (
                  <button
                    type="button"
                    data-compact="true"
                    onClick={() => setFormData({ ...formData, whatsappPhone: formatPkPhone(formData.phone) })}
                    className="text-[10px] font-bold text-emerald-600 hover:underline"
                  >
                    Same as Call #
                  </button>
                )}
              </div>
              <input
                type="tel"
                inputMode="tel"
                placeholder="+923001234567 (same as Call # if empty)"
                value={formData.whatsappPhone || ''}
                onChange={(e) => setFormData({ ...formData, whatsappPhone: formatPkPhoneInput(e.target.value) })}
                onBlur={() => setFormData((prev) => ({ ...prev, whatsappPhone: formatPkPhone(prev.whatsappPhone) }))}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {/* Student Specific Fields */}
            {formData.role === 'student' && (
              <>
                <div>
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Registration No (RegNo)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. BLS-25-0001"
                    value={formData.regNo || ''}
                    onChange={(e) => setFormData({ ...formData, regNo: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-mono font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Parent Portal Password
                    </label>
                    <button
                      type="button"
                      data-compact="true"
                      onClick={() =>
                        setFormData({
                          ...formData,
                          parentAccessPassword: generateParentAccessPassword(),
                        })
                      }
                      className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-0.5"
                    >
                      <RefreshCw className="h-2.5 w-2.5" /> Generate
                    </button>
                  </div>
                  <input
                    type="text"
                    placeholder="e.g. BLS-7K9M"
                    value={formData.parentAccessPassword || ''}
                    onChange={(e) =>
                      setFormData({ ...formData, parentAccessPassword: e.target.value })
                    }
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-mono font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Assign Classroom *
                  </label>
                  <select
                    value={formData.classId || ''}
                    onChange={(e) => {
                      const nextClassId = e.target.value;
                      const nextClassObj = classes.find((c) => c.id === nextClassId);
                      setFormData({
                        ...formData,
                        classId: nextClassId,
                        regNo:
                          !editingUser && nextClassId
                            ? generateNextRegNo(users, nextClassObj?.name)
                            : formData.regNo,
                        monthlyFee:
                          !editingUser && nextClassObj?.defaultMonthlyFee !== undefined
                            ? nextClassObj.defaultMonthlyFee
                            : formData.monthlyFee,
                      });
                    }}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="">-- Select Class --</option>
                    {classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.section})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Father / Guardian Name
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Muhammad Tariq"
                    value={formData.fatherName || ''}
                    onChange={(e) => setFormData({ ...formData, fatherName: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Father CNIC (13-digit)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 38302-1234567-1"
                    value={formData.fatherCnic || ''}
                    onChange={(e) => setFormData({ ...formData, fatherCnic: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Student B-Form / NADRA ID
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 38302-1234567-1"
                    value={formData.bFormNumber || ''}
                    onChange={(e) => setFormData({ ...formData, bFormNumber: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Residential Address
                  </label>
                  <input
                    type="text"
                    placeholder="Mohalla / Street / Tehsil"
                    value={formData.address || ''}
                    onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Monthly Tuition Fee (Rs)
                  </label>
                  <input
                    type="number"
                    min="0"
                    placeholder="2500"
                    value={formData.monthlyFee ?? ''}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        monthlyFee: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)),
                      })
                    }
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Fee Concession Policy
                  </label>
                  <select
                    value={formData.discountType || 'None'}
                    onChange={(e) => setFormData({ ...formData, discountType: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  >
                    {DISCOUNT_POLICIES.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700">
                  <span className="text-[11px] font-bold uppercase text-slate-500 dark:text-slate-400 block mb-2">
                    Verified Admission Documents Checklist
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-700 dark:text-slate-200">
                    {[
                      { key: 'formBAttached', label: 'Form-B Attached' },
                      { key: 'fatherCnicAttached', label: 'Father CNIC Copy' },
                      { key: 'schoolCertAttached', label: 'Previous School Cert' },
                      { key: 'picsAttached', label: 'Passport Photos' },
                    ].map((doc) => (
                      <label key={doc.key} className="flex items-center gap-2 cursor-pointer min-h-[44px]">
                        <input
                          type="checkbox"
                          checked={Boolean((formData.documents as any)?.[doc.key])}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              documents: {
                                schoolCertAttached: false,
                                formBAttached: false,
                                fatherCnicAttached: false,
                                picsAttached: false,
                                ...(formData.documents || {}),
                                [doc.key]: e.target.checked,
                              },
                            })
                          }
                          className="h-4 w-4 rounded shrink-0"
                        />
                        <span>{doc.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </>
            )}

            {/* Teacher Specific Subjects & Payroll */}
            {formData.role === 'teacher' && (
              <>
                <div>
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Designation
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Senior Science Teacher"
                    value={formData.designation || ''}
                    onChange={(e) => setFormData({ ...formData, designation: e.target.value })}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Monthly Salary (Rs)
                  </label>
                  <input
                    type="number"
                    min="0"
                    placeholder="e.g. 35000"
                    value={formData.monthlySalary ?? ''}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        monthlySalary: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)),
                      })
                    }
                    className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2 block">
                    Assign Teaching Subjects
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {SUBJECTS.map((sub) => {
                      const isSelected = formData.subjects?.includes(sub);
                      return (
                        <button
                          type="button"
                          key={sub}
                          onClick={() => {
                            const subs = formData.subjects || [];
                            setFormData({
                              ...formData,
                              subjects: isSelected ? subs.filter((s) => s !== sub) : [...subs, sub],
                            });
                          }}
                          className={cn(
                            'px-3 py-2 min-h-[44px] rounded-lg text-xs font-medium border transition-colors',
                            isSelected
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                          )}
                        >
                          {sub}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {/* Parent Specific Portal Access */}
            {formData.role === 'parent' && (
              <div className="sm:col-span-2">
                <div className="flex items-center justify-between mb-1">
                  <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Parent Portal Access Password
                  </label>
                  <button
                    type="button"
                    data-compact="true"
                    onClick={() =>
                      setFormData({
                        ...formData,
                        parentAccessPassword: generateParentAccessPassword(),
                      })
                    }
                    className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-0.5"
                  >
                    <RefreshCw className="h-2.5 w-2.5" /> Generate
                  </button>
                </div>
                <input
                  type="text"
                  placeholder="e.g. BLS-7K9M"
                  value={formData.parentAccessPassword || ''}
                  onChange={(e) =>
                    setFormData({ ...formData, parentAccessPassword: e.target.value })
                  }
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-mono font-bold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            {/* Password Field (Only on Create) */}
            {!editingUser && (
              <div className="sm:col-span-2">
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Account Password
                </label>
                <input
                  type="password"
                  placeholder="Leave empty for default (welcome123)"
                  value={formData.password || ''}
                  onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}
          </div>

          <div className="pt-4 flex flex-wrap justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsModalOpen(false)}
              className="min-h-[44px] h-11 px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm whitespace-normal text-center leading-tight"
            >
              {isSubmitting ? 'Saving...' : editingUser ? 'Update Details' : 'Create Account & Generate Pass'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Delete User Confirmation Modal */}
      <AppModal
        isOpen={!!deleteTarget}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Delete User Account"
        subtitle="Confirm permanent removal of user and associated relations"
        maxWidth="sm"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <p>
                Are you sure you want to delete <span className="font-bold">{deleteTarget.name}</span>? All associated relations will be removed.
              </p>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1">
              <div className="flex justify-between gap-2">
                <span>Role:</span>
                <span className="font-bold capitalize text-slate-900 dark:text-white text-right break-words">{deleteTarget.role}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>School ID:</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white text-right break-words">{deleteTarget.schoolId || '—'}</span>
              </div>
              {deleteTarget.regNo && (
                <div className="flex justify-between gap-2">
                  <span>Reg No:</span>
                  <span className="font-mono font-bold text-slate-900 dark:text-white text-right break-words">{deleteTarget.regNo}</span>
                </div>
              )}
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                disabled={isDeleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={isDeleting}
                onClick={confirmDelete}
                className="min-h-[44px] h-11 rounded-xl px-5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
              >
                {isDeleting ? 'Deleting...' : 'Delete User'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Official Digital Welcome & Provisioning Slip Modal */}
      <UserWelcomeSlipModal
        isOpen={slipModalOpen}
        onClose={() => setSlipModalOpen(false)}
        user={slipUser}
        tokenBundle={slipToken}
        password={slipPassword}
        classNameTitle={
          slipUser?.classId
            ? classes.find((c) => c.id === slipUser.classId)?.name
            : undefined
        }
        onOpenSecurity={(target) => {
          setSlipModalOpen(false);
          setSecurityModalUser(target);
        }}
      />

      <SchoolLeavingCertificateModal
        isOpen={!!slcStudent}
        onClose={() => setSlcStudent(null)}
        student={slcStudent}
        classNameLabel={
          slcStudent?.classId
            ? (() => {
                const c = classes.find((x) => x.id === slcStudent.classId);
                return c ? `${c.name} (${c.section})` : 'Unassigned';
              })()
            : 'Unassigned'
        }
        pendingBalance={slcPendingBalance}
        exitReason="Left"
      />

      <StudentAdmissionModal
        isOpen={isAdmissionWizardOpen}
        onClose={() => setIsAdmissionWizardOpen(false)}
        classes={classes}
        existingUsers={users}
        defaultClassId={admissionDefaultClassId}
        onSuccess={() => fetchUsers()}
      />

      <QuickAccountGeneratorModal
        isOpen={isQuickPinModalOpen}
        onClose={() => {
          setIsQuickPinModalOpen(false);
          setUserToShareCredentials(null);
        }}
        classes={classes}
        existingUsers={users}
        initialUserToShare={userToShareCredentials}
        onSuccess={() => fetchUsers()}
      />

      {/* 360° Slide-Over User Profile Drawer */}
      <UserProfileDrawer
        isOpen={Boolean(profileDrawerUser)}
        onClose={() => setProfileDrawerUser(null)}
        user={profileDrawerUser}
        allUsers={users}
        classes={classes}
        onEditUser={(target) => {
          setProfileDrawerUser(null);
          handleOpenModal(target);
        }}
        onOpenPassQr={(target) => {
          setProfileDrawerUser(null);
          void handleOpenSlip(target);
        }}
        onOpenSecurity={(target) => {
          setProfileDrawerUser(null);
          setSecurityModalUser(target);
        }}
        onArchivedOrRestored={() => fetchUsers()}
      />

      {/* Bulk CSV / Excel Import Wizard */}
      <BulkUserImportModal
        isOpen={isBulkImportOpen}
        onClose={() => setIsBulkImportOpen(false)}
        existingUsers={users}
        classes={classes}
        actorName={authUser?.name || 'Administrator'}
        actorRole={authUser?.role || 'admin'}
        tenantId={authUser?.tenantId}
        onImportComplete={() => fetchUsers()}
      />

      {/* Enterprise Security, Permissions Matrix & Force Logout Modal */}
      <UserSecurityRbacModal
        isOpen={Boolean(securityModalUser)}
        onClose={() => setSecurityModalUser(null)}
        targetUser={securityModalUser}
        actorName={authUser?.name || 'Administrator'}
        actorRole={authUser?.role || 'admin'}
        onUserUpdated={() => fetchUsers()}
      />
    </div>
  );
}
