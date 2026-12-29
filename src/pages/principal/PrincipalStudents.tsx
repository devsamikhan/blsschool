import React, { useCallback, useState, useMemo, useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { User, Class, FeeRecord } from '../../types';
import { getAllUsers, getAllClasses, getAllFeeRecords } from '../../lib/api';
import { createUserWithRelations, updateUserWithRelations } from '../../lib/DataManager';
import { archiveUserRecord } from '@/lib/users/userLifecycleEngine';
import { hasUserPermission, submitApprovalRequest } from '@/lib/security/rbacEngine';
import { assertTenantIsolation, hasModuleEnabled, normalizeTenantId } from '@/lib/saas/tenantManager';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  Users, GraduationCap, Printer, Plus, Edit2, Trash2,
  BookOpen, AlertTriangle, FileDown, Award, Archive, KeyRound, Copy, Check,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { ReportTemplate } from '../../components/reports/ReportTemplate';
import { SchoolLeavingCertificateModal } from '@/components/reports/SchoolLeavingCertificateModal';
import { toast } from 'sonner';
import { useResourceDelta, applyDeltaToList, type ResourceDeltaPayload } from '../../lib/events';
import { cn } from '../../lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter, buildUserSearchFields } from '@/lib/search/smartSearch';
import { AppModal } from '@/components/common/AppModal';
import { StudentAdmissionModal } from '@/components/admin/StudentAdmissionModal';
import { Skeleton, TableSkeleton } from '@/components/ui/SkeletonLoader';
import { formatPkPhone, formatPkPhoneInput } from '@/lib/phoneUtils';
import { validatePasswordStrength } from '@/lib/security/credentialCrypto';
import {
  findDuplicateStudentMatches,
  formatDuplicateAdmissionError,
} from '@/lib/studentIdentity';
import {
  downloadA4ReportViaPythonOrPrint,
  resolveCurrentPrintActor,
} from '@/lib/pdf/pythonPrintClient';
import {
  buildRosterCsvFilename,
  downloadRosterCsv,
} from '@/lib/users/rosterCsvExport';

interface StudentTableRow {
  id: string;
  name: string;
  regNo: string;
  schoolId: string;
  className: string;
  classId: string;
  guardianName: string;
  guardianPhone: string;
  phone: string;
  whatsappPhone: string;
  fatherCnic: string;
  bFormNumber: string;
  email: string;
  status: string;
  rawStudent: User;
}

export function PrincipalStudents() {
  const { user: currentUser, activeTenant } = useAuth();
  const canUseFeeAdmissionWizard =
    hasUserPermission(currentUser, 'fees.collect') && hasModuleEnabled('fees', activeTenant);
  const canArchiveStudents = hasUserPermission(currentUser, 'users.archive');
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const filterClass = searchParams.get('classId') || 'all';
  const setFilterClass = (val: string) => {
    const next = new URLSearchParams(searchParams);
    if (val === 'all') {
      next.delete('classId');
    } else {
      next.set('classId', val);
    }
    setSearchParams(next, { replace: true });
  };
  const [viewMode, setViewMode] = useState<'table' | 'report'>('table');
  const urlSearch = searchParams.get('search') || '';
  const [searchQuery, setSearchQuery] = useState(urlSearch);

  useEffect(() => {
    setSearchQuery(urlSearch);
  }, [urlSearch]);

  const handleSearchQueryChange = (val: string) => {
    setSearchQuery(val);
    if (searchParams.has('search')) {
      const next = new URLSearchParams(searchParams);
      if (val.trim()) {
        next.set('search', val);
      } else {
        next.delete('search');
      }
      setSearchParams(next, { replace: true });
    }
  };
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isAdmissionWizardOpen, setIsAdmissionWizardOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const [formData, setFormData] = useState<Partial<User>>({
    name: '',
    role: 'student',
    email: '',
    phone: '',
    address: '',
    classId: '',
    status: 'active',
    password: '',
    pin: '',
  });

  const [parentData, setParentData] = useState({ name: '', phone: '', email: '' });
  const [editingStudent, setEditingStudent] = useState<User | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // SLC & Soft-Archive State
  const [slcTarget, setSlcTarget] = useState<{
    student: User;
    exitReason: 'Left' | 'Alumni' | 'Struck Off';
  } | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<User | null>(null);
  const [archiveLifecycle, setArchiveLifecycle] = useState<'Left' | 'Alumni' | 'Struck Off'>('Left');
  const [archiveReason, setArchiveReason] = useState('');
  const [isArchiving, setIsArchiving] = useState(false);

  // Welcome Credentials Info Modal
  const [welcomeCreds, setWelcomeCreds] = useState<{
    studentName: string;
    schoolId: string;
    password: string;
    pin?: string;
    guardianName?: string;
    guardianSchoolId?: string;
    guardianPhone?: string;
  } | null>(null);
  const [copiedCreds, setCopiedCreds] = useState(false);

  const printActor = useMemo(() => resolveCurrentPrintActor(), []);

  // Queries
  const { data: allUsers = [], isLoading: usersLoading } = useQuery({
    queryKey: ['users'],
    queryFn: getAllUsers,
  });

  const { data: classes = [], isLoading: classesLoading } = useQuery({
    queryKey: ['classes'],
    queryFn: getAllClasses,
  });

  const { data: feeRecords = [] } = useQuery<FeeRecord[]>({
    queryKey: ['feeRecords'],
    queryFn: getAllFeeRecords,
  });

  const students = useMemo(
    () =>
      allUsers.filter(
        (u) =>
          u.role === 'student' &&
          !u.isArchived &&
          u.studentLifecycleStatus !== 'Left' &&
          u.studentLifecycleStatus !== 'Struck Off'
      ),
    [allUsers]
  );
  const parents = useMemo(
    () => allUsers.filter((u) => u.role === 'parent' && !u.isArchived),
    [allUsers]
  );
  const isLoading = usersLoading || classesLoading;
  const reportDocRef = useMemo(() => `STU-ROSTER-${Date.now().toString().slice(-6)}`, []);

  const targetTenantId = useMemo(
    () => normalizeTenantId(activeTenant?.id || currentUser?.tenantId),
    [activeTenant?.id, currentUser?.tenantId]
  );

  // Surgical O(N) row-level real-time patching (zero full-list refetch on single edits)
  const handleUserDelta = useCallback(
    (delta: ResourceDeltaPayload<User>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      if (delta.mutationType === 'DELETE') {
        queryClient.setQueryData<User[]>(['users'], (prev) =>
          prev ? applyDeltaToList(prev, delta) : prev
        );
        return;
      }
      const incoming = delta.item;
      if (!incoming) return;
      const isRelevantRole = incoming.role === 'student' || incoming.role === 'parent';
      const isExcludedStudent =
        incoming.role === 'student' &&
        Boolean(
          incoming.isArchived ||
            incoming.studentLifecycleStatus === 'Left' ||
            incoming.studentLifecycleStatus === 'Struck Off'
        );
      queryClient.setQueryData<User[]>(['users'], (prev) => {
        if (!prev) return prev;
        if (!isRelevantRole || isExcludedStudent) {
          return prev.some((u) => u.id === delta.id)
            ? applyDeltaToList(prev, delta)
            : prev;
        }
        return applyDeltaToList(prev, delta);
      });
    },
    [queryClient, targetTenantId]
  );

  const handleClassDelta = useCallback(
    (delta: ResourceDeltaPayload<Class>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      queryClient.setQueryData<Class[]>(['classes'], (prev) =>
        prev ? applyDeltaToList(prev, delta) : prev
      );
    },
    [queryClient, targetTenantId]
  );

  const handleFeeDelta = useCallback(
    (delta: ResourceDeltaPayload<FeeRecord>) => {
      if (delta.tenantId && !assertTenantIsolation(delta.tenantId, targetTenantId)) return;
      if (delta.item?.tenantId && !assertTenantIsolation(delta.item.tenantId, targetTenantId)) return;
      if (delta.mutationType === 'DELETE') {
        queryClient.setQueryData<FeeRecord[]>(['feeRecords'], (prev) =>
          prev ? applyDeltaToList(prev, delta) : prev
        );
        return;
      }
      const incoming = delta.item;
      if (!incoming) return;
      if (incoming.isDeleted) {
        queryClient.setQueryData<FeeRecord[]>(['feeRecords'], (prev) =>
          prev ? applyDeltaToList(prev, { ...delta, mutationType: 'DELETE' }) : prev
        );
        return;
      }
      queryClient.setQueryData<FeeRecord[]>(['feeRecords'], (prev) =>
        prev ? applyDeltaToList(prev, delta) : prev
      );
    },
    [queryClient, targetTenantId]
  );

  useResourceDelta<User>('users', handleUserDelta);
  useResourceDelta<Class>('classes', handleClassDelta);
  useResourceDelta<FeeRecord>('feeRecords', handleFeeDelta);

  useEffect(() => {
    const handleTenantReset = () => {
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['classes'] });
      void queryClient.invalidateQueries({ queryKey: ['feeRecords'] });
    };
    window.addEventListener('bls-tenant-runtime-reset', handleTenantReset);
    return () => {
      window.removeEventListener('bls-tenant-runtime-reset', handleTenantReset);
    };
  }, [queryClient]);

  const getStudentPendingBalance = (studentId: string): number => {
    return feeRecords
      .filter((f) => !f.isDeleted && f.studentId === studentId && (Number(f.balance) || 0) > 0)
      .reduce((sum, f) => sum + (Number(f.balance) || 0), 0);
  };

  const openCreateModal = () => {
    setEditingStudent(null);
    setFormData({
      name: '',
      role: 'student',
      email: '',
      phone: '',
      address: '',
      classId: classes[0]?.id || '',
      password: '',
      pin: '',
    });
    setParentData({ name: '', phone: '', email: '' });
    setIsModalOpen(true);
  };

  const openStudentProfile = useCallback(
    (student: User) => {
      const next = new URLSearchParams(searchParams);
      next.set('profile', student.id);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const openEditModal = (student: User) => {
    setEditingStudent(student);
    const linkedParent = parents.find((p) => p.studentIds?.includes(student.id));
    setFormData({
      name: student.name,
      email: student.email,
      phone: formatPkPhone(student.phone),
      address: student.address,
      classId: student.classId || '',
      password: '',
      pin: '',
    });
    setParentData({
      name: linkedParent?.name || student.fatherName || '',
      phone: formatPkPhone(linkedParent?.whatsappPhone || linkedParent?.phone),
      email: linkedParent?.email || '',
    });
    setIsModalOpen(true);
  };

  const handleSaveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;

    const cleanName = (formData.name || '').trim();
    const cleanClassId = (formData.classId || '').trim();
    const cleanEmail = (formData.email || '').trim();
    const cleanParentEmail = (parentData.email || '').trim();
    const normalizedStudentPhone = formatPkPhone(formData.phone);
    const normalizedParentPhone = formatPkPhone(parentData.phone);
    const cleanPin = formData.pin?.trim() || undefined;
    const customPassword = formData.password?.trim();

    if (cleanName.length < 2) {
      toast.error('Student full name must be at least 2 characters.');
      return;
    }
    if (!cleanClassId || !classes.some((c) => c.id === cleanClassId)) {
      toast.error('Please select a valid existing classroom.');
      return;
    }
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    if (cleanEmail && !emailRe.test(cleanEmail)) {
      toast.error('Please enter a valid student email address or leave it blank.');
      return;
    }
    if (cleanParentEmail && !emailRe.test(cleanParentEmail)) {
      toast.error('Please enter a valid guardian email address or leave it blank.');
      return;
    }
    if (cleanPin) {
      const pinCheck = validatePasswordStrength(cleanPin, 'pin');
      if (!pinCheck.valid) {
        toast.error(pinCheck.reason || 'PIN must be 4 to 6 strong numeric digits.');
        return;
      }
    }
    if (customPassword) {
      const passCheck = validatePasswordStrength(customPassword, 'password');
      if (!passCheck.valid) {
        toast.error(passCheck.reason || 'Password must be at least 6 characters long.');
        return;
      }
    }

    if (!editingStudent) {
      const exactSameNameAndClass = students.find(
        (s) =>
          s.classId === cleanClassId &&
          s.name.trim().toLowerCase() === cleanName.toLowerCase()
      );
      if (exactSameNameAndClass) {
        toast.error(
          `Duplicate student blocked: "${exactSameNameAndClass.name}" (${exactSameNameAndClass.regNo || exactSameNameAndClass.schoolId}) is already enrolled in this class.`
        );
        return;
      }
      const dupMatches = findDuplicateStudentMatches(
        {
          name: cleanName,
          fatherName: parentData.name.trim() || undefined,
          classId: cleanClassId,
          phone: normalizedStudentPhone,
          whatsappPhone: normalizedStudentPhone || normalizedParentPhone,
          regNo: formData.regNo?.trim() || undefined,
          bFormNumber: formData.bFormNumber?.trim() || undefined,
          tenantId: targetTenantId,
        },
        allUsers
      );
      const hardMatch = dupMatches.find((m) => m.severity === 'hard');
      if (hardMatch) {
        toast.error(formatDuplicateAdmissionError(hardMatch));
        return;
      }
    }

    const normalizeDigits = (val?: string) => formatPkPhone(val).replace(/\D/g, '');
    const targetParentDigits = normalizeDigits(normalizedParentPhone);
    const targetParentEmail = cleanParentEmail.toLowerCase();
    const findExistingParent = () =>
      parents.find((p) => {
        if (p.isArchived || p.status === 'inactive') return false;
        if (
          targetParentDigits.length >= 7 &&
          (normalizeDigits(p.phone) === targetParentDigits ||
            normalizeDigits(p.whatsappPhone) === targetParentDigits)
        ) {
          return true;
        }
        if (targetParentEmail && (p.email || '').trim().toLowerCase() === targetParentEmail) {
          return true;
        }
        return false;
      });

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      if (editingStudent) {
        await updateUserWithRelations(editingStudent.id, {
          name: cleanName,
          email: cleanEmail,
          phone: normalizedStudentPhone,
          address: formData.address,
          newClassId: cleanClassId,
          oldClassId: editingStudent.classId,
          fatherName: parentData.name,
          ...(customPassword ? { password: customPassword } : {}),
          ...(cleanPin !== undefined ? { pin: cleanPin } : {}),
        });

        const linkedParents = parents.filter((p) => p.studentIds?.includes(editingStudent.id));
        const primaryLinkedParent = linkedParents[0];
        if (primaryLinkedParent) {
          // Do not silently overwrite an existing parent's PIN from the student quick-edit form
          await updateUserWithRelations(primaryLinkedParent.id, {
            name: parentData.name || primaryLinkedParent.name,
            phone: normalizedParentPhone || primaryLinkedParent.phone,
            whatsappPhone: normalizedParentPhone || primaryLinkedParent.whatsappPhone,
            email: cleanParentEmail || undefined,
          });
          if (cleanPin !== undefined) {
            toast.info('Existing guardian PIN was preserved. Reset guardian PIN directly from the Parent account if needed.');
          }
        } else {
          const matchedParent = findExistingParent();
          if (matchedParent) {
            await updateUserWithRelations(matchedParent.id, {
              name: parentData.name || matchedParent.name,
              studentIds: Array.from(
                new Set([...(matchedParent.studentIds || []), editingStudent.id])
              ),
            });
            if (cleanPin !== undefined) {
              toast.info(`Linked to existing guardian ${matchedParent.name}; existing guardian PIN was preserved.`);
            }
          } else if (parentData.name && (normalizedParentPhone || cleanParentEmail)) {
            await createUserWithRelations({
              name: parentData.name,
              role: 'parent',
              email: cleanParentEmail,
              phone: normalizedParentPhone,
              whatsappPhone: normalizedParentPhone,
              password: customPassword || 'welcome123',
              pin: cleanPin,
              studentIds: [editingStudent.id],
            });
          }
        }
        toast.success('Student profile updated successfully.');
      } else {
        const assignedPassword = customPassword || 'welcome123';
        const savedStudent = await createUserWithRelations({
          name: cleanName,
          role: 'student',
          email: cleanEmail,
          phone: normalizedStudentPhone,
          whatsappPhone: normalizedStudentPhone || normalizedParentPhone,
          address: formData.address,
          classId: cleanClassId,
          fatherName: parentData.name || undefined,
          password: assignedPassword,
          pin: cleanPin,
        });

        let savedParent: User | null = null;
        let reusedExistingParent = false;
        if (parentData.name && (normalizedParentPhone || cleanParentEmail)) {
          const existingParent = findExistingParent();
          if (existingParent) {
            reusedExistingParent = true;
            // Never overwrite an existing parent's PIN silently during quick-add
            savedParent = await updateUserWithRelations(existingParent.id, {
              name: existingParent.name,
              studentIds: Array.from(
                new Set([...(existingParent.studentIds || []), savedStudent.id])
              ),
            });
            if (cleanPin !== undefined) {
              toast.info(
                `Linked to existing guardian "${existingParent.name}". Existing parent PIN was preserved (not overwritten).`
              );
            }
          } else {
            savedParent = await createUserWithRelations({
              name: parentData.name,
              role: 'parent',
              email: cleanParentEmail,
              phone: normalizedParentPhone,
              whatsappPhone: normalizedParentPhone,
              password: assignedPassword,
              pin: cleanPin,
              studentIds: [savedStudent.id],
            });
          }
        }
        toast.success(
          reusedExistingParent
            ? 'Student registered and linked to existing guardian (existing parent PIN preserved).'
            : 'Student and guardian registered successfully.'
        );
        setCopiedCreds(false);
        setWelcomeCreds({
          studentName: savedStudent.name,
          schoolId: savedStudent.schoolId,
          password: assignedPassword,
          pin: cleanPin,
          guardianName: savedParent?.name,
          guardianSchoolId: savedParent?.schoolId,
          guardianPhone:
            normalizedParentPhone ||
            formatPkPhone(savedParent?.whatsappPhone || savedParent?.phone) ||
            undefined,
        });
      }

      setIsModalOpen(false);
      queryClient.invalidateQueries({ queryKey: ['users'] });
      queryClient.invalidateQueries({ queryKey: ['classes'] });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Check network connection';
      toast.error(`Operation Failed: ${msg}`);
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const actorLabel = currentUser?.role === 'vice_principal' ? 'Vice Principal' : 'Principal';
  const actorRole = currentUser?.role || 'principal';

  const handleConfirmArchiveStudent = async (alsoOpenSlc: boolean) => {
    if (!archiveTarget) return;
    setIsArchiving(true);
    try {
      const updated = await archiveUserRecord(archiveTarget.id, {
        archivedBy: currentUser?.name || actorLabel,
        archivedByRole: actorRole,
        reason: archiveReason.trim() || `Marked ${archiveLifecycle} by ${actorLabel}`,
        lifecycleStatus: archiveLifecycle,
      });
      toast.success(`${archiveTarget.name} archived (${archiveLifecycle}). Fee & exam history preserved.`);
      setArchiveTarget(null);
      setArchiveReason('');
      queryClient.invalidateQueries({ queryKey: ['users'] });
      if (alsoOpenSlc) {
        setSlcTarget({ student: updated, exitReason: archiveLifecycle });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to archive student.';
      toast.error(msg);
    } finally {
      setIsArchiving(false);
    }
  };

  const handleConfirmStrikeOffStudent = async (mode: 'archive' | 'approval' = canArchiveStudents ? 'archive' : 'approval') => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      if (mode === 'archive' && canArchiveStudents) {
        await archiveUserRecord(deleteTarget.id, {
          archivedBy: currentUser?.name || actorLabel,
          archivedByRole: actorRole,
          reason: `Struck off / soft-archived from Student Registry`,
          lifecycleStatus: 'Struck Off',
        });
        toast.success(`${deleteTarget.name} struck off & archived. Historical ledgers preserved.`);
        queryClient.invalidateQueries({ queryKey: ['users'] });
      } else {
        submitApprovalRequest({
          actionType: 'student_strike_off',
          targetUserId: deleteTarget.id,
          targetUserName: deleteTarget.name,
          requestedBy: currentUser?.name || actorLabel,
          requestedById: currentUser?.id,
          requestedByRole: actorRole,
          reason: 'Requested student strike-off from Student Registry',
          payload: { lifecycleStatus: 'Struck Off' },
          tenantId: activeTenant?.id ?? currentUser?.tenantId,
        });
        toast.success(`Strike-off approval request submitted for ${deleteTarget.name}.`);
      }
      setDeleteTarget(null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to process student strike-off.';
      toast.error(msg);
    } finally {
      setIsDeleting(false);
    }
  };

  // Table Data Mapping
  const filteredStudents = useMemo(() => {
    return filterClass === 'all'
      ? students
      : students.filter((s) => s.classId === filterClass);
  }, [students, filterClass]);

  const baseTableData: StudentTableRow[] = useMemo(() => {
    return filteredStudents.map((s) => {
      const cls = classes.find((c) => c.id === s.classId);
      const parent = parents.find((p) => p.studentIds?.includes(s.id));
      const guardianPhone =
        formatPkPhone(parent?.whatsappPhone || parent?.phone || s.whatsappPhone || s.phone) || '—';
      return {
        id: s.id,
        name: s.name,
        regNo: s.regNo || '',
        schoolId: s.schoolId || '',
        className: cls ? `${cls.name} (${cls.section})` : 'Unassigned',
        classId: s.classId || '',
        guardianName: parent?.name || s.fatherName || 'Awaiting Link',
        guardianPhone,
        phone: formatPkPhone(s.phone) || '',
        whatsappPhone: formatPkPhone(s.whatsappPhone) || '',
        fatherCnic: s.fatherCnic || '',
        bFormNumber: s.bFormNumber || '',
        email: s.email || '—',
        status: s.status || 'active',
        rawStudent: s,
      };
    });
  }, [filteredStudents, classes, parents]);

  const tableData: StudentTableRow[] = useMemo(() => {
    if (!searchQuery.trim()) return baseTableData;
    return smartSearchFilter(baseTableData, searchQuery, (row) => [
      ...buildUserSearchFields(row.rawStudent, row.className),
      { value: row.guardianName, weight: 1.1 },
      { value: row.guardianPhone, weight: 1.25, isPhone: true },
    ]);
  }, [baseTableData, searchQuery]);

  const handleDownloadRosterPdf = async () => {
    setIsDownloadingPdf(true);
    try {
      const schoolName =
        activeTenant?.schoolName ||
        (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')) ||
        'BLS School System';
      const cls = classes.find((c) => c.id === filterClass);
      const scopeLabel = cls ? `Grade ${cls.name} (${cls.section})` : 'All Classes';

      const ok = await downloadA4ReportViaPythonOrPrint(
        {
          title: 'Institutional Student Roster',
          subtitle: `Official Student Academic Enrollment Registry (${scopeLabel})`,
          docRef: reportDocRef,
          schoolName,
          filename: `BLS_Student_Roster_${new Date().toISOString().slice(0, 10)}.pdf`,
          printedBy: printActor.label,
          printedByName: printActor.name,
          printedByRole: printActor.roleLabel,
          printedAt: new Date().toLocaleString('en-GB'),
          summary: [
            { label: 'Total Enrolled', value: tableData.length },
            { label: 'Active Status', value: tableData.filter((r) => r.status === 'active').length },
            { label: 'Classes', value: new Set(tableData.map((r) => r.className)).size },
          ],
          headers: ['ID / Reg No', 'Student Name', 'Class & Section', 'Guardian', 'Guardian Phone', 'Status'],
          rows: tableData.map((r) => [
            r.regNo || r.schoolId || 'ID',
            r.name,
            r.className,
            r.guardianName,
            r.guardianPhone,
            r.status.toUpperCase(),
          ]),
        },
        () => {
          toast.info('PDF engine unavailable — opening browser A4 Print Preview.');
          window.print();
        }
      );
      if (ok) toast.success('Official Student Roster A4 PDF downloaded.');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const classOptions = useMemo(() => {
    return classes.map((c) => ({
      label: `Class ${c.name} (${c.section})`,
      value: c.id,
    }));
  }, [classes]);

  const columns: Column<StudentTableRow>[] = [
    {
      header: 'Student Name & ID',
      accessorKey: 'name',
      sortable: true,
      cell: (row) => (
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
            {(row.name || '?').charAt(0)}
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{row.name}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5 truncate">{row.regNo || row.schoolId || 'ID'}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Enrolled Class',
      accessorKey: 'className',
      sortable: true,
      cell: (row) => (
        <span
          className={cn(
            'inline-flex items-center max-w-full px-2 py-0.5 rounded-md text-xs font-semibold border',
            row.classId
              ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              : 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-800 italic'
          )}
        >
          <BookOpen className="h-3 w-3 mr-1 text-slate-400 shrink-0" />
          <span className="truncate">{row.className}</span>
        </span>
      ),
    },
    {
      header: 'Linked Guardian',
      accessorKey: 'guardianName',
      cell: (row) => (
        <div className="min-w-0">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1 min-w-0">
            <Users className="h-3 w-3 text-slate-400 shrink-0" />
            <span className="truncate">{row.guardianName}</span>
          </div>
          <div className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 mt-0.5 max-w-full truncate">
            {row.guardianPhone}
          </div>
        </div>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      sortable: true,
      cell: (row) => (
        <span
          className={cn(
            'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block max-w-full truncate',
            row.status === 'active'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
              : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
          )}
        >
          {row.status}
        </span>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <div
          className="flex items-center justify-end gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          <Button
            size="sm"
            variant="ghost"
            onClick={() => openEditModal(row.rawStudent)}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 hover:text-emerald-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Edit Student"
            aria-label={`Edit ${row.name}`}
          >
            <Edit2 className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setSlcTarget({ student: row.rawStudent, exitReason: 'Left' })}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
            title="School Leaving Certificate (SLC)"
            aria-label={`Issue SLC for ${row.name}`}
          >
            <Award className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setArchiveTarget(row.rawStudent);
              setArchiveLifecycle('Left');
              setArchiveReason('');
            }}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40"
            title="Soft-Archive (Left / Alumni / Struck Off)"
            aria-label={`Archive ${row.name}`}
          >
            <Archive className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDeleteTarget({ id: row.id, name: row.name })}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Strike Off / Archive Student"
            aria-label={`Strike Off ${row.name}`}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-12">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6">
          <TableSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12 min-w-0">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col gap-4">
        <div className="min-w-0 w-full">
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Students
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Profiles, guardians, SLC certificates, and archiving.
          </p>
        </div>

        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2 w-full">
          {/* Print Report Toggle */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={cn(
                'flex-1 sm:flex-initial px-3 min-h-[44px] h-auto py-2 rounded-lg text-xs font-semibold transition-all text-center whitespace-normal leading-tight',
                viewMode === 'table'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              )}
            >
              Table View
            </button>
            <button
              type="button"
              onClick={() => setViewMode('report')}
              className={cn(
                'flex-1 sm:flex-initial px-3 min-h-[44px] h-auto py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all whitespace-normal leading-tight text-center',
                viewMode === 'report'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              )}
            >
              <Printer className="h-3.5 w-3.5 shrink-0" /> Report Sheet
            </button>
          </div>

          {canUseFeeAdmissionWizard && (
            <Button
              onClick={() => setIsAdmissionWizardOpen(true)}
              variant="outline"
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-xs font-semibold shadow-sm flex items-center justify-center gap-2 flex-1 sm:flex-initial whitespace-normal leading-tight text-center"
            >
              <GraduationCap className="h-4 w-4 shrink-0" /> BLS Admission Wizard
            </Button>
          )}

          <Button
            onClick={openCreateModal}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 flex-1 sm:flex-initial whitespace-normal leading-tight text-center"
          >
            <Plus className="h-4 w-4 shrink-0" /> Add Student
          </Button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Total Enrolled</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">{students.length}</h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Active</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
            {students.filter((s) => (s.status || '').toLowerCase() === 'active').length}
          </h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Guardians</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-blue-600 dark:text-blue-400 mt-1">{parents.length}</h3>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Classes</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400 mt-1">{classes.length}</h3>
        </div>
      </div>

      {filterClass !== 'all' && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs">
          <span className="font-semibold tabular-nums text-emerald-800 dark:text-emerald-300">
            Filtered by class:{' '}
            {(() => {
              const cls = classes.find((c) => c.id === filterClass);
              return cls ? `Grade ${cls.name} (${cls.section})` : filterClass;
            })()}{' '}
            ({tableData.length} student{tableData.length === 1 ? '' : 's'})
          </span>
          <div className="flex items-center gap-2">
            <select
              aria-label="Switch class filter"
              value={filterClass}
              onChange={(e) => setFilterClass(e.target.value)}
              className="min-h-[44px] sm:min-h-[38px] rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 px-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-200"
            >
              <option value="all">All Classes</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  Grade {c.name} ({c.section})
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setFilterClass('all')}
              className="min-h-[44px] h-auto py-1.5 px-3 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
            >
              Show All Classes
            </Button>
          </div>
        </div>
      )}

      {viewMode === 'table' && (searchQuery.trim() !== '' || searchParams.has('search')) && (
        <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800/70 rounded-2xl p-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="flex-1 min-w-0">
            <SearchBar
              value={searchQuery}
              onChange={handleSearchQueryChange}
              placeholder="Deep-link filter: name, RegNo, school ID, guardian, phone, or CNIC..."
              ariaLabel="Deep-link student search"
              showResultCount
              resultCount={tableData.length}
              totalCount={baseTableData.length}
              accentColor="emerald"
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => handleSearchQueryChange('')}
            className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 shrink-0"
          >
            Clear Deep-Link Filter
          </Button>
        </div>
      )}

      {viewMode === 'table' ? (
        <DataTable
          data={tableData}
          columns={columns}
          onRowClick={(row) => openStudentProfile(row.rawStudent)}
          searchPlaceholder="Search students by name, RegNo, school ID, guardian, CNIC, or +923 phone..."
          searchKeys={['name', 'regNo', 'schoolId', 'guardianName', 'className', 'guardianPhone', 'phone', 'whatsappPhone', 'fatherCnic', 'bFormNumber']}
          exportFilename="principal_students_registry"
          onExportCSV={(rows) => {
            const exportedStudents = rows.map((r) => r.rawStudent);
            const targetClass =
              filterClass !== 'all'
                ? classes.find((c) => c.id === filterClass) || null
                : null;
            const filename = buildRosterCsvFilename('bls_principal_student_roster', targetClass);
            if (
              downloadRosterCsv(exportedStudents, filename, {
                classes,
                allUsers,
                mode: 'student',
              })
            ) {
              toast.success(`Exported ${exportedStudents.length} student record(s) to CSV.`);
            }
          }}
          pageSize={10}
          filters={[
            {
              key: 'classId',
              label: 'Class Filter',
              options: classOptions,
            },
            {
              key: 'status',
              label: 'Status',
              options: [
                { label: 'Active', value: 'active' },
                { label: 'Inactive', value: 'inactive' },
              ],
            },
          ]}
          mobileCardRender={(row) => (
            <div className="space-y-3 min-w-0">
              <button
                type="button"
                onClick={() => openStudentProfile(row.rawStudent)}
                className="w-full text-left flex items-start justify-between gap-2 min-w-0 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                aria-label={`View profile of ${row.name}`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div className="h-9 w-9 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
                    {(row.name || '?').charAt(0)}
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 dark:text-white text-sm truncate">{row.name}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">{row.regNo || row.schoolId || 'ID'}</div>
                  </div>
                </div>
                <span
                  className={cn(
                    'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border shrink-0',
                    row.status === 'active'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                  )}
                >
                  {row.status}
                </span>
              </button>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500">Class</span>
                  <p className="font-semibold text-slate-900 dark:text-white truncate mt-0.5">{row.className}</p>
                </div>
                <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700 min-w-0">
                  <span className="text-[10px] font-semibold uppercase text-slate-500">Guardian Phone</span>
                  <p className="font-mono font-semibold text-emerald-700 dark:text-emerald-400 truncate mt-0.5">
                    {row.guardianPhone}
                  </p>
                </div>
              </div>

              <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                Guardian: <strong className="font-semibold">{row.guardianName}</strong>
              </div>

              <div className="grid grid-cols-4 gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openEditModal(row.rawStudent)}
                  className="min-h-[44px] h-auto py-1.5 px-2 rounded-xl text-[11px] font-semibold justify-center"
                >
                  <Edit2 className="h-3.5 w-3.5 mr-1 shrink-0" /> Edit
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSlcTarget({ student: row.rawStudent, exitReason: 'Left' })}
                  className="min-h-[44px] h-auto py-1.5 px-2 rounded-xl text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 justify-center"
                >
                  <Award className="h-3.5 w-3.5 mr-1 shrink-0" /> SLC
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setArchiveTarget(row.rawStudent);
                    setArchiveLifecycle('Left');
                    setArchiveReason('');
                  }}
                  className="min-h-[44px] h-auto py-1.5 px-2 rounded-xl text-[11px] font-semibold text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800 justify-center"
                >
                  <Archive className="h-3.5 w-3.5 mr-1 shrink-0" /> Archive
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setDeleteTarget({ id: row.id, name: row.name })}
                  className="min-h-[44px] h-auto py-1.5 px-2 rounded-xl text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 justify-center"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                </Button>
              </div>
            </div>
          )}
        />
      ) : (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 shadow-sm print:hidden">
            <SearchBar
              value={searchQuery}
              onChange={handleSearchQueryChange}
              placeholder="Filter report roster by name, RegNo, school ID, guardian, phone, or CNIC..."
              ariaLabel="Filter student report sheet"
              showResultCount
              resultCount={tableData.length}
              totalCount={baseTableData.length}
              enableShortcut
              accentColor="emerald"
            />
          </div>
          {/* Mobile Student Roster Card List (with Download A4 PDF + Print) */}
          <div className="md:hidden print:hidden space-y-3">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Institutional Student Roster
                </span>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                  {tableData.length} Students
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 min-w-0">
                  <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Active</p>
                  <p className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                    {tableData.filter((r) => r.status === 'active').length}
                  </p>
                </div>
                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 min-w-0">
                  <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Classes</p>
                  <p className="text-base font-bold text-slate-900 dark:text-white">
                    {new Set(tableData.map((r) => r.className)).size}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isDownloadingPdf}
                  onClick={() => void handleDownloadRosterPdf()}
                  className="min-h-[44px] h-auto py-2.5 px-3 rounded-xl border-slate-300 dark:border-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                >
                  <FileDown className="h-4 w-4 shrink-0" />
                  <span>{isDownloadingPdf ? 'Generating...' : 'Download A4 PDF'}</span>
                </Button>
                <Button
                  type="button"
                  onClick={() => window.print()}
                  className="min-h-[44px] h-auto py-2.5 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
                >
                  <Printer className="h-4 w-4 shrink-0" /> Print Report
                </Button>
              </div>
            </div>

            {tableData.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No student records match the current filter.
              </div>
            ) : (
              <div className="space-y-2.5">
                {tableData.map((row) => (
                  <div
                    key={row.id}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-xs space-y-2.5 min-w-0"
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="h-8 w-8 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-bold text-xs border border-emerald-100 dark:border-emerald-800">
                          {(row.name || '?').charAt(0)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-slate-900 dark:text-white text-xs truncate">
                            {row.name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                            {row.regNo || row.schoolId || 'ID'}
                          </div>
                        </div>
                      </div>
                      <span
                        className={cn(
                          'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border shrink-0',
                          row.status === 'active'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                            : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                        )}
                      >
                        {row.status}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Class</p>
                        <p className="font-semibold text-slate-800 dark:text-slate-200 truncate mt-0.5">
                          {row.className}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] font-semibold uppercase text-slate-500 dark:text-slate-400">Guardian</p>
                        <p className="font-semibold text-slate-800 dark:text-slate-200 truncate mt-0.5">
                          {row.guardianName}
                        </p>
                        <p className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 truncate">
                          {row.guardianPhone}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="hidden md:block print:block">
            <ReportTemplate
              title="Institutional Student Roster"
              subtitle="Official student academic enrollment registry"
              docRef={reportDocRef}
            >
              <div className="space-y-4 py-4 text-slate-900">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex flex-wrap justify-between items-center gap-2 text-xs font-semibold text-slate-700">
                  <span>Total Records: {tableData.length} Students</span>
                  <span>Generated on: {new Date().toLocaleDateString()}</span>
                </div>

                <div className="overflow-x-auto overscroll-x-contain border border-slate-200 rounded-xl bg-white">
                  <table className="min-w-full text-xs text-left text-slate-900">
                    <thead className="bg-slate-50">
                      <tr className="border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                        <th className="py-2.5 px-3 whitespace-nowrap">ID</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Student Name</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Class &amp; Section</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Guardian</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Guardian Phone</th>
                        <th className="py-2.5 px-3 text-right whitespace-nowrap">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {tableData.map((row) => (
                        <tr key={row.id}>
                          <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">{row.regNo || row.schoolId || 'ID'}</td>
                          <td className="py-2.5 px-3 font-bold text-slate-900 whitespace-nowrap">{row.name}</td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">{row.className}</td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">{row.guardianName}</td>
                          <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">{row.guardianPhone}</td>
                          <td className="py-2.5 px-3 text-right font-semibold uppercase text-slate-800 whitespace-nowrap">{row.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </ReportTemplate>
          </div>
        </div>
      )}

      {/* Add / Edit Student Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => !isSubmitting && setIsModalOpen(false)}
        title={editingStudent ? 'Edit Student Record' : 'Register New Student'}
        subtitle="Fill in student academic credentials and guardian information."
        maxWidth="lg"
      >
        <form onSubmit={handleSaveStudent} className="space-y-4">
          <div className="space-y-3">
            <h4 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
              Student Details
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Full Name *
                </label>
                <input
                  required
                  type="text"
                  placeholder="e.g. Ahmad Khan"
                  value={formData.name || ''}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Classroom Assignment *
                </label>
                <select
                  required
                  value={formData.classId || ''}
                  onChange={(e) => setFormData({ ...formData, classId: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">Select Classroom</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      Grade {c.name} ({c.section})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Email Address
                </label>
                <input
                  type="email"
                  placeholder="e.g. student@bls.edu.pk"
                  value={formData.email || ''}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Phone Number
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  placeholder="+923001234567"
                  value={formData.phone || ''}
                  onChange={(e) => setFormData({ ...formData, phone: formatPkPhoneInput(e.target.value) })}
                  onBlur={() => setFormData((prev) => ({ ...prev, phone: formatPkPhone(prev.phone) }))}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {editingStudent ? 'New Password (Optional)' : 'Portal Password (Optional)'}
                </label>
                <input
                  type="text"
                  autoComplete="new-password"
                  name="bls-student-new-password"
                  placeholder={editingStudent ? 'Leave blank to keep existing' : 'Default: welcome123'}
                  value={formData.password || ''}
                  onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
                {formData.password && formData.password.trim().length > 0 && !validatePasswordStrength(formData.password.trim(), 'password').valid && (
                  <p className="mt-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                    {validatePasswordStrength(formData.password.trim(), 'password').reason}
                  </p>
                )}
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {editingStudent ? 'Reset Quick PIN (Optional)' : '4-Digit Quick PIN (Optional)'}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  placeholder={editingStudent ? 'Leave blank to keep existing' : 'e.g. 4829'}
                  value={formData.pin || ''}
                  onChange={(e) => setFormData({ ...formData, pin: e.target.value.replace(/\D/g, '') })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
                {formData.pin && formData.pin.trim().length > 0 && !validatePasswordStrength(formData.pin.trim(), 'pin').valid && (
                  <p className="mt-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                    {validatePasswordStrength(formData.pin.trim(), 'pin').reason}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Linked Guardian Section */}
          <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            <h4 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
              Guardian Details
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Guardian / Father Name
                </label>
                <input
                  type="text"
                  placeholder="e.g. Muhammad Aslam"
                  value={parentData.name}
                  onChange={(e) => setParentData({ ...parentData, name: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Guardian Phone (+923...)
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  placeholder="+923001234567"
                  value={parentData.phone}
                  onChange={(e) => setParentData({ ...parentData, phone: formatPkPhoneInput(e.target.value) })}
                  onBlur={() => setParentData((prev) => ({ ...prev, phone: formatPkPhone(prev.phone) }))}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Guardian Email (Optional)
                </label>
                <input
                  type="email"
                  placeholder="e.g. guardian@bls.edu.pk"
                  value={parentData.email}
                  onChange={(e) => setParentData({ ...parentData, email: e.target.value })}
                  className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
          </div>

          <div className="pt-4 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => setIsModalOpen(false)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm w-full sm:w-auto"
            >
              {isSubmitting ? 'Saving...' : editingStudent ? 'Update Student' : 'Register Student'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Welcome Credentials Slip Modal */}
      <AppModal
        isOpen={Boolean(welcomeCreds)}
        onClose={() => setWelcomeCreds(null)}
        title="Student & Parent Portal Credentials"
        subtitle="Share these login credentials with the guardian."
        maxWidth="md"
      >
        {welcomeCreds && (
          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-emerald-800 dark:text-emerald-300">
                <KeyRound className="h-4 w-4 shrink-0" /> Registered: {welcomeCreds.studentName}
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-[11px]">
                <div>
                  <span className="text-slate-500 block font-sans">Student ID:</span>
                  <strong className="text-slate-900 dark:text-white">{welcomeCreds.schoolId}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block font-sans">Password:</span>
                  <strong className="text-slate-900 dark:text-white">{welcomeCreds.password}</strong>
                </div>
                {welcomeCreds.pin && (
                  <div>
                    <span className="text-slate-500 block font-sans">Quick PIN:</span>
                    <strong className="text-slate-900 dark:text-white">{welcomeCreds.pin}</strong>
                  </div>
                )}
                {welcomeCreds.guardianSchoolId && (
                  <div>
                    <span className="text-slate-500 block font-sans">Parent ID:</span>
                    <strong className="text-slate-900 dark:text-white">{welcomeCreds.guardianSchoolId}</strong>
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  const text = `BLS Portal Credentials\nStudent: ${welcomeCreds.studentName} (${welcomeCreds.schoolId})\nPassword: ${welcomeCreds.password}${welcomeCreds.pin ? `\nPIN: ${welcomeCreds.pin}` : ''}${welcomeCreds.guardianSchoolId ? `\nParent ID: ${welcomeCreds.guardianSchoolId}` : ''}`;
                  try {
                    await navigator.clipboard.writeText(text);
                    setCopiedCreds(true);
                    toast.success('Credentials copied to clipboard.');
                  } catch {
                    toast.error('Failed to copy credentials.');
                  }
                }}
                className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
              >
                {copiedCreds ? <Check className="h-3.5 w-3.5 mr-1.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
                {copiedCreds ? 'Copied' : 'Copy Credentials'}
              </Button>
              <Button
                type="button"
                onClick={() => setWelcomeCreds(null)}
                className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold w-full sm:w-auto"
              >
                Done
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Soft-Archive Student Modal */}
      <AppModal
        isOpen={Boolean(archiveTarget)}
        onClose={() => !isArchiving && setArchiveTarget(null)}
        title="Soft-Archive Student"
        subtitle={archiveTarget ? `${archiveTarget.name} (${archiveTarget.regNo || archiveTarget.schoolId})` : undefined}
        maxWidth="md"
      >
        {archiveTarget && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
              Soft-archiving moves the student out of active class rosters while preserving 100% of fee ledgers, attendance, and exam transcripts.
            </div>
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Exit Classification *
              </label>
              <select
                value={archiveLifecycle}
                onChange={(e) => setArchiveLifecycle(e.target.value as 'Left' | 'Alumni' | 'Struck Off')}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                <option value="Left">Left School (Transfer / SLC)</option>
                <option value="Alumni">Alumni / Graduated</option>
                <option value="Struck Off">Struck Off</option>
              </select>
            </div>
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Archive Reason / Note
              </label>
              <input
                type="text"
                placeholder="e.g. Family relocated, dues cleared"
                value={archiveReason}
                onChange={(e) => setArchiveReason(e.target.value)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white"
              />
            </div>
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                disabled={isArchiving}
                onClick={() => setArchiveTarget(null)}
                className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={isArchiving}
                onClick={() => handleConfirmArchiveStudent(false)}
                className="min-h-[44px] h-auto py-2 px-4 rounded-xl border-amber-300 text-amber-700 dark:border-amber-700 dark:text-amber-300 text-xs font-semibold w-full sm:w-auto"
              >
                Archive Only
              </Button>
              <Button
                type="button"
                disabled={isArchiving}
                onClick={() => handleConfirmArchiveStudent(true)}
                className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold w-full sm:w-auto"
              >
                <Award className="h-3.5 w-3.5 mr-1.5" /> Archive &amp; Issue SLC
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Strike-Off / Soft-Archive Student Confirmation Modal */}
      <AppModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Strike Off Student"
        subtitle="Soft-archive student or submit Maker-Checker strike-off request while preserving all ledgers."
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60">
            <AlertTriangle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <p className="text-xs text-rose-800 dark:text-rose-200 leading-relaxed">
              Confirm strike-off for <strong className="font-bold">{deleteTarget?.name}</strong>. Historical fee ledgers, attendance, and exam transcripts remain safely preserved.
            </p>
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isDeleting}
              onClick={() => setDeleteTarget(null)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={isDeleting}
              onClick={() => handleConfirmStrikeOffStudent('approval')}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 text-xs font-semibold w-full sm:w-auto"
            >
              Request Approval
            </Button>
            {canArchiveStudents && (
              <Button
                type="button"
                disabled={isDeleting}
                onClick={() => handleConfirmStrikeOffStudent('archive')}
                className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-sm w-full sm:w-auto"
              >
                {isDeleting ? 'Archiving...' : 'Strike Off & Archive'}
              </Button>
            )}
          </div>
        </div>
      </AppModal>

      {/* School Leaving Certificate Modal */}
      <SchoolLeavingCertificateModal
        isOpen={Boolean(slcTarget)}
        onClose={() => setSlcTarget(null)}
        student={slcTarget?.student || null}
        classNameLabel={
          slcTarget?.student.classId
            ? (() => {
                const c = classes.find((x) => x.id === slcTarget.student.classId);
                return c ? `${c.name} (${c.section})` : 'Unassigned';
              })()
            : 'Unassigned'
        }
        pendingBalance={slcTarget ? getStudentPendingBalance(slcTarget.student.id) : 0}
        exitReason={slcTarget?.exitReason || 'Left'}
      />

      {/* BLS Cash Record 3-Step Student Admission Wizard (guarded by fees.collect & fees module) */}
      {canUseFeeAdmissionWizard && (
        <StudentAdmissionModal
          isOpen={isAdmissionWizardOpen}
          onClose={() => setIsAdmissionWizardOpen(false)}
          classes={classes}
          existingUsers={allUsers}
          recordedBy={currentUser?.name}
          recordedByRole={currentUser?.role}
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: ['users'] });
            queryClient.invalidateQueries({ queryKey: ['classes'] });
            queryClient.invalidateQueries({ queryKey: ['feeRecords'] });
          }}
        />
      )}
    </div>
  );
}
