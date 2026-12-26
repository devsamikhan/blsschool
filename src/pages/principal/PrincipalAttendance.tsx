import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import {
  AttendanceRecord,
  Class,
  ParentNotification,
  StudentAttendance,
  TeacherClass,
  User,
} from '../../types';
import {
  createAttendance,
  updateAttendance,
  getAllAttendance,
  getAllClasses,
  getAllUsers,
  getAllTeacherClasses,
  getAllParentNotifications,
  createParentNotification,
  recordActivityLog,
} from '../../lib/api';
import { todayLocalYmd } from '../../lib/teacher/teacherScope';
import {
  ATTENDANCE_WINDOW_END_LABEL,
  ATTENDANCE_WINDOW_START_LABEL,
  approveClassAttendanceAndNotifyParents,
  autoStageAttendanceAfterCutoff,
  finalizeQrAttendanceRegisters,
  getAttendanceWindowState,
} from '../../lib/attendance/qrAttendanceEngine';
import { isTeacherAttendanceRecord } from '../../lib/attendance/teacherAttendanceEngine';
import { printHtmlContentSafely } from '../../lib/pdf/printBridge';
import { downloadSmartA4Pdf, formatRoleLabel } from '../../lib/pdf/pythonPrintClient';
import { printWholeSchoolDailyAttendanceReport } from '../../lib/pdf/schoolDailyAttendanceReport';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { EmptyState } from '../../components/ui/EmptyState';
import { AppModal } from '../../components/common/AppModal';
import { SearchBar } from '@/components/common/SearchBar';
import { matchesSmartSearch } from '@/lib/search/smartSearch';
import { QrAttendanceScannerModal } from '../../components/attendance/QrAttendanceScannerModal';
import { AttendanceClosedDialog } from '../../components/attendance/AttendanceClosedDialog';
import { StudentAttendanceHistoryModal } from '../../components/attendance/StudentAttendanceHistoryModal';
import { cn } from '../../lib/utils';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
import { openWhatsApp } from '@/lib/whatsapp';
import { openSms } from '@/lib/sms';
import { toast } from 'sonner';
import {
  Calendar as CalendarIcon,
  Lock,
  Unlock,
  Clock,
  CheckCircle2,
  XCircle,
  Users,
  Phone,
  MessageCircle,
  MessageSquare,
  BellRing,
  Send,
  RotateCcw,
  BookOpen,
  X,
  ChevronRight,
  UserCheck,
  AlertTriangle,
  QrCode,
  Printer,
  FileDown,
  ShieldCheck,
  History,
} from 'lucide-react';

function buildDefaultAbsenteeTemplate(schoolName: string): string {
  const cleanName = (schoolName || '').trim() || 'BLS School';
  return `Assalam-o-Alaikum, [Student Name] (Reg: [RegNo], Class: [ClassName]) is absent today ([Date]). Please inform the school office of the reason. — Principal, ${cleanName}`;
}

function formatWhatsAppDigits(raw?: string): string {
  return normalizeWaDigits(raw);
}

function formatMessageTemplate(
  template: string,
  params: { studentName: string; regNo: string; className: string; date: string }
): string {
  return template
    .replace(/\[Student Name\]/g, params.studentName)
    .replace(/\[RegNo\]/g, params.regNo)
    .replace(/\[ClassName\]/g, params.className)
    .replace(/\[Date\]/g, params.date);
}

interface EnrichedAbsentStudent extends StudentAttendance {
  regDisplay: string;
  callPhone: string;
  waPhone: string;
  fatherName?: string;
  classId: string;
  classLabel: string;
}

type ParentNotificationWithTargetDate = ParentNotification & { targetDate?: string };

const getLocalTodayDate = () => todayLocalYmd();

function getNotificationDateYmd(n: ParentNotificationWithTargetDate): string {
  if (n.targetDate) return n.targetDate;
  if (!n.createdAt) return '';
  const parsed = new Date(n.createdAt);
  return Number.isNaN(parsed.getTime()) ? '' : todayLocalYmd(parsed);
}

function getScanMethodLabel(scanMethod?: StudentAttendance['scanMethod']): string {
  if (scanMethod === 'usb') return 'USB';
  if (scanMethod === 'qr') return 'QR';
  return 'Manual';
}

type ClassApprovalStage = 'approved' | 'pending_principal' | 'open_window' | 'not_started';

function getClassApprovalStage(rec?: AttendanceRecord | null): ClassApprovalStage {
  if (!rec) return 'not_started';
  if (rec.approvalStatus === 'approved') return 'approved';
  if (rec.approvalStatus === 'pending_principal' || rec.isLocked !== false) {
    return 'pending_principal';
  }
  return 'open_window';
}

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function PrincipalAttendance() {
  const { user, activeTenant } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const classIdParam = searchParams.get('classId');
  const filterParam = searchParams.get('filter');
  const tabParam = searchParams.get('tab');
  const detailPanelRef = useRef<HTMLDivElement | null>(null);
  const autoScrolledClassIdRef = useRef<string | null>(null);
  const prevUrlParamsRef = useRef({ tab: tabParam, filter: filterParam });
  const lastTodayRef = useRef<string>(getLocalTodayDate());
  const autoStagedDateRef = useRef<string | null>(null);

  const [attendanceList, setAttendanceList] = useState<AttendanceRecord[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [teacherClasses, setTeacherClasses] = useState<TeacherClass[]>([]);
  const [notifications, setNotifications] = useState<ParentNotification[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [selectedDate, setSelectedDate] = useState(() => getLocalTodayDate());
  const [windowState, setWindowState] = useState(() => getAttendanceWindowState());
  const [editedRecordsByKey, setEditedRecordsByKey] = useState<Record<string, StudentAttendance[]>>({});
  const [isApprovingClassId, setIsApprovingClassId] = useState<string | null>(null);
  const [isApprovingAll, setIsApprovingAll] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(classIdParam);
  const [activeTab, setActiveTab] = useState<'classes' | 'all_absent'>(
    tabParam === 'all_absent' ? 'all_absent' : 'classes'
  );
  const [classStatusFilter, setClassStatusFilter] = useState<
    'all' | 'unsubmitted' | 'in_progress' | 'submitted'
  >(filterParam === 'unsubmitted' ? 'unsubmitted' : 'all');
  const [rosterStatusFilter, setRosterStatusFilter] = useState<
    'all' | 'present' | 'late' | 'leave' | 'absent'
  >('all');
  const [classSearch, setClassSearch] = useState('');
  const [rosterSearch, setRosterSearch] = useState('');
  const [absentSearch, setAbsentSearch] = useState('');
  const activeSchoolName = activeTenant?.schoolName?.trim() || 'BLS School';
  const defaultAbsenteeTemplate = useMemo(
    () => buildDefaultAbsenteeTemplate(activeSchoolName),
    [activeSchoolName]
  );
  const templateTouchedRef = useRef(false);
  const [messageTemplate, setMessageTemplate] = useState(() =>
    buildDefaultAbsenteeTemplate(activeTenant?.schoolName?.trim() || 'BLS School')
  );

  useEffect(() => {
    if (!templateTouchedRef.current) {
      setMessageTemplate(defaultAbsenteeTemplate);
    }
  }, [defaultAbsenteeTemplate]);
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [isBulkSending, setIsBulkSending] = useState(false);
  const [isAllAbsentBulkSending, setIsAllAbsentBulkSending] = useState(false);
  const [skipAlreadyNotified, setSkipAlreadyNotified] = useState(true);
  const [isBulkConfirmOpen, setIsBulkConfirmOpen] = useState(false);
  const [isUnlockConfirmOpen, setIsUnlockConfirmOpen] = useState(false);
  const [isRelockConfirmOpen, setIsRelockConfirmOpen] = useState(false);
  const [sendAlertsOnRelock, setSendAlertsOnRelock] = useState(true);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);
  const [isClosedDialogOpen, setIsClosedDialogOpen] = useState(false);
  const [historyStudent, setHistoryStudent] = useState<{
    student: User;
    classLabel?: string;
  } | null>(null);

  const actorRole = user?.role || 'principal';
  const actorRoleLabel = formatRoleLabel(actorRole);

  const loadData = useCallback(async () => {
    try {
      const [att, cls, usrs, tcs, notifs] = await Promise.all([
        getAllAttendance(),
        getAllClasses(),
        getAllUsers(),
        getAllTeacherClasses(),
        getAllParentNotifications(),
      ]);
      setAttendanceList(att.filter((r) => !isTeacherAttendanceRecord(r)));
      setClasses(cls);
      setUsers(usrs);
      setTeacherClasses(tcs);
      setNotifications(notifs);
    } catch (error) {
      console.error('Failed to load principal attendance data:', error);
      toast.error('Failed to load attendance records.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const loadAttendanceAndNotifications = useCallback(async () => {
    try {
      const [att, notifs] = await Promise.all([
        getAllAttendance(),
        getAllParentNotifications(),
      ]);
      setAttendanceList(att.filter((r) => !isTeacherAttendanceRecord(r)));
      setNotifications(notifs);
    } catch (error) {
      console.error('Failed to refresh attendance and notifications:', error);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Keep morning window state fresh every 30s
  useEffect(() => {
    const refreshWindow = () => setWindowState(getAttendanceWindowState());
    refreshWindow();
    const timer = window.setInterval(refreshWindow, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Midnight date-rollover listener on visibility/focus
  useEffect(() => {
    const checkRollover = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const nextToday = getLocalTodayDate();
      if (nextToday !== lastTodayRef.current) {
        const prevToday = lastTodayRef.current;
        lastTodayRef.current = nextToday;
        setSelectedDate((current) => (current === prevToday ? nextToday : current));
        loadAttendanceAndNotifications();
      }
    };
    window.addEventListener('focus', checkRollover);
    document.addEventListener('visibilitychange', checkRollover);
    return () => {
      window.removeEventListener('focus', checkRollover);
      document.removeEventListener('visibilitychange', checkRollover);
    };
  }, [loadAttendanceAndNotifications]);

  const handleDateChange = useCallback((rawValue: string) => {
    const today = getLocalTodayDate();
    if (!rawValue) {
      setSelectedDate(today);
      return;
    }
    if (rawValue > today) {
      setSelectedDate(today);
      toast.info(`Future dates are not allowed. Reset to today (${today}).`);
      return;
    }
    setSelectedDate(rawValue);
  }, []);

  // Sync ?tab= and ?filter= query params only when they change externally
  useEffect(() => {
    const prev = prevUrlParamsRef.current;
    if (tabParam !== prev.tab) {
      prev.tab = tabParam;
      if (tabParam === 'all_absent') {
        setActiveTab('all_absent');
      }
    }
    if (filterParam !== prev.filter) {
      prev.filter = filterParam;
      if (filterParam === 'unsubmitted') {
        setClassStatusFilter('unsubmitted');
        setActiveTab('classes');
      }
    }
  }, [tabParam, filterParam]);

  // Support ?classId= query param from Dashboard modal and auto-scroll to detail register
  useEffect(() => {
    if (!classIdParam || isLoading || classes.length === 0) return;
    const match = classes.find((c) => c.id === classIdParam);
    if (match) {
      setSelectedClassId(match.id);
      setActiveTab('classes');
      if (autoScrolledClassIdRef.current !== match.id) {
        autoScrolledClassIdRef.current = match.id;
        requestAnimationFrame(() => {
          setTimeout(() => {
            detailPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 80);
        });
      }
    }
  }, [classIdParam, isLoading, classes]);

  const handleSelectClass = useCallback(
    (classId: string | null) => {
      setSelectedClassId(classId);
      setRosterStatusFilter('all');
      setRosterSearch('');
      const next = new URLSearchParams(searchParams);
      next.delete('tab');
      if (classId) {
        next.set('classId', classId);
      } else {
        next.delete('classId');
      }
      setSearchParams(next, { replace: true });
      if (classId) {
        requestAnimationFrame(() => {
          setTimeout(() => {
            detailPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 60);
        });
      }
    },
    [searchParams, setSearchParams]
  );

  const handleSwitchTab = useCallback(
    (nextTab: 'classes' | 'all_absent') => {
      setActiveTab(nextTab);
      const next = new URLSearchParams(searchParams);
      if (nextTab === 'all_absent') {
        next.set('tab', 'all_absent');
      } else {
        next.delete('tab');
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const handleFilterChange = useCallback(
    (nextFilter: 'all' | 'unsubmitted' | 'in_progress' | 'submitted') => {
      setClassStatusFilter(nextFilter);
      const next = new URLSearchParams(searchParams);
      if (nextFilter === 'unsubmitted') {
        next.set('filter', 'unsubmitted');
      } else {
        next.delete('filter');
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams]
  );

  useEventListener(EVENTS.ATTENDANCE_CHANGE, loadAttendanceAndNotifications);
  useEventListener(EVENTS.CLASS_CHANGE, loadData);
  useEventListener(EVENTS.USER_CHANGE, loadData);
  useEventListener(EVENTS.PARENT_NOTIFICATION_CHANGE, loadAttendanceAndNotifications);

  const activeStudents = useMemo(
    () =>
      users.filter(
        (u) =>
          u.role === 'student' &&
          !u.isArchived &&
          u.status !== 'inactive' &&
          (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
      ),
    [users]
  );

  const schoolDisplayName = useMemo(
    () => {
      const tenantKey = activeTenant?.id ? `bls_school_name_${activeTenant.id}` : 'bls_school_name';
      return (
        activeTenant?.schoolName?.trim() ||
        (typeof localStorage !== 'undefined' &&
          (localStorage.getItem(tenantKey)?.trim() ||
            (!activeTenant?.id ? localStorage.getItem('bls_school_name')?.trim() : null))) ||
        'Bismillah Logical School (BLS)'
      );
    },
    [activeTenant?.id, activeTenant?.schoolName]
  );

  const schoolLogoUrl = useMemo(() => activeTenant?.logoUrl?.trim() || undefined, [activeTenant?.logoUrl]);

  const openStudentHistory = useCallback(
    (
      studentId: string,
      fallbackName: string,
      opts?: {
        regNo?: string;
        phone?: string;
        whatsappPhone?: string;
        classId?: string;
        classLabel?: string;
      }
    ) => {
      const matchedUser = users.find((u) => u.id === studentId);
      const studentObj: User =
        matchedUser ||
        ({
          id: studentId,
          schoolId: opts?.regNo || studentId,
          regNo: opts?.regNo || '',
          name: fallbackName,
          email: '',
          role: 'student',
          classId: opts?.classId || '',
          phone: opts?.phone || '',
          whatsappPhone: opts?.whatsappPhone || opts?.phone || '',
          createdAt: '',
        } as User);
      setHistoryStudent({
        student: studentObj,
        classLabel: opts?.classLabel,
      });
    },
    [users]
  );

  // Auto-stage unsubmitted / open morning registers once at/after 09:30 AM cutoff without sending parent reports prematurely
  useEffect(() => {
    const today = getLocalTodayDate();
    if (isLoading || !user || selectedDate !== today) return;
    if (classes.length === 0 || activeStudents.length === 0) return;
    if (!windowState.isAfterCutoff) return;
    if (autoStagedDateRef.current === today) return;

    autoStagedDateRef.current = today;
    let cancelled = false;

    void (async () => {
      try {
        const res = await autoStageAttendanceAfterCutoff({
          date: today,
          classList: classes,
          students: users,
          existingAttendance: attendanceList,
          actor: { id: user.id, name: user.name, role: user.role },
        });
        if (!cancelled && res.stagedCount > 0) {
          await loadAttendanceAndNotifications();
          toast.info(
            `09:30 AM cutoff reached — staged ${res.stagedCount} class register(s) for Principal Approval.`
          );
        }
      } catch (err) {
        if (!cancelled) {
          autoStagedDateRef.current = null;
          console.error('Auto-stage after cutoff failed:', err);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isLoading,
    user,
    selectedDate,
    classes,
    activeStudents.length,
    users,
    attendanceList,
    windowState.isAfterCutoff,
    loadAttendanceAndNotifications,
  ]);

  const teachers = useMemo(() => users.filter((u) => u.role === 'teacher' && !u.isArchived), [users]);

  const dateAttendanceByClass = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    attendanceList
      .filter((a) => a.date === selectedDate)
      .forEach((rec) => {
        if (!map.has(rec.classId)) {
          map.set(rec.classId, rec);
        }
      });
    return map;
  }, [attendanceList, selectedDate]);

  const resolveClassTeachersInfo = useCallback(
    (cls: Class, record?: AttendanceRecord): { names: string; primaryName: string; waDigits: string } => {
      const matchedTeachers: User[] = [];
      const seenIds = new Set<string>();

      teacherClasses.forEach((t) => {
        const cid = typeof t.classId === 'object' ? (t.classId as { classId?: string })?.classId : t.classId;
        if (cid === cls.id) {
          const tid = typeof t.teacherId === 'object' ? (t.teacherId as { teacherId?: string })?.teacherId : t.teacherId;
          const found = teachers.find((usr) => usr.id === tid);
          if (found && !seenIds.has(found.id)) {
            seenIds.add(found.id);
            matchedTeachers.push(found);
          }
        }
      });

      if (cls.teacherId && !seenIds.has(cls.teacherId)) {
        const clsTeacher =
          teachers.find((usr) => usr.id === cls.teacherId) ||
          users.find((usr) => usr.id === cls.teacherId && !usr.isArchived);
        if (clsTeacher) {
          seenIds.add(clsTeacher.id);
          matchedTeachers.push(clsTeacher);
        }
      }

      teachers.forEach((t) => {
        if (t.classId === cls.id && !seenIds.has(t.id)) {
          seenIds.add(t.id);
          matchedTeachers.push(t);
        }
      });

      let waDigits = '';
      for (const teacher of matchedTeachers) {
        for (const candidate of [teacher.whatsappPhone, teacher.phone]) {
          const digits = formatWhatsAppDigits(formatPkPhone(candidate) || candidate);
          if (digits) {
            waDigits = digits;
            break;
          }
        }
        if (waDigits) break;
      }

      if (matchedTeachers.length > 0) {
        return {
          names: matchedTeachers.map((t) => t.name).join(', '),
          primaryName: matchedTeachers[0].name,
          waDigits,
        };
      }

      if (record?.markedByName) {
        return {
          names: record.markedByName,
          primaryName: record.markedByName,
          waDigits,
        };
      }
      if (record?.markedBy) {
        const marker = users.find((u) => u.id === record.markedBy);
        if (marker) {
          let markerWa = waDigits;
          if (!markerWa) {
            for (const candidate of [marker.whatsappPhone, marker.phone]) {
              const digits = formatWhatsAppDigits(formatPkPhone(candidate) || candidate);
              if (digits) {
                markerWa = digits;
                break;
              }
            }
          }
          return {
            names: marker.name,
            primaryName: marker.name,
            waDigits: markerWa,
          };
        }
      }

      return { names: 'Unassigned', primaryName: 'Class Teacher', waDigits: '' };
    },
    [users, teacherClasses, teachers]
  );

  const resolveClassTeacherName = useCallback(
    (cls: Class, record?: AttendanceRecord): string => {
      return resolveClassTeachersInfo(cls, record).names;
    },
    [resolveClassTeachersInfo]
  );

  const handleNudgeTeacherWhatsApp = async (cls: Class, teacherInfo: { names: string; primaryName: string; waDigits: string }) => {
    if (!teacherInfo.waDigits) {
      toast.error(`No valid phone/WhatsApp number found for ${teacherInfo.names}.`);
      return;
    }
    const classLabel = `Grade ${cls.name}${cls.section ? ` (${cls.section})` : ''}`;
    const reminderText = `Assalam-o-Alaikum ${teacherInfo.primaryName}, reminder from Principal Office: please submit the attendance register for ${classLabel} (${selectedDate}) at your earliest.`;
    const waRes = await openWhatsApp({
      phone: teacherInfo.waDigits,
      message: reminderText,
      recipientName: teacherInfo.primaryName,
      requirePhone: true,
    });
    if (waRes.opened) {
      toast.success(`WhatsApp reminder opened for ${teacherInfo.primaryName}.`);
    }
  };

  // School-wide totals for selectedDate (distinguishes Locked/Submitted vs In Progress/Unlocked vs Pending)
  const schoolTotals = useMemo(() => {
    let submittedClasses = 0;
    let inProgressClasses = 0;
    let totalPresent = 0;
    let totalLate = 0;
    let totalLeave = 0;
    let totalAbsent = 0;
    let rateDenominator = 0;

    classes.forEach((cls) => {
      const rec = dateAttendanceByClass.get(cls.id);
      if (rec) {
        if (rec.isLocked !== false) {
          submittedClasses += 1;
        } else {
          inProgressClasses += 1;
        }
        const recs = rec.records || [];
        const p = recs.filter((r) => r.status === 'present').length;
        const l = recs.filter((r) => r.status === 'late').length;
        const lv = recs.filter((r) => r.status === 'leave').length;
        const a = recs.filter((r) => r.status === 'absent').length;
        const enrolled = activeStudents.filter((s) => s.classId === cls.id).length;

        totalPresent += p;
        totalLate += l;
        totalLeave += lv;
        totalAbsent += a;
        rateDenominator += Math.max(enrolled, p + l + lv + a);
      }
    });

    const rate =
      rateDenominator > 0
        ? Math.round(((totalPresent + totalLate) / rateDenominator) * 100)
        : 0;

    return {
      totalClasses: classes.length,
      submittedClasses,
      inProgressClasses,
      totalPresent,
      totalLate,
      totalLeave,
      totalAbsent,
      rate,
    };
  }, [classes, dateAttendanceByClass, activeStudents]);

  // Repeated absence frequency bounded to rolling 30-day window <= selectedDate, deduplicated by (studentId, date)
  const repeatAbsenceCountByStudent = useMemo(() => {
    const [y, m, d] = selectedDate.split('-').map(Number);
    const cutoffYmd = todayLocalYmd(new Date(y, m - 1, d - 29));
    const absentDatesByStudent = new Map<string, Set<string>>();
    attendanceList.forEach((rec) => {
      if (!rec.date || rec.date < cutoffYmd || rec.date > selectedDate) return;
      (rec.records || []).forEach((st) => {
        if (st.status === 'absent') {
          let dates = absentDatesByStudent.get(st.studentId);
          if (!dates) {
            dates = new Set<string>();
            absentDatesByStudent.set(st.studentId, dates);
          }
          dates.add(rec.date);
        }
      });
    });
    const counts = new Map<string, number>();
    absentDatesByStudent.forEach((dates, studentId) => {
      counts.set(studentId, dates.size);
    });
    return counts;
  }, [attendanceList, selectedDate]);

  const selectedClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) || null,
    [classes, selectedClassId]
  );

  const selectedRecord = useMemo(
    () => (selectedClassId ? dateAttendanceByClass.get(selectedClassId) || null : null),
    [selectedClassId, dateAttendanceByClass]
  );

  const getEffectiveRecordsForClass = useCallback(
    (cls: Class, rec: AttendanceRecord | null): StudentAttendance[] => {
      const editKey = `${selectedDate}::${cls.id}`;
      const edited = editedRecordsByKey[editKey];
      if (edited) return edited;

      const classStudents = activeStudents.filter((s) => s.classId === cls.id);
      if (!rec) {
        return classStudents.map((s) => ({
          studentId: s.id,
          studentName: s.name,
          regNo: s.regNo || s.schoolId || '',
          phone: formatPkPhone(s.phone) || s.phone || '',
          whatsappPhone:
            formatPkPhone(s.whatsappPhone || s.phone) || s.whatsappPhone || s.phone || '',
          status: 'absent',
        }));
      }

      if (classStudents.length === 0) {
        return rec.records || [];
      }

      const existingById = new Map<string, StudentAttendance>();
      (rec.records || []).forEach((r) => existingById.set(r.studentId, r));
      return classStudents.map((s) => {
        const prev = existingById.get(s.id);
        if (prev) return prev;
        return {
          studentId: s.id,
          studentName: s.name,
          regNo: s.regNo || s.schoolId || '',
          phone: formatPkPhone(s.phone) || s.phone || '',
          whatsappPhone:
            formatPkPhone(s.whatsappPhone || s.phone) || s.whatsappPhone || s.phone || '',
          status: 'absent',
        };
      });
    },
    [selectedDate, editedRecordsByKey, activeStudents]
  );

  const selectedEffectiveRecords = useMemo(() => {
    if (!selectedClass) return [];
    return getEffectiveRecordsForClass(selectedClass, selectedRecord);
  }, [selectedClass, selectedRecord, getEffectiveRecordsForClass]);

  const hasUnsavedRosterEdits = useMemo(() => {
    if (!selectedClass) return false;
    return Boolean(editedRecordsByKey[`${selectedDate}::${selectedClass.id}`]);
  }, [selectedClass, selectedDate, editedRecordsByKey]);

  const handleAdjustStudentStatus = useCallback(
    (
      cls: Class,
      rec: AttendanceRecord | null,
      studentId: string,
      nextStatus: 'present' | 'absent' | 'late' | 'leave'
    ) => {
      if (rec?.approvalStatus === 'approved') {
        toast.info('This register is already approved. Unlock it first to modify statuses.');
        return;
      }
      const currentWindow = getAttendanceWindowState();
      setWindowState(currentWindow);
      if (!currentWindow.isOpen) {
        setIsClosedDialogOpen(true);
        return;
      }
      const key = `${selectedDate}::${cls.id}`;
      setEditedRecordsByKey((prev) => {
        const base = prev[key] || getEffectiveRecordsForClass(cls, rec);
        const updated = base.map((entry) => {
          if (entry.studentId !== studentId) return entry;
          if (nextStatus === 'absent' || nextStatus === 'leave') {
            const { checkInTime: _ct, scanMethod: _sm, ...rest } = entry;
            return { ...rest, status: nextStatus };
          }
          return {
            ...entry,
            status: nextStatus,
            scanMethod: entry.scanMethod || ('manual' as const),
          };
        });
        return { ...prev, [key]: updated };
      });
    },
    [selectedDate, getEffectiveRecordsForClass]
  );

  const selectedClassLabel = useMemo(() => {
    if (!selectedClass) return '';
    return `Grade ${selectedClass.name}${selectedClass.section ? ` (${selectedClass.section})` : ''}`;
  }, [selectedClass]);

  const presentStudents = useMemo(
    () => selectedEffectiveRecords.filter((r) => r.status === 'present'),
    [selectedEffectiveRecords]
  );

  const lateStudents = useMemo(
    () => selectedEffectiveRecords.filter((r) => r.status === 'late'),
    [selectedEffectiveRecords]
  );

  const leaveStudents = useMemo(
    () => selectedEffectiveRecords.filter((r) => r.status === 'leave'),
    [selectedEffectiveRecords]
  );

  const filteredRosterRecords = useMemo(() => {
    const byStatus =
      rosterStatusFilter === 'all'
        ? selectedEffectiveRecords
        : selectedEffectiveRecords.filter((r) => r.status === rosterStatusFilter);
    if (!rosterSearch.trim()) return byStatus;
    return byStatus.filter((r) => {
      const u = users.find((usr) => usr.id === r.studentId);
      const reg = r.regNo || u?.regNo || u?.schoolId || '';
      return matchesSmartSearch(
        [
          { value: r.studentName, weight: 1.3 },
          { value: reg, weight: 1.4, isId: true },
          { value: u?.schoolId, weight: 1.3, isId: true },
          { value: u?.fatherName, weight: 1.1 },
          { value: r.phone || u?.phone, weight: 1.2, isPhone: true },
          { value: r.whatsappPhone || u?.whatsappPhone, weight: 1.2, isPhone: true },
        ],
        rosterSearch
      );
    });
  }, [selectedEffectiveRecords, rosterStatusFilter, rosterSearch, users]);

  const enrichAbsentStudent = useCallback(
    (r: StudentAttendance, cls: Class): EnrichedAbsentStudent => {
      const studentUser = users.find((u) => u.id === r.studentId);
      const parentUser = users.find(
        (u) => u.role === 'parent' && u.studentIds?.includes(r.studentId)
      );
      const callPhone = formatPkPhone(r.phone || studentUser?.phone || parentUser?.phone || '');
      const waPhone = formatPkPhone(
        r.whatsappPhone ||
        studentUser?.whatsappPhone ||
        parentUser?.whatsappPhone ||
        parentUser?.phone ||
        callPhone
      );
      const regDisplay = r.regNo || studentUser?.regNo || studentUser?.schoolId || 'N/A';
      const classLabel = `Grade ${cls.name}${cls.section ? ` (${cls.section})` : ''}`;
      return {
        ...r,
        regDisplay,
        callPhone,
        waPhone,
        fatherName: studentUser?.fatherName || parentUser?.name,
        classId: cls.id,
        classLabel,
      };
    },
    [users]
  );

  const absentStudents: EnrichedAbsentStudent[] = useMemo(() => {
    if (!selectedClass || (!selectedRecord && !hasUnsavedRosterEdits)) return [];
    return selectedEffectiveRecords
      .filter((r) => r.status === 'absent')
      .map((r) => enrichAbsentStudent(r, selectedClass));
  }, [selectedClass, selectedRecord, hasUnsavedRosterEdits, selectedEffectiveRecords, enrichAbsentStudent]);

  const allAbsentForDate: EnrichedAbsentStudent[] = useMemo(() => {
    const list: EnrichedAbsentStudent[] = [];
    classes.forEach((cls) => {
      const rec = dateAttendanceByClass.get(cls.id);
      if (!rec) return;
      (rec.records || [])
        .filter((r) => r.status === 'absent')
        .forEach((r) => list.push(enrichAbsentStudent(r, cls)));
    });
    return list;
  }, [classes, dateAttendanceByClass, enrichAbsentStudent]);

  const filteredAllAbsent = useMemo(() => {
    if (!absentSearch.trim()) return allAbsentForDate;
    return allAbsentForDate.filter((s) =>
      matchesSmartSearch(
        [
          { value: s.studentName, weight: 1.3 },
          { value: s.regDisplay, weight: 1.4, isId: true },
          { value: s.classLabel, weight: 1.0 },
          { value: s.fatherName, weight: 1.1 },
          { value: s.callPhone, weight: 1.25, isPhone: true },
          { value: s.waPhone, weight: 1.25, isPhone: true },
        ],
        absentSearch
      )
    );
  }, [allAbsentForDate, absentSearch]);

  const getPrincipalSentLogsForStudent = useCallback(
    (studentId: string, channelFilter?: 'push' | 'whatsapp') =>
      (notifications as ParentNotificationWithTargetDate[]).filter((n) => {
        if (
          n.studentId !== studentId ||
          !['principal', 'vice_principal'].includes(n.senderRole) ||
          n.type !== 'absent'
        ) {
          return false;
        }
        if (channelFilter === 'push' && n.channel && n.channel !== 'push') return false;
        if (channelFilter === 'whatsapp' && n.channel !== 'whatsapp') return false;
        return getNotificationDateYmd(n) === selectedDate;
      }),
    [notifications, selectedDate]
  );

  const buildStudentNoticeText = useCallback(
    (student: EnrichedAbsentStudent) =>
      formatMessageTemplate(messageTemplate, {
        studentName: student.studentName,
        regNo: student.regDisplay,
        className: student.classLabel || selectedClassLabel,
        date: selectedDate,
      }),
    [messageTemplate, selectedClassLabel, selectedDate]
  );

  const templatePreviewText = useMemo(() => {
    const sample = filteredAllAbsent[0] || allAbsentForDate[0] || absentStudents[0];
    return formatMessageTemplate(messageTemplate, {
      studentName: sample?.studentName || 'Ahmed Raza',
      regNo: sample?.regDisplay || 'BLS-2026-001',
      className: sample?.classLabel || selectedClassLabel || 'Grade 9 (A)',
      date: selectedDate,
    });
  }, [messageTemplate, filteredAllAbsent, allAbsentForDate, absentStudents, selectedClassLabel, selectedDate]);

  const handleSendWhatsAppNotice = async (student: EnrichedAbsentStudent) => {
    const digits = formatWhatsAppDigits(student.waPhone || student.callPhone);
    if (!digits) {
      toast.error(`No valid phone/WhatsApp number found for ${student.studentName}.`);
      return;
    }

    const msg = buildStudentNoticeText(student);
    const waRes = await openWhatsApp({
      phone: digits,
      message: msg,
      recipientName: student.studentName,
      requirePhone: true,
    });

    try {
      setSendingKey(`wa-${student.studentId}`);
      await createParentNotification({
        studentId: student.studentId,
        studentName: student.studentName,
        studentRegNo: student.regDisplay,
        classId: student.classId,
        className: student.classLabel,
        title: `${actorRoleLabel} Absentee Notice (WhatsApp)`,
        message: msg,
        type: 'absent',
        senderName: user?.name || actorRoleLabel,
        senderRole: actorRole,
        channel: 'whatsapp',
        targetDate: selectedDate,
        isRead: false,
        createdAt: new Date().toISOString(),
      } as Omit<ParentNotificationWithTargetDate, 'id'> as Omit<ParentNotification, 'id'>);
      if (waRes.opened) {
        toast.success(`WhatsApp notice opened & logged for ${student.studentName}.`);
      } else {
        toast.info(`Notice logged for ${student.studentName}. WhatsApp could not open automatically — message copied if available.`);
      }
    } catch {
      toast.error(
        waRes.opened
          ? 'WhatsApp opened, but failed to log notice history.'
          : 'WhatsApp could not open and failed to log notice history.'
      );
    } finally {
      setSendingKey(null);
    }
  };

  const handleSendSmsNotice = async (student: EnrichedAbsentStudent) => {
    const phone = student.callPhone || student.waPhone;
    const msg = buildStudentNoticeText(student);
    await openSms({
      phone,
      message: msg,
      recipientName: student.studentName,
    });
  };

  const handleSendPushNotice = async (student: EnrichedAbsentStudent) => {
    const msg = buildStudentNoticeText(student);
    try {
      setSendingKey(`push-${student.studentId}`);
      await createParentNotification({
        studentId: student.studentId,
        studentName: student.studentName,
        studentRegNo: student.regDisplay,
        classId: student.classId,
        className: student.classLabel,
        title: `${actorRoleLabel} Absentee Notice`,
        message: msg,
        type: 'absent',
        senderName: user?.name || actorRoleLabel,
        senderRole: actorRole,
        channel: 'push',
        targetDate: selectedDate,
        isRead: false,
        createdAt: new Date().toISOString(),
      } as Omit<ParentNotificationWithTargetDate, 'id'> as Omit<ParentNotification, 'id'>);
      toast.success(`Push notice sent to ${student.studentName}'s Parent App.`);
    } catch {
      toast.error(`Failed to send push notice for ${student.studentName}.`);
    } finally {
      setSendingKey(null);
    }
  };

  const bulkTargetStudents = useMemo(() => {
    if (!skipAlreadyNotified) return absentStudents;
    return absentStudents.filter(
      (s) => getPrincipalSentLogsForStudent(s.studentId, 'push').length === 0
    );
  }, [absentStudents, skipAlreadyNotified, getPrincipalSentLogsForStudent]);

  const alreadyPushNotifiedCount = useMemo(
    () =>
      absentStudents.filter(
        (s) => getPrincipalSentLogsForStudent(s.studentId, 'push').length > 0
      ).length,
    [absentStudents, getPrincipalSentLogsForStudent]
  );

  const unnotifiedAllAbsent = useMemo(
    () =>
      allAbsentForDate.filter(
        (s) => getPrincipalSentLogsForStudent(s.studentId, 'push').length === 0
      ),
    [allAbsentForDate, getPrincipalSentLogsForStudent]
  );

  const allAbsentNotifiedCount = allAbsentForDate.length - unnotifiedAllAbsent.length;

  const teacherNamesByClassId = useMemo(() => {
    const userById = new Map(users.map((u) => [u.id, u]));
    const map = new Map<string, string[]>();
    const add = (cid: string | undefined, name: string | undefined) => {
      if (!cid || !name) return;
      const arr = map.get(cid) || [];
      if (!arr.includes(name)) arr.push(name);
      map.set(cid, arr);
    };
    users.forEach((u) => {
      if (u.role === 'teacher' && !u.isArchived && u.classId) add(u.classId, u.name);
    });
    teacherClasses.forEach((tc) => {
      const tid = typeof tc.teacherId === 'object' && tc.teacherId !== null
        ? String((tc.teacherId as Record<string, unknown>).id ?? '')
        : String(tc.teacherId || '');
      const cid = typeof tc.classId === 'object' && tc.classId !== null
        ? String((tc.classId as Record<string, unknown>).id ?? '')
        : String(tc.classId || '');
      const t = userById.get(tid);
      if (t && !t.isArchived) add(cid, t.name);
    });
    return map;
  }, [users, teacherClasses]);

  const filteredClassesList = useMemo(() => {
    let base = classes;
    if (classStatusFilter === 'unsubmitted') {
      base = classes.filter((cls) => {
        const rec = dateAttendanceByClass.get(cls.id);
        return getClassApprovalStage(rec) !== 'approved';
      });
    } else if (classStatusFilter === 'in_progress') {
      base = classes.filter((cls) => {
        const rec = dateAttendanceByClass.get(cls.id);
        return getClassApprovalStage(rec) === 'open_window';
      });
    } else if (classStatusFilter === 'submitted') {
      base = classes.filter((cls) => {
        const rec = dateAttendanceByClass.get(cls.id);
        return getClassApprovalStage(rec) === 'approved';
      });
    }
    if (!classSearch.trim()) return base;
    return base.filter((cls) => {
      const tNames = (teacherNamesByClassId.get(cls.id) || []).join(' ');
      return matchesSmartSearch(
        [
          { value: cls.name, weight: 1.4 },
          { value: cls.section, weight: 1.2 },
          { value: `${cls.name} ${cls.section}`, weight: 1.5 },
          { value: `Class ${cls.name} ${cls.section}`, weight: 1.3 },
          { value: `Grade ${cls.name} ${cls.section}`, weight: 1.3 },
          { value: `Grade ${cls.name} (${cls.section})`, weight: 1.3 },
          { value: tNames, weight: 1.1 },
        ],
        classSearch
      );
    });
  }, [classes, classStatusFilter, dateAttendanceByClass, classSearch, teacherNamesByClassId]);

  const approvalCounts = useMemo(() => {
    let approved = 0;
    let pendingPrincipal = 0;
    let openWindow = 0;
    let notStarted = 0;
    const pendingClassIds: string[] = [];

    classes.forEach((cls) => {
      const rec = dateAttendanceByClass.get(cls.id);
      const stage = getClassApprovalStage(rec);
      const enrolled = activeStudents.filter((s) => s.classId === cls.id).length;
      if (stage === 'approved') {
        approved += 1;
      } else if (stage === 'pending_principal') {
        pendingPrincipal += 1;
        pendingClassIds.push(cls.id);
      } else if (stage === 'open_window') {
        openWindow += 1;
        if (windowState.isAfterCutoff && selectedDate === getLocalTodayDate() && enrolled > 0) {
          pendingClassIds.push(cls.id);
        }
      } else {
        notStarted += 1;
        if (windowState.isAfterCutoff && selectedDate === getLocalTodayDate() && enrolled > 0) {
          pendingClassIds.push(cls.id);
        }
      }
    });

    return {
      approved,
      pendingPrincipal,
      openWindow,
      notStarted,
      pendingClassIds,
    };
  }, [classes, dateAttendanceByClass, activeStudents, windowState.isAfterCutoff, selectedDate]);

  const unsubmittedClassesCount = Math.max(0, classes.length - approvalCounts.approved);

  const persistPendingRosterEdits = useCallback(
    async (targetClassIds: string[]) => {
      if (!user) return;
      for (const cid of targetClassIds) {
        const key = `${selectedDate}::${cid}`;
        const edited = editedRecordsByKey[key];
        if (!edited) continue;

        const cls = classes.find((c) => c.id === cid);
        const classLabel = cls
          ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}`
          : 'Class';
        const existingRec = dateAttendanceByClass.get(cid);
        const nowIso = new Date().toISOString();

        if (existingRec) {
          if (existingRec.isLocked !== false) {
            await updateAttendance(existingRec.id, { isLocked: false });
          }
          await updateAttendance(existingRec.id, {
            records: edited,
            markedBy: existingRec.markedBy || user.id,
            markedByName: existingRec.markedByName || user.name,
          });
        } else {
          await createAttendance({
            classId: cid,
            className: classLabel,
            date: selectedDate,
            records: edited,
            markedBy: user.id,
            markedByName: user.name,
            isLocked: false,
            approvalStatus: 'pending_principal',
            submittedAt: nowIso,
            createdAt: nowIso,
          });
        }
      }
    },
    [user, selectedDate, editedRecordsByKey, classes, dateAttendanceByClass]
  );

  const handleApproveSingleClass = async (cls: Class) => {
    if (!user) return;
    try {
      setIsApprovingClassId(cls.id);
      await persistPendingRosterEdits([cls.id]);
      const result = await approveClassAttendanceAndNotifyParents({
        classIds: [cls.id],
        date: selectedDate,
        classList: classes,
        students: users,
        existingAttendance: attendanceList,
        actor: { id: user.id, name: user.name, role: user.role },
      });

      setEditedRecordsByKey((prev) => {
        const next = { ...prev };
        delete next[`${selectedDate}::${cls.id}`];
        return next;
      });

      await recordActivityLog({
        action: `Principal approved attendance & dispatched parent reports for ${cls.name}${cls.section ? ` (${cls.section})` : ''} (${selectedDate})`,
        user: user.name,
        role: user.role || 'principal',
        type: 'system',
        metadata: {
          classId: cls.id,
          date: selectedDate,
          notificationsSent: result.notificationsSent,
        },
      }).catch(() => {});

      await loadAttendanceAndNotifications();
      toast.success(
        result.notificationsSent > 0
          ? `Approved ${cls.name}${cls.section ? ` (${cls.section})` : ''} & sent ${result.notificationsSent} Parent Report(s).`
          : `Approved ${cls.name}${cls.section ? ` (${cls.section})` : ''} attendance register.`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to approve class attendance.');
    } finally {
      setIsApprovingClassId(null);
    }
  };

  const handleApproveAllPendingClasses = async () => {
    if (!user || approvalCounts.pendingClassIds.length === 0) return;
    try {
      setIsApprovingAll(true);
      await persistPendingRosterEdits(approvalCounts.pendingClassIds);
      const result = await approveClassAttendanceAndNotifyParents({
        classIds: approvalCounts.pendingClassIds,
        date: selectedDate,
        classList: classes,
        students: users,
        existingAttendance: attendanceList,
        actor: { id: user.id, name: user.name, role: user.role },
      });

      setEditedRecordsByKey((prev) => {
        const next = { ...prev };
        approvalCounts.pendingClassIds.forEach((cid) => {
          delete next[`${selectedDate}::${cid}`];
        });
        return next;
      });

      await recordActivityLog({
        action: `Principal bulk-approved ${result.approvedCount} class register(s) & notified ${result.notificationsSent} parent(s) for ${selectedDate}`,
        user: user.name,
        role: user.role || 'principal',
        type: 'system',
        metadata: {
          classIds: result.approvedClassIds,
          date: selectedDate,
          notificationsSent: result.notificationsSent,
        },
      }).catch(() => {});

      await loadAttendanceAndNotifications();
      toast.success(
        `Approved ${result.approvedCount} class(es) & sent ${result.notificationsSent} Parent Daily Report(s).`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to bulk-approve pending classes.');
    } finally {
      setIsApprovingAll(false);
    }
  };

  const handlePrintWholeSchoolA4Report = useCallback(() => {
    const approvalLabel =
      classes.length > 0 && approvalCounts.approved === classes.length
        ? `All ${classes.length} Classes Approved`
        : `${approvalCounts.approved}/${classes.length} Approved`;
    const res = printWholeSchoolDailyAttendanceReport({
      schoolName: schoolDisplayName,
      schoolLogoUrl,
      date: selectedDate,
      classes,
      students: users,
      attendanceRecords: attendanceList,
      printedByName: user?.name || actorRoleLabel,
      printedByRole: actorRoleLabel,
      approvalLabel,
    });
    if (res.method === 'download') {
      toast.info('Direct print unavailable — downloaded single-A4 whole-school attendance report.');
    } else if (res.ok) {
      toast.success(`Prepared single-A4 whole-school report for ${selectedDate}.`);
    } else {
      toast.error('Unable to start printing on this device.');
    }
  }, [
    classes,
    approvalCounts.approved,
    schoolDisplayName,
    schoolLogoUrl,
    selectedDate,
    users,
    attendanceList,
    user?.name,
    actorRoleLabel,
  ]);

  const handlePrintClassAttendanceReport = () => {
    if (!selectedClass) return;
    const rows = selectedEffectiveRecords;
    const enrolled = rows.length;
    const presentCnt = rows.filter((r) => r.status === 'present').length;
    const lateCnt = rows.filter((r) => r.status === 'late').length;
    const leaveCnt = rows.filter((r) => r.status === 'leave').length;
    const absentCnt = rows.filter((r) => r.status === 'absent').length;
    const ratePct = enrolled > 0 ? Math.round(((presentCnt + lateCnt) / enrolled) * 100) : 0;

    const printedBy = `${user?.name || actorRoleLabel} (${actorRoleLabel})`;
    const printedAt = new Date().toLocaleString('en-GB');
    const teacherName = resolveClassTeacherName(selectedClass, selectedRecord || undefined);
    const approvalStamp =
      selectedRecord?.approvalStatus === 'approved'
        ? `Approved By: ${selectedRecord.approvedByName || user?.name || 'Principal'} (${selectedRecord.approvedAt ? new Date(selectedRecord.approvedAt).toLocaleString('en-GB') : selectedDate})`
        : 'Status: Pending Principal Approval';

    const rowsHtml = rows
      .map((entry, idx) => {
        const u = users.find((usr) => usr.id === entry.studentId);
        const regNo = entry.regNo || u?.regNo || u?.schoolId || '—';
        const father = u?.fatherName || '—';
        const isPresentOrLate = entry.status === 'present' || entry.status === 'late';
        const checkIn = isPresentOrLate && entry.checkInTime ? `${getScanMethodLabel(entry.scanMethod)} ${entry.checkInTime}` : '—';
        const badgeColor =
          entry.status === 'present'
            ? '#047857;background:#ecfdf5;border:1px solid #a7f3d0'
            : entry.status === 'late'
            ? '#b45309;background:#fffbeb;border:1px solid #fde68a'
            : entry.status === 'leave'
            ? '#0369a1;background:#f0f9ff;border:1px solid #bae6fd'
            : '#be123c;background:#fff1f2;border:1px solid #fecdd3';
        return `
          <tr>
            <td style="text-align:center;color:#64748b">${idx + 1}</td>
            <td style="font-weight:600;color:#0f172a">${escapeHtml(entry.studentName)}</td>
            <td style="font-family:monospace;color:#334155">${escapeHtml(regNo)}</td>
            <td style="color:#475569">${escapeHtml(father)}</td>
            <td style="text-align:center"><span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:700;text-transform:uppercase;color:${badgeColor}">${escapeHtml(entry.status)}</span></td>
            <td style="color:#334155">${escapeHtml(checkIn)}</td>
          </tr>`;
      })
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(selectedClassLabel)} Attendance Report (${escapeHtml(selectedDate)})</title>
  <style>
    @page { size: A4 portrait; margin: 14mm; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #0f172a; margin: 0; font-size: 12px; }
    .header { background: #0f172a; color: #fff; padding: 14px 18px; border-radius: 8px; display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
    .header h1 { margin: 0; font-size: 16px; letter-spacing: 0.2px; }
    .header p { margin: 4px 0 0; font-size: 11px; color: #cbd5e1; }
    .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 12px 0; }
    .meta-box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; background: #f8fafc; font-size: 11px; }
    .kpis { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; margin: 12px 0; }
    .kpi { border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px; text-align: center; background: #fff; }
    .kpi .lbl { font-size: 9px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .kpi .val { font-size: 15px; font-weight: 800; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 11px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
    th { background: #e2e8f0; font-size: 10px; text-transform: uppercase; color: #0f172a; }
    tr:nth-child(even) td { background: #f8fafc; }
    .footer { margin-top: 16px; padding-top: 8px; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; font-size: 10px; color: #475569; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${escapeHtml(schoolDisplayName)}</h1>
      <p>Official Class Attendance Report &bull; ${escapeHtml(selectedClassLabel)}</p>
    </div>
    <div style="text-align:right;font-size:11px">
      <div><strong>Date:</strong> ${escapeHtml(selectedDate)}</div>
      <div><strong>Window:</strong> ${ATTENDANCE_WINDOW_START_LABEL} – ${ATTENDANCE_WINDOW_END_LABEL}</div>
    </div>
  </div>
  <div class="meta">
    <div class="meta-box"><strong>Class Teacher:</strong> ${escapeHtml(teacherName)}</div>
    <div class="meta-box"><strong>${escapeHtml(approvalStamp)}</strong></div>
    <div class="meta-box"><strong>Printed By:</strong> ${escapeHtml(printedBy)}</div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="lbl">Enrolled</div><div class="val">${enrolled}</div></div>
    <div class="kpi"><div class="lbl">Present</div><div class="val" style="color:#047857">${presentCnt}</div></div>
    <div class="kpi"><div class="lbl">Late</div><div class="val" style="color:#b45309">${lateCnt}</div></div>
    <div class="kpi"><div class="lbl">Leave</div><div class="val" style="color:#0369a1">${leaveCnt}</div></div>
    <div class="kpi"><div class="lbl">Absent</div><div class="val" style="color:#be123c">${absentCnt}</div></div>
    <div class="kpi"><div class="lbl">Rate</div><div class="val">${ratePct}%</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:32px;text-align:center">#</th>
        <th>Student Name</th>
        <th>Reg No</th>
        <th>Father Name</th>
        <th style="text-align:center">Status</th>
        <th>Check-In / Method</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || '<tr><td colspan="6" style="text-align:center;color:#64748b">No enrolled students found.</td></tr>'}
    </tbody>
  </table>
  <div class="footer">
    <span>Printed By: ${escapeHtml(printedBy)} | ${escapeHtml(printedAt)}</span>
    <span>${escapeHtml(approvalStamp)}</span>
  </div>
  <script>window.onload = function () { setTimeout(function () { window.print(); }, 180); };</script>
</body>
</html>`;

    const res = printHtmlContentSafely(html, {
      title: `${selectedClassLabel} Attendance Report (${selectedDate})`,
      downloadFallbackFilename: `attendance_${selectedClass.name}_${selectedDate}.html`,
    });
    if (res.method === 'download') {
      toast.info(`Direct print unavailable — downloaded printable report for ${selectedClassLabel}.`);
    } else if (res.ok) {
      toast.success(`Prepared printable report for ${selectedClassLabel}.`);
    } else {
      toast.error('Unable to start printing on this device. Please use Download A4 PDF.');
    }
  };

  const handleDownloadClassA4Pdf = async () => {
    if (!selectedClass) return;
    try {
      setIsDownloadingPdf(true);
      const rows = selectedEffectiveRecords;
      const enrolled = rows.length;
      const presentCnt = rows.filter((r) => r.status === 'present').length;
      const lateCnt = rows.filter((r) => r.status === 'late').length;
      const leaveCnt = rows.filter((r) => r.status === 'leave').length;
      const absentCnt = rows.filter((r) => r.status === 'absent').length;
      const ratePct = enrolled > 0 ? Math.round(((presentCnt + lateCnt) / enrolled) * 100) : 0;

      const actorName = user?.name || actorRoleLabel;
      const printedBy = `${actorName} (${actorRoleLabel})`;
      const approvedByStamp =
        selectedRecord?.approvalStatus === 'approved'
          ? `Approved By: ${selectedRecord.approvedByName || actorName}`
          : 'Pending Principal Approval';

      const tableRows = rows.map((entry, idx) => {
        const u = users.find((usr) => usr.id === entry.studentId);
        const regNo = entry.regNo || u?.regNo || u?.schoolId || '-';
        const father = u?.fatherName || '-';
        const isPresentOrLate = entry.status === 'present' || entry.status === 'late';
        const checkIn =
          isPresentOrLate && entry.checkInTime
            ? `${getScanMethodLabel(entry.scanMethod)} ${entry.checkInTime}`
            : '-';
        return [
          idx + 1,
          entry.studentName,
          regNo,
          father,
          entry.status.toUpperCase(),
          checkIn,
        ];
      });

      const slug = `${selectedClass.name}_${selectedClass.section || ''}_${selectedDate}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');

      const res = await downloadSmartA4Pdf(
        'report',
        {
          schoolName: schoolDisplayName,
          title: `Class Attendance Report - ${selectedClassLabel}`,
          subtitle: `Date: ${selectedDate} | ${approvedByStamp} | Printed By: ${printedBy}`,
          docRef: `ATT-${selectedDate.replace(/-/g, '')}`,
          printedBy,
          printedByName: actorName,
          printedByRole: actorRoleLabel,
          printedAt: new Date().toLocaleString('en-GB'),
          orientation: 'portrait',
          summary: [
            { label: 'Enrolled', value: enrolled },
            { label: 'Present', value: presentCnt },
            { label: 'Late', value: lateCnt },
            { label: 'Leave / Absent', value: `${leaveCnt} / ${absentCnt}` },
          ],
          sections: [
            {
              heading: `${selectedClassLabel} Roster (${ratePct}% Attendance Rate) — ${approvedByStamp}`,
              headers: ['#', 'Student Name', 'Reg No', 'Father Name', 'Status', 'Check-In'],
              rows: tableRows,
              summary: [
                { label: 'Attendance Rate', value: `${ratePct}%` },
                { label: 'Approval', value: approvedByStamp },
                { label: 'Printed By', value: printedBy },
              ],
            },
          ],
        },
        `attendance_${slug}.pdf`
      );

      if (res.ok) {
        toast.success(`Downloaded A4 PDF: ${res.filename}`);
      } else {
        toast.error('Could not generate A4 PDF. Please try Print Class Attendance Report.');
      }
    } catch {
      toast.error('Failed to generate A4 PDF.');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handleBulkPushAllUnnotifiedToday = async () => {
    if (unnotifiedAllAbsent.length === 0 || isAllAbsentBulkSending) return;
    try {
      setIsAllAbsentBulkSending(true);
      const nowIso = new Date().toISOString();
      await Promise.all(
        unnotifiedAllAbsent.map((student) =>
          createParentNotification({
            studentId: student.studentId,
            studentName: student.studentName,
            studentRegNo: student.regDisplay,
            classId: student.classId,
            className: student.classLabel,
            title: `${actorRoleLabel} Absentee Notice`,
            message: buildStudentNoticeText(student),
            type: 'absent',
            senderName: user?.name || actorRoleLabel,
            senderRole: actorRole,
            channel: 'push',
            targetDate: selectedDate,
            isRead: false,
            createdAt: nowIso,
          } as Omit<ParentNotificationWithTargetDate, 'id'> as Omit<ParentNotification, 'id'>)
        )
      );
      toast.success(
        `Sent ${actorRoleLabel} App Push notices to ${unnotifiedAllAbsent.length} unnotified absent parent(s) across all classes.`
      );
    } catch {
      toast.error('Failed to send batch absentee push notifications.');
    } finally {
      setIsAllAbsentBulkSending(false);
    }
  };

  const handleBulkPushAbsentParents = async () => {
    if (!selectedClass || bulkTargetStudents.length === 0) return;
    try {
      setIsBulkSending(true);
      const nowIso = new Date().toISOString();
      await Promise.all(
        bulkTargetStudents.map((student) =>
          createParentNotification({
            studentId: student.studentId,
            studentName: student.studentName,
            studentRegNo: student.regDisplay,
            classId: selectedClass.id,
            className: selectedClassLabel,
            title: `${actorRoleLabel} Absentee Notice`,
            message: buildStudentNoticeText(student),
            type: 'absent',
            senderName: user?.name || actorRoleLabel,
            senderRole: actorRole,
            channel: 'push',
            targetDate: selectedDate,
            isRead: false,
            createdAt: nowIso,
          } as Omit<ParentNotificationWithTargetDate, 'id'> as Omit<ParentNotification, 'id'>)
        )
      );
      toast.success(
        `Sent ${actorRoleLabel} App Push notices to ${bulkTargetStudents.length} absent parent(s) in ${selectedClassLabel}.`
      );
      setIsBulkConfirmOpen(false);
    } catch {
      toast.error('Failed to dispatch bulk absentee notifications.');
    } finally {
      setIsBulkSending(false);
    }
  };

  const relockPreview = useMemo(() => {
    if (!selectedRecord || !selectedClass) {
      return {
        missingActiveStudents: [] as User[],
        resultingAbsentees: [] as Array<{ studentId: string; studentName: string; regNo: string }>,
        unnotifiedAbsentees: [] as Array<{ studentId: string; studentName: string; regNo: string }>,
      };
    }
    const activeInClass = activeStudents.filter((s) => s.classId === selectedClass.id);
    const existingById = new Map<string, StudentAttendance>();
    (selectedRecord.records || []).forEach((r) => existingById.set(r.studentId, r));

    const missingActiveStudents: User[] = [];
    const resultingAbsentees: Array<{ studentId: string; studentName: string; regNo: string }> = [];

    activeInClass.forEach((stu) => {
      const prev = existingById.get(stu.id);
      if (!prev) {
        missingActiveStudents.push(stu);
        resultingAbsentees.push({
          studentId: stu.id,
          studentName: stu.name,
          regNo: stu.regNo || stu.schoolId || '',
        });
      } else if (prev.status === 'absent') {
        resultingAbsentees.push({
          studentId: stu.id,
          studentName: prev.studentName || stu.name,
          regNo: prev.regNo || stu.regNo || stu.schoolId || '',
        });
      }
    });

    if (activeInClass.length === 0) {
      (selectedRecord.records || [])
        .filter((r) => r.status === 'absent')
        .forEach((r) =>
          resultingAbsentees.push({
            studentId: r.studentId,
            studentName: r.studentName,
            regNo: r.regNo || '',
          })
        );
    }

    const alreadyAbsentNotified = new Set(
      (notifications as ParentNotificationWithTargetDate[])
        .filter(
          (n) =>
            n.classId === selectedClass.id &&
            n.type === 'absent' &&
            getNotificationDateYmd(n) === selectedDate
        )
        .map((n) => n.studentId)
    );

    const unnotifiedAbsentees = resultingAbsentees.filter(
      (s) => !alreadyAbsentNotified.has(s.studentId)
    );

    return { missingActiveStudents, resultingAbsentees, unnotifiedAbsentees };
  }, [selectedRecord, selectedClass, activeStudents, notifications, selectedDate]);

  const handleUnlockRegister = async () => {
    if (!selectedRecord || !selectedClass) return;
    setIsUnlocking(true);
    try {
      await updateAttendance(selectedRecord.id, {
        isLocked: false,
        approvalStatus: 'pending_principal',
      });
      await recordActivityLog({
        action: `Unlocked attendance register for ${selectedClassLabel} (${selectedDate}) for teacher re-marking`,
        user: user?.name || actorRoleLabel,
        role: actorRole,
        type: 'system',
        metadata: {
          attendanceId: selectedRecord.id,
          classId: selectedClass.id,
          date: selectedDate,
        },
      }).catch(() => {});
      toast.success(`Register unlocked for ${selectedClassLabel}. Teacher can now re-mark attendance.`);
      setIsUnlockConfirmOpen(false);
      await loadAttendanceAndNotifications();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to unlock attendance register.';
      toast.error(msg);
    } finally {
      setIsUnlocking(false);
    }
  };

  const handleOpenRelockConfirm = () => {
    setSendAlertsOnRelock(relockPreview.unnotifiedAbsentees.length > 0);
    setIsRelockConfirmOpen(true);
  };

  const handleRelockRegister = async () => {
    if (!selectedRecord || !selectedClass) return;
    setIsUnlocking(true);
    try {
      const classActiveCount = activeStudents.filter((s) => s.classId === selectedClass.id).length;
      if (classActiveCount > 0) {
        await finalizeQrAttendanceRegisters({
          classIds: [selectedClass.id],
          classList: classes,
          students: users,
          existingAttendance: attendanceList,
          actor: {
            id: user?.id || 'principal',
            name: user?.name || 'Principal',
            role: user?.role || 'principal',
          },
          date: selectedDate,
          sendAbsenteeNotifications: false,
        });
      } else {
        await updateAttendance(selectedRecord.id, {
          isLocked: true,
          submittedAt: new Date().toISOString(),
        });
      }

      let alertsSent = 0;
      if (sendAlertsOnRelock && relockPreview.unnotifiedAbsentees.length > 0) {
        const nowIso = new Date().toISOString();
        const results = await Promise.allSettled(
          relockPreview.unnotifiedAbsentees.map((entry) =>
            createParentNotification({
              studentId: entry.studentId,
              studentName: entry.studentName,
              studentRegNo: entry.regNo,
              classId: selectedClass.id,
              className: selectedClassLabel,
              title: 'Absentee Alert',
              message: `${entry.studentName} was marked Absent on ${selectedDate}.`,
              type: 'absent',
              senderName: user?.name || actorRoleLabel,
              senderRole: actorRole,
              channel: 'push',
              targetDate: selectedDate,
              isRead: false,
              createdAt: nowIso,
            } as Omit<ParentNotificationWithTargetDate, 'id'> as Omit<ParentNotification, 'id'>)
          )
        );
        alertsSent = results.filter((r) => r.status === 'fulfilled').length;
      }

      await recordActivityLog({
        action: `Re-locked attendance register for ${selectedClassLabel} (${selectedDate})${
          relockPreview.missingActiveStudents.length > 0
            ? ` and finalized ${relockPreview.missingActiveStudents.length} unscanned student(s) as absent`
            : ''
        }`,
        user: user?.name || actorRoleLabel,
        role: actorRole,
        type: 'system',
        metadata: {
          attendanceId: selectedRecord.id,
          classId: selectedClass.id,
          date: selectedDate,
          missingMarkedAbsent: relockPreview.missingActiveStudents.length,
          alertsSent,
        },
      }).catch(() => {});

      toast.success(
        alertsSent > 0
          ? `Register locked for ${selectedClassLabel} & ${alertsSent} absentee alert(s) sent.`
          : `Register re-locked for ${selectedClassLabel}.`
      );
      setIsRelockConfirmOpen(false);
      await loadAttendanceAndNotifications();
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to re-lock attendance register.';
      toast.error(msg);
    } finally {
      setIsUnlocking(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-36 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16 min-w-0">
      {/* Header + Date Picker */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 mb-2">
            {actorRole === 'vice_principal' ? 'Vice Principal' : 'Principal'}
          </span>
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Attendance
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Class registers, absentee alerts, and parent messaging.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5 w-full md:w-auto shrink-0">
          <div className="w-full sm:w-52">
            <label
              htmlFor="principal-attendance-date"
              className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 mb-1.5"
            >
              <CalendarIcon className="h-3.5 w-3.5 text-emerald-600" /> Attendance Date
            </label>
            <input
              id="principal-attendance-date"
              aria-label="Attendance Date"
              type="date"
              value={selectedDate}
              max={getLocalTodayDate()}
              onChange={(e) => handleDateChange(e.target.value)}
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white dark:[color-scheme:dark] focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={handlePrintWholeSchoolA4Report}
            className="min-h-[44px] px-4 rounded-xl border-slate-300 dark:border-slate-700 text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold shadow-sm inline-flex items-center justify-center gap-2 shrink-0"
          >
            <Printer className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>Print Whole-School A4 Report</span>
          </Button>

          <Button
            type="button"
            disabled={classes.length === 0}
            onClick={() => {
              const currentWindow = getAttendanceWindowState();
              setWindowState(currentWindow);
              if (!currentWindow.isOpen) {
                setIsClosedDialogOpen(true);
                return;
              }
              const today = getLocalTodayDate();
              if (selectedDate !== today) {
                setSelectedDate(today);
                toast.info(`Switched date to today (${today}) for Gate QR scanning.`);
              }
              setIsQrScannerOpen(true);
            }}
            className="min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm inline-flex items-center justify-center gap-2 shrink-0"
          >
            <QrCode className="h-4 w-4 shrink-0" />
            <span>Gate / Live QR Scanner</span>
          </Button>
        </div>
      </div>

      {/* Morning Attendance Window (05:00 AM – 09:30 AM) Status Banner + Bulk Approve CTA */}
      <div
        className={cn(
          'rounded-2xl border p-4 sm:p-5 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3.5',
          windowState.isAfterCutoff
            ? 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/80'
            : windowState.isOpen
            ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/80'
            : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800'
        )}
      >
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={cn(
              'h-10 w-10 rounded-xl flex items-center justify-center shrink-0',
              windowState.isAfterCutoff
                ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300'
                : windowState.isOpen
                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
            )}
          >
            <Clock className="h-5 w-5" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-extrabold uppercase tracking-wider text-slate-900 dark:text-white">
                Morning Attendance Window ({ATTENDANCE_WINDOW_START_LABEL} – {ATTENDANCE_WINDOW_END_LABEL})
              </span>
              <span
                className={cn(
                  'px-2.5 py-0.5 rounded-full text-[11px] font-bold border',
                  windowState.isAfterCutoff
                    ? 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-900/50 dark:text-amber-200 dark:border-amber-700'
                    : windowState.isOpen
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-900/50 dark:text-emerald-200 dark:border-emerald-700'
                    : 'bg-slate-200 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                )}
              >
                {windowState.isAfterCutoff
                  ? '09:30 AM Cutoff Reached — Staged for Principal Approval'
                  : windowState.isOpen
                  ? `Open Window (${windowState.minutesRemaining} min left)`
                  : `Opens at ${ATTENDANCE_WINDOW_START_LABEL}`}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {approvalCounts.approved} of {classes.length} class(es) Approved &amp; Sent to Parents &bull;{' '}
              {approvalCounts.pendingPrincipal} Pending Principal Approval &bull;{' '}
              {approvalCounts.openWindow} Open Window &bull; {approvalCounts.notStarted} Not Started
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0 w-full lg:w-auto">
          <Button
            type="button"
            variant="outline"
            onClick={handlePrintWholeSchoolA4Report}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold shadow-sm inline-flex items-center justify-center gap-2 shrink-0 w-full sm:w-auto"
          >
            <Printer className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>Print Whole-School A4 Report</span>
          </Button>

          <Button
            type="button"
            disabled={approvalCounts.pendingClassIds.length === 0 || isApprovingAll}
            onClick={handleApproveAllPendingClasses}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold shadow-sm inline-flex items-center justify-center gap-2 shrink-0 w-full sm:w-auto"
          >
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>
              {isApprovingAll
                ? 'Approving & Notifying Parents...'
                : approvalCounts.pendingClassIds.length === 0
                ? 'All Pending Classes Approved'
                : `Approve All Pending Classes & Notify Parents (${approvalCounts.pendingClassIds.length})`}
            </span>
          </Button>
        </div>
      </div>

      {/* School-Wide Totals Banner */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-normal sm:tracking-wider">Total Classes</p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">
              {schoolTotals.totalClasses}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Active sections</p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center">
            <BookOpen className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-normal sm:tracking-wider">
              Submitted
            </p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400 mt-1">
              {schoolTotals.submittedClasses} / {schoolTotals.totalClasses}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              {schoolTotals.inProgressClasses > 0
                ? `${schoolTotals.inProgressClasses} in progress / unlocked`
                : 'Locked registers filed'}
            </p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
            <Lock className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-normal sm:tracking-wider">
              Rate (Present + Late)
            </p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
              {schoolTotals.submittedClasses > 0 || schoolTotals.inProgressClasses > 0
                ? `${schoolTotals.rate}%`
                : '—'}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">
              P: {schoolTotals.totalPresent} • L: {schoolTotals.totalLate} • LV: {schoolTotals.totalLeave}
            </p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <UserCheck className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <button
          type="button"
          onClick={() => handleSwitchTab('all_absent')}
          className="w-full min-h-[44px] text-left p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-rose-400/60 shadow-sm flex items-center justify-between gap-2 transition-all min-w-0"
        >
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-normal sm:tracking-wider">
              Total Absent
            </p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-rose-600 dark:text-rose-400 mt-1">
              {schoolTotals.totalAbsent}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Click to view all absentees</p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 flex items-center justify-center">
            <AlertTriangle className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </button>
      </div>

      {/* View Switcher: Classroom Grid vs All Absentees Today */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid grid-cols-2 sm:inline-flex items-stretch gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => handleSwitchTab('classes')}
            className={cn(
              'px-2.5 sm:px-3.5 min-h-[44px] h-auto py-2 rounded-lg text-xs font-bold transition-all text-center whitespace-normal leading-tight flex items-center justify-center',
              activeTab === 'classes'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            )}
          >
            Classrooms ({classes.length})
          </button>
          <button
            type="button"
            onClick={() => handleSwitchTab('all_absent')}
            className={cn(
              'px-2.5 sm:px-3.5 min-h-[44px] h-auto py-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 text-center whitespace-normal leading-tight',
              activeTab === 'all_absent'
                ? 'bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 shadow-xs'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            )}
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="sm:hidden">Absentees ({allAbsentForDate.length})</span>
            <span className="hidden sm:inline">All Absentees Today ({allAbsentForDate.length})</span>
          </button>
        </div>

        {activeTab === 'classes' && selectedClassId && (
          <Button
            type="button"
            variant="outline"
            onClick={() => handleSelectClass(null)}
            className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 w-full sm:w-auto"
          >
            <X className="h-3.5 w-3.5" /> Collapse Detail Panel
          </Button>
        )}
      </div>

      {activeTab === 'all_absent' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <XCircle className="h-4 w-4 text-rose-600 shrink-0" />
                <span>All Absentees Cross-Class Summary ({selectedDate})</span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                All students marked absent across submitted registers for quick parent outreach.
              </p>
            </div>

            <div className="w-full sm:w-80 shrink-0">
              <SearchBar
                value={absentSearch}
                onChange={setAbsentSearch}
                placeholder="Search student, RegNo, class, or phone..."
                ariaLabel="Search absent students"
                showResultCount
                resultCount={filteredAllAbsent.length}
                totalCount={allAbsentForDate.length}
                accentColor="emerald"
              />
            </div>
          </div>

          {allAbsentForDate.length > 0 && (
            <div className="sticky top-2 z-10 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 p-3 sm:p-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-bold tabular-nums bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                  {allAbsentNotifiedCount} Notified / {unnotifiedAllAbsent.length} Pending
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 hidden sm:inline">
                  Batch App Push skips parents already notified on {selectedDate}.
                </span>
              </div>

              <Button
                type="button"
                disabled={unnotifiedAllAbsent.length === 0 || isAllAbsentBulkSending}
                onClick={handleBulkPushAllUnnotifiedToday}
                className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-bold shadow-sm w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
              >
                <BellRing className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                {isAllAbsentBulkSending
                  ? 'Sending Batch Push...'
                  : unnotifiedAllAbsent.length === 0
                  ? 'All Absentees Notified Today'
                  : `Send Push to All Unnotified Absentees Today (${unnotifiedAllAbsent.length})`}
              </Button>
            </div>
          )}

          {allAbsentForDate.length > 0 && (
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                    WhatsApp &amp; Push Absentee Message Template
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Used by <span className="font-semibold">WhatsApp</span> &amp; <span className="font-semibold">App Push</span> outreach buttons below.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    templateTouchedRef.current = false;
                    setMessageTemplate(defaultAbsenteeTemplate);
                  }}
                  className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold w-full sm:w-auto justify-center shrink-0"
                >
                  <RotateCcw className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Reset Default
                </Button>
              </div>
              <textarea
                rows={2}
                aria-label="Absentee message template"
                value={messageTemplate}
                onChange={(e) => {
                  templateTouchedRef.current = true;
                  setMessageTemplate(e.target.value);
                }}
                className="w-full rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
              <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                <p className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                  Live Message Preview
                </p>
                <p className="leading-relaxed [overflow-wrap:anywhere]">{templatePreviewText}</p>
              </div>
            </div>
          )}

          {filteredAllAbsent.length === 0 ? (
            <EmptyState
              topic="attendance"
              icon={CheckCircle2}
              title={allAbsentForDate.length === 0 ? 'No Absentees Recorded' : 'No Matching Absentees'}
              description={
                allAbsentForDate.length === 0
                  ? `No absent students found across submitted classes on ${selectedDate}.`
                  : 'Try adjusting your search query to find a student.'
              }
              className="py-8"
            />
          ) : (
            <div className="space-y-3">
              {filteredAllAbsent.map((student) => {
                const waDigits = formatWhatsAppDigits(student.waPhone || student.callPhone);
                const sentLogs = getPrincipalSentLogsForStudent(student.studentId);
                const repeatCount = repeatAbsenceCountByStudent.get(student.studentId) || 1;

                return (
                  <div
                    key={`${student.classId}-${student.studentId}`}
                    className="p-3 sm:p-4 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/30 dark:bg-rose-950/10 space-y-3 min-w-0"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() =>
                              openStudentHistory(student.studentId, student.studentName, {
                                regNo: student.regDisplay,
                                phone: student.callPhone,
                                whatsappPhone: student.waPhone,
                                classId: student.classId,
                                classLabel: student.classLabel,
                              })
                            }
                            className="inline-flex items-center gap-1 text-left text-sm font-bold text-slate-900 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline transition-colors break-words"
                            title={`View all-time attendance history for ${student.studentName}`}
                          >
                            <span>{student.studentName}</span>
                            <History className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                          </button>
                          <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                            {student.classLabel}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-mono text-slate-600 dark:text-slate-300 max-w-full truncate">
                            {student.regDisplay}
                          </span>
                          {repeatCount >= 2 && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-bold">
                              Repeat Absent ({repeatCount}x)
                            </span>
                          )}
                          {sentLogs.length > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 text-[10px] font-semibold">
                              Principal Notified ({sentLogs.length})
                            </span>
                          )}
                        </div>
                        {student.fatherName && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 break-words">
                            Father / Guardian: {student.fatherName}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs min-w-0">
                        <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 font-medium whitespace-nowrap">
                          <Phone className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                          <strong className="font-mono">{student.callPhone || 'N/A'}</strong>
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            handleSwitchTab('classes');
                            handleSelectClass(student.classId);
                          }}
                          className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                        >
                          Open Class Register
                        </Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 min-[380px]:grid-cols-2 sm:flex sm:flex-wrap items-stretch sm:items-center gap-2 pt-2 border-t border-rose-200/60 dark:border-rose-900/40">
                      <Button
                        type="button"
                        disabled={!waDigits || sendingKey === `wa-${student.studentId}`}
                        onClick={() => handleSendWhatsAppNotice(student)}
                        className="min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                      >
                        <MessageCircle className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                        <span className="sm:hidden">
                          {sendingKey === `wa-${student.studentId}` ? 'Opening...' : 'WhatsApp'}
                        </span>
                        <span className="hidden sm:inline">
                          {sendingKey === `wa-${student.studentId}` ? 'Opening...' : 'Send WhatsApp Notice'}
                        </span>
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void handleSendSmsNotice(student)}
                        className="min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40 text-xs font-semibold w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                      >
                        <MessageSquare className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                        <span>SMS</span>
                      </Button>

                      {student.callPhone ? (
                        <Button
                          asChild
                          variant="outline"
                          className="min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                        >
                          <a href={`tel:${student.callPhone}`}>
                            <Phone className="h-3.5 w-3.5 mr-1.5 text-blue-600 shrink-0" /> Call Parent
                          </a>
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          disabled
                          className="min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl text-xs font-semibold w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                        >
                          <Phone className="h-3.5 w-3.5 mr-1.5 shrink-0" /> No Phone
                        </Button>
                      )}

                      <Button
                        type="button"
                        variant="outline"
                        disabled={sendingKey === `push-${student.studentId}`}
                        onClick={() => handleSendPushNotice(student)}
                        className="min-[380px]:col-span-2 sm:col-span-1 min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                      >
                        <Send className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                        {sendingKey === `push-${student.studentId}` ? 'Sending...' : 'Send Push Notice to Parent App'}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* All Classes Clickable Cards */}
      {activeTab === 'classes' && (
      <div className="space-y-3">
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
              Classrooms ({filteredClassesList.length} of {classes.length}) — Click a class for details
            </h2>

            <div className="w-full sm:w-72 shrink-0">
              <SearchBar
                value={classSearch}
                onChange={setClassSearch}
                placeholder="Filter classes (e.g. 5 A, teacher)..."
                ariaLabel="Filter classrooms"
                showResultCount
                resultCount={filteredClassesList.length}
                totalCount={classes.length}
                accentColor="emerald"
              />
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto overscroll-x-contain pb-1 sm:pb-0">
            {[
              { id: 'all' as const, label: `All (${classes.length})` },
              { id: 'unsubmitted' as const, label: `Pending Approval (${unsubmittedClassesCount})` },
              { id: 'in_progress' as const, label: `Open Window (${approvalCounts.openWindow})` },
              { id: 'submitted' as const, label: `Approved (${approvalCounts.approved})` },
            ].map((chip) => (
              <button
                key={chip.id}
                type="button"
                aria-pressed={classStatusFilter === chip.id}
                onClick={() => handleFilterChange(chip.id)}
                className={cn(
                  'shrink-0 px-3 min-h-[44px] sm:min-h-[38px] h-auto py-1.5 rounded-full text-xs font-semibold border transition-all whitespace-nowrap',
                  classStatusFilter === chip.id
                    ? chip.id === 'unsubmitted'
                      ? 'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-700 shadow-xs'
                      : chip.id === 'in_progress'
                      ? 'bg-indigo-50 text-indigo-800 border-indigo-300 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-700 shadow-xs'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-700 shadow-xs'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-300'
                )}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {classes.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
            <EmptyState
              topic="classes"
              icon={BookOpen}
              title="No Classrooms Configured"
              description="Add classroom sections in Class Roster to begin tracking attendance."
            />
          </div>
        ) : filteredClassesList.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
            <EmptyState
              topic="attendance"
              icon={CheckCircle2}
              title={classStatusFilter === 'unsubmitted' ? 'All Classes Submitted!' : 'No Matching Classrooms'}
              description={
                classStatusFilter === 'unsubmitted'
                  ? `Every classroom has submitted today's attendance register for ${selectedDate}.`
                  : 'No classrooms match the selected filter.'
              }
              action={
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setClassSearch('');
                    handleFilterChange('all');
                  }}
                  className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold"
                >
                  Show All Classes
                </Button>
              }
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredClassesList.map((cls) => {
              const rec = dateAttendanceByClass.get(cls.id);
              const hasRecord = Boolean(rec);
              const stage = getClassApprovalStage(rec);
              const isLockedSubmitted = stage === 'approved' || stage === 'pending_principal';
              const hasQrMethod = Boolean(
                rec?.records?.some((r) => r.scanMethod === 'qr' || r.scanMethod === 'usb')
              );
              const presentCount = rec ? (rec.records || []).filter((r) => r.status === 'present').length : 0;
              const lateCount = rec ? (rec.records || []).filter((r) => r.status === 'late').length : 0;
              const leaveCount = rec ? (rec.records || []).filter((r) => r.status === 'leave').length : 0;
              const absentCount = rec ? (rec.records || []).filter((r) => r.status === 'absent').length : 0;
              const enrolledCount = activeStudents.filter((s) => s.classId === cls.id).length;
              const teacherInfo = resolveClassTeachersInfo(cls, rec);
              const isSelected = selectedClassId === cls.id;

              return (
                <div
                  key={cls.id}
                  className={cn(
                    'text-left bg-white dark:bg-slate-900 rounded-2xl p-4 sm:p-5 border transition-all flex flex-col justify-between gap-4 shadow-sm hover:shadow-md min-w-0',
                    isSelected
                      ? 'border-emerald-500 ring-2 ring-emerald-500/20'
                      : 'border-slate-200 dark:border-slate-800 hover:border-emerald-400/60'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectClass(isSelected ? null : cls.id)}
                    className="text-left w-full space-y-4 min-w-0 focus:outline-none"
                  >
                    <div className="flex items-start justify-between gap-2 w-full min-w-0">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                          Grade {cls.name} {cls.section ? `(${cls.section})` : ''}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex items-center gap-1 min-w-0">
                          <Users className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">
                            {enrolledCount} enrolled &bull; {teacherInfo.names}
                          </span>
                        </p>
                      </div>

                      {stage === 'approved' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                          <ShieldCheck className="h-3 w-3" /> Approved &amp; Sent to Parents
                        </span>
                      ) : stage === 'pending_principal' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300 dark:border-amber-700 shrink-0">
                          <Clock className="h-3 w-3" /> Pending Principal Approval
                        </span>
                      ) : stage === 'open_window' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 shrink-0">
                          {hasQrMethod ? <QrCode className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                          Open Window {ATTENDANCE_WINDOW_START_LABEL}–{ATTENDANCE_WINDOW_END_LABEL}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shrink-0">
                          <Clock className="h-3 w-3" /> Not Started
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 pt-3 border-t border-slate-100 dark:border-slate-800 w-full text-center">
                      <div className="p-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30">
                        <p className="text-[10px] text-emerald-600 dark:text-emerald-400 uppercase font-semibold">
                          Present
                        </p>
                        <p className="text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                          {hasRecord ? presentCount : '—'}
                        </p>
                      </div>
                      <div className="p-2 rounded-xl bg-amber-50/70 dark:bg-amber-950/30">
                        <p className="text-[10px] text-amber-600 dark:text-amber-400 uppercase font-semibold">
                          Late
                        </p>
                        <p className="text-sm font-bold tabular-nums text-amber-700 dark:text-amber-300">
                          {hasRecord ? lateCount : '—'}
                        </p>
                      </div>
                      <div className="p-2 rounded-xl bg-sky-50/70 dark:bg-sky-950/30">
                        <p className="text-[10px] text-sky-600 dark:text-sky-400 uppercase font-semibold">
                          Leave
                        </p>
                        <p className="text-sm font-bold tabular-nums text-sky-700 dark:text-sky-300">
                          {hasRecord ? leaveCount : '—'}
                        </p>
                      </div>
                      <div className="p-2 rounded-xl bg-rose-50/70 dark:bg-rose-950/30">
                        <p className="text-[10px] text-rose-600 dark:text-rose-400 uppercase font-semibold">
                          Absent
                        </p>
                        <p className="text-sm font-bold tabular-nums text-rose-700 dark:text-rose-300">
                          {hasRecord ? absentCount : '—'}
                        </p>
                      </div>
                    </div>
                  </button>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    {!isLockedSubmitted && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!teacherInfo.waDigits}
                        onClick={() => handleNudgeTeacherWhatsApp(cls, teacherInfo)}
                        className="min-h-[44px] h-auto py-1.5 px-3 rounded-xl text-xs font-semibold border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 inline-flex items-center gap-1.5 flex-1 sm:flex-initial justify-center"
                        title={teacherInfo.waDigits ? `WhatsApp reminder to ${teacherInfo.primaryName}` : 'Teacher phone not registered'}
                      >
                        <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>{teacherInfo.waDigits ? 'WhatsApp Nudge' : 'No Teacher Phone'}</span>
                      </Button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleSelectClass(isSelected ? null : cls.id)}
                      className="min-h-[44px] flex items-center justify-between gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 font-semibold ml-auto"
                    >
                      <span>{isSelected ? 'Viewing Details' : 'Inspect Register'}</span>
                      <ChevronRight className={cn('h-4 w-4 transition-transform shrink-0', isSelected && 'rotate-90')} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      )}

      {/* Expanded Class Detailed Panel */}
      {activeTab === 'classes' && selectedClass && (
        <div
          ref={detailPanelRef}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-md space-y-6 scroll-mt-4"
        >
          <div className="relative flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="min-w-0 pr-12 sm:pr-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white">
                  {selectedClassLabel} — Detailed Register
                </h2>
                {(() => {
                  const stage = getClassApprovalStage(selectedRecord);
                  if (stage === 'approved') {
                    return (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                        <ShieldCheck className="h-3 w-3" /> Approved &amp; Sent to Parents
                      </span>
                    );
                  }
                  if (stage === 'pending_principal') {
                    return (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
                        <Clock className="h-3 w-3" /> Pending Principal Approval
                      </span>
                    );
                  }
                  if (stage === 'open_window') {
                    return (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                        <Unlock className="h-3 w-3" /> Open Window {ATTENDANCE_WINDOW_START_LABEL}–{ATTENDANCE_WINDOW_END_LABEL}
                      </span>
                    );
                  }
                  return (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                      <Clock className="h-3 w-3" /> Not Started
                    </span>
                  );
                })()}
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Date: <span className="font-semibold">{selectedDate}</span> &bull; Teacher:{' '}
                <span className="font-semibold">
                  {resolveClassTeacherName(selectedClass, selectedRecord || undefined)}
                </span>
                {selectedRecord?.submittedAt && (
                  <> &bull; Submitted at {new Date(selectedRecord.submittedAt).toLocaleTimeString()}</>
                )}
                {selectedRecord?.approvalStatus === 'approved' && selectedRecord.approvedByName && (
                  <> &bull; Approved by {selectedRecord.approvedByName}</>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:gap-3 w-full sm:w-auto justify-between sm:justify-end">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <div className="px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                  Present: {presentStudents.length}
                </div>
                <div className="px-2.5 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs font-bold text-amber-700 dark:text-amber-300">
                  Late: {lateStudents.length}
                </div>
                <div className="px-2.5 py-1.5 rounded-xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-xs font-bold text-sky-700 dark:text-sky-300">
                  Leave: {leaveStudents.length}
                </div>
                <div className="px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300">
                  Absent: {absentStudents.length}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handlePrintClassAttendanceReport}
                  className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold gap-1.5"
                >
                  <Printer className="h-3.5 w-3.5 shrink-0" /> Print Class Attendance Report
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isDownloadingPdf}
                  onClick={handleDownloadClassA4Pdf}
                  className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-semibold gap-1.5 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300"
                >
                  <FileDown className="h-3.5 w-3.5 shrink-0" /> {isDownloadingPdf ? 'Generating...' : 'Download A4 PDF'}
                </Button>
                {selectedRecord?.approvalStatus !== 'approved' && (
                  <Button
                    type="button"
                    disabled={isApprovingClassId === selectedClass.id || selectedEffectiveRecords.length === 0}
                    onClick={() => handleApproveSingleClass(selectedClass)}
                    className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm gap-1.5"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    {isApprovingClassId === selectedClass.id
                      ? 'Approving...'
                      : 'Approve & Send Parent Report'}
                  </Button>
                )}
                {selectedRecord && (
                  selectedRecord.isLocked !== false ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setIsUnlockConfirmOpen(true)}
                      className="min-h-[44px] h-auto py-2 px-3 rounded-xl border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-xs font-semibold gap-1.5"
                    >
                      <Unlock className="h-3.5 w-3.5 shrink-0" /> Unlock Register
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isUnlocking}
                      onClick={handleOpenRelockConfirm}
                      className="min-h-[44px] h-auto py-2 px-3 rounded-xl border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-xs font-semibold gap-1.5"
                    >
                      <Lock className="h-3.5 w-3.5 shrink-0" /> {isUnlocking ? 'Locking...' : 'Re-Lock Register'}
                    </Button>
                  )
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                onClick={() => handleSelectClass(null)}
                aria-label="Close Detailed Register"
                className="absolute top-0 right-0 sm:static min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-xs"
                title="Close Detailed Register"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {!selectedRecord && !hasUnsavedRosterEdits ? (
            <div className="p-6 sm:p-8 rounded-2xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 text-center space-y-3">
              <Clock className="h-8 w-8 text-amber-500 mx-auto" />
              <p className="text-sm font-bold text-amber-900 dark:text-amber-200">
                Attendance not yet submitted for {selectedClassLabel} on {selectedDate}
              </p>
              <p className="text-xs text-amber-700 dark:text-amber-300">
                Once the class teacher submits the register (or after 09:30 AM cutoff staging), Present &amp; Absent lists and parent contact tools will appear here automatically. You can also approve or adjust statuses directly.
              </p>
              <div className="pt-1 flex flex-wrap justify-center gap-2">
                {selectedEffectiveRecords.length > 0 && (
                  <Button
                    type="button"
                    disabled={isApprovingClassId === selectedClass.id}
                    onClick={() => handleApproveSingleClass(selectedClass)}
                    className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                    Approve &amp; Send Parent Report
                  </Button>
                )}
                {(() => {
                  const tInfo = resolveClassTeachersInfo(selectedClass);
                  return tInfo.waDigits ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => handleNudgeTeacherWhatsApp(selectedClass, tInfo)}
                      className="min-h-[44px] h-auto py-2 px-4 rounded-xl border-emerald-300 text-emerald-700 dark:text-emerald-300 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <MessageCircle className="h-4 w-4 shrink-0" />
                      Send WhatsApp Reminder to {tInfo.primaryName}
                    </Button>
                  ) : null;
                })()}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Principal Built-In Absentee Message Template */}
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                      Principal Built-In Absentee Message Template
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Placeholders <code className="font-mono">[Student Name]</code>,{' '}
                      <code className="font-mono">[RegNo]</code>,{' '}
                      <code className="font-mono">[ClassName]</code>, and{' '}
                      <code className="font-mono">[Date]</code> are auto-filled per student.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        templateTouchedRef.current = false;
                        setMessageTemplate(defaultAbsenteeTemplate);
                      }}
                      className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold w-full sm:w-auto justify-center"
                    >
                      <RotateCcw className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Reset Default
                    </Button>
                    {absentStudents.length > 0 && (
                      <Button
                        type="button"
                        disabled={isBulkSending || bulkTargetStudents.length === 0}
                        onClick={() => setIsBulkConfirmOpen(true)}
                        className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold shadow-sm w-full sm:w-auto justify-center text-center whitespace-normal"
                      >
                        <BellRing className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                        <span>
                          {bulkTargetStudents.length === 0
                            ? 'All Absent Parents Notified (0)'
                            : `Notify Absent Parents (App Push) (${bulkTargetStudents.length})`}
                        </span>
                      </Button>
                    )}
                  </div>
                </div>

                <textarea
                  rows={2}
                  value={messageTemplate}
                  onChange={(e) => {
                    templateTouchedRef.current = true;
                    setMessageTemplate(e.target.value);
                  }}
                  className="w-full rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />

                {absentStudents.length > 0 && (
                  <label className="inline-flex items-center gap-2.5 min-h-[44px] text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={skipAlreadyNotified}
                      onChange={(e) => setSkipAlreadyNotified(e.target.checked)}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                    />
                    <span>
                      Skip parents already sent App Push today ({alreadyPushNotifiedCount} already push-notified)
                    </span>
                  </label>
                )}
              </div>

              {/* Absent Students (A) & Present Students (P) */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 sm:gap-6">
                {/* Absent Students Column (2/3 width on desktop) */}
                <div className="lg:col-span-2 space-y-3 min-w-0">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-rose-700 dark:text-rose-400 flex items-center gap-1.5">
                      <XCircle className="h-4 w-4 shrink-0" /> Absent Students (A) — {absentStudents.length}
                    </h3>
                  </div>

                  {absentStudents.length === 0 ? (
                    <div className="p-8 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 text-center">
                      <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto mb-2" />
                      <p className="text-xs font-bold text-emerald-800 dark:text-emerald-200">
                        100% Attendance — No absent students in {selectedClassLabel} today!
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {absentStudents.map((student) => {
                        const waDigits = formatWhatsAppDigits(student.waPhone || student.callPhone);
                        const sentLogs = getPrincipalSentLogsForStudent(student.studentId);
                        const repeatCount = repeatAbsenceCountByStudent.get(student.studentId) || 1;

                        return (
                          <div
                            key={student.studentId}
                            className="p-3 sm:p-4 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/30 dark:bg-rose-950/10 space-y-3 min-w-0"
                          >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openStudentHistory(student.studentId, student.studentName, {
                                        regNo: student.regDisplay,
                                        phone: student.callPhone,
                                        whatsappPhone: student.waPhone,
                                        classId: student.classId,
                                        classLabel: student.classLabel,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 text-left text-sm font-bold text-slate-900 dark:text-white hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline transition-colors break-words"
                                    title={`View all-time attendance history for ${student.studentName}`}
                                  >
                                    <span>{student.studentName}</span>
                                    <History className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                                  </button>
                                  <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-mono text-slate-600 dark:text-slate-300 max-w-full truncate">
                                    {student.regDisplay}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                                    ABSENT (A)
                                  </span>
                                  {repeatCount >= 2 && (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-bold">
                                      Repeat Absent ({repeatCount}x)
                                    </span>
                                  )}
                                  {sentLogs.length > 0 && (
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 text-[10px] font-semibold">
                                      Principal Notified ({sentLogs.length})
                                    </span>
                                  )}
                                </div>
                                {student.fatherName && (
                                  <p className="text-[11px] text-slate-500 mt-0.5 break-words">
                                    Father / Guardian: {student.fatherName}
                                  </p>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs min-w-0">
                                <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 font-medium whitespace-nowrap">
                                  <Phone className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                                  Call: <strong className="font-mono">{student.callPhone || 'N/A'}</strong>
                                </span>
                                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium whitespace-nowrap">
                                  <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                                  WhatsApp:{' '}
                                  <strong className="font-mono">{student.waPhone || 'N/A'}</strong>
                                </span>
                              </div>
                            </div>

                            {/* Action Controls */}
                            <div className="grid grid-cols-1 min-[380px]:grid-cols-2 sm:flex sm:flex-wrap items-stretch sm:items-center gap-2 pt-2 border-t border-rose-200/60 dark:border-rose-900/40">
                              <Button
                                type="button"
                                disabled={!waDigits || sendingKey === `wa-${student.studentId}`}
                                onClick={() => handleSendWhatsAppNotice(student)}
                                className="min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                              >
                                <MessageCircle className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                                <span className="sm:hidden">
                                  {sendingKey === `wa-${student.studentId}` ? 'Opening...' : 'WhatsApp'}
                                </span>
                                <span className="hidden sm:inline">
                                  {sendingKey === `wa-${student.studentId}`
                                    ? 'Opening...'
                                    : 'Send WhatsApp Notice'}
                                </span>
                              </Button>

                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => void handleSendSmsNotice(student)}
                                className="min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40 text-xs font-semibold w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                              >
                                <MessageSquare className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                                <span>SMS</span>
                              </Button>

                              {student.callPhone ? (
                                <Button
                                  asChild
                                  variant="outline"
                                  className="min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                                >
                                  <a href={`tel:${student.callPhone}`}>
                                    <Phone className="h-3.5 w-3.5 mr-1.5 text-blue-600 shrink-0" /> Call Parent
                                  </a>
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  disabled
                                  className="min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl text-xs font-semibold w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                                >
                                  <Phone className="h-3.5 w-3.5 mr-1.5 shrink-0" /> No Phone
                                </Button>
                              )}

                              <Button
                                type="button"
                                variant="outline"
                                disabled={sendingKey === `push-${student.studentId}`}
                                onClick={() => handleSendPushNotice(student)}
                                className="min-[380px]:col-span-2 sm:col-span-1 min-h-[44px] h-auto py-2 px-3 sm:px-3.5 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 w-full sm:w-auto justify-center whitespace-normal text-center leading-tight"
                              >
                                <Send className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                                {sendingKey === `push-${student.studentId}`
                                  ? 'Sending...'
                                  : 'Send Push Notice to Parent App'}
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Full Class Roster Column (Present, Late, Leave, Absent with Filter Tabs + Principal Status Adjustment) */}
                <div className="space-y-3 min-w-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" /> Class Roster ({selectedEffectiveRecords.length})
                    </h3>
                    {selectedRecord?.approvalStatus !== 'approved' && (
                      <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        Tap P / L / LV / A to adjust before approving
                      </span>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <SearchBar
                      value={rosterSearch}
                      onChange={setRosterSearch}
                      placeholder="Filter pupils by name, RegNo, or phone..."
                      ariaLabel="Filter class roster pupils"
                      showResultCount
                      resultCount={filteredRosterRecords.length}
                      totalCount={selectedEffectiveRecords.length}
                      accentColor="emerald"
                      className="w-full sm:w-72"
                    />
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { id: 'all' as const, label: `All (${selectedEffectiveRecords.length})` },
                      { id: 'present' as const, label: `Present (${presentStudents.length})` },
                      { id: 'late' as const, label: `Late (${lateStudents.length})` },
                      { id: 'leave' as const, label: `Leave (${leaveStudents.length})` },
                      { id: 'absent' as const, label: `Absent (${absentStudents.length})` },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setRosterStatusFilter(tab.id)}
                        className={cn(
                          'px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors min-h-[34px]',
                          rosterStatusFilter === tab.id
                            ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        )}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 divide-y divide-slate-100 dark:divide-slate-800 max-h-[480px] overflow-y-auto custom-scrollbar">
                    {filteredRosterRecords.length === 0 ? (
                      <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        No students with selected status.
                      </p>
                    ) : (
                      filteredRosterRecords.map((student, idx) => {
                        const u = users.find((usr) => usr.id === student.studentId);
                        const reg = student.regNo || u?.regNo || u?.schoolId || 'STU-ID';
                        const isAbsentOrLeave = student.status === 'absent' || student.status === 'leave';
                        const canAdjust = selectedRecord?.approvalStatus !== 'approved';
                        return (
                          <div
                            key={student.studentId}
                            className="px-3 sm:px-4 py-2.5 min-h-[44px] flex items-center justify-between gap-2 text-xs"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                openStudentHistory(student.studentId, student.studentName, {
                                  regNo: reg,
                                  phone: student.phone || u?.phone,
                                  whatsappPhone: student.whatsappPhone || u?.whatsappPhone,
                                  classId: selectedClass.id,
                                  classLabel: selectedClassLabel,
                                })
                              }
                              className="min-w-0 flex-1 text-left group rounded-lg py-0.5 -my-0.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                              title={`View all-time attendance history for ${student.studentName}`}
                            >
                              <p className="font-semibold text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 group-hover:underline transition-colors truncate inline-flex items-center gap-1 max-w-full">
                                <span className="truncate">
                                  {idx + 1}. {student.studentName}
                                </span>
                                <History className="h-3 w-3 text-slate-400 group-hover:text-indigo-500 shrink-0" />
                              </p>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">{reg}</p>
                                {student.checkInTime && !isAbsentOrLeave && (
                                  <span className="px-1.5 py-0.2 rounded bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                                    {getScanMethodLabel(student.scanMethod)} {student.checkInTime}
                                  </span>
                                )}
                              </div>
                            </button>
                            {canAdjust ? (
                              <div className="inline-flex items-center gap-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5 border border-slate-200 dark:border-slate-700 shrink-0">
                                {(
                                  [
                                    { s: 'present', label: 'P', active: 'bg-emerald-600 text-white' },
                                    { s: 'late', label: 'L', active: 'bg-amber-500 text-white' },
                                    { s: 'leave', label: 'LV', active: 'bg-sky-600 text-white' },
                                    { s: 'absent', label: 'A', active: 'bg-rose-600 text-white' },
                                  ] as const
                                ).map((opt) => (
                                  <button
                                    key={opt.s}
                                    type="button"
                                    aria-label={`Set ${student.studentName} ${opt.s}`}
                                    onClick={() =>
                                      handleAdjustStudentStatus(selectedClass, selectedRecord, student.studentId, opt.s)
                                    }
                                    className={cn(
                                      'min-h-[30px] min-w-[26px] px-1.5 rounded-md text-[10px] font-bold transition-colors',
                                      student.status === opt.s
                                        ? opt.active
                                        : 'text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700'
                                    )}
                                  >
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <span
                                className={cn(
                                  'px-2 py-0.5 rounded-md font-bold text-[10px] uppercase shrink-0',
                                  student.status === 'present' &&
                                    'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
                                  student.status === 'late' &&
                                    'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
                                  student.status === 'leave' &&
                                    'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
                                  student.status === 'absent' &&
                                    'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                                )}
                              >
                                {student.status === 'present'
                                  ? 'P'
                                  : student.status === 'late'
                                  ? 'Late'
                                  : student.status === 'leave'
                                  ? 'Leave'
                                  : 'A'}
                              </span>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Bulk Absentee Push Confirmation Modal */}
      <AppModal
        isOpen={isBulkConfirmOpen}
        onClose={() => !isBulkSending && setIsBulkConfirmOpen(false)}
        title="Confirm Bulk Absentee Push"
        subtitle={`${selectedClassLabel} • ${selectedDate}`}
        maxWidth="md"
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1">
            <p className="font-bold">
              Ready to send Parent App Push alerts to {bulkTargetStudents.length} parent(s).
            </p>
            {skipAlreadyNotified && absentStudents.length > bulkTargetStudents.length && (
              <p className="text-amber-700 dark:text-amber-300">
                Skipping {absentStudents.length - bulkTargetStudents.length} parent(s) already sent App Push today.
              </p>
            )}
          </div>

          <label className="flex items-center gap-2.5 min-h-[44px] text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={skipAlreadyNotified}
              onChange={(e) => setSkipAlreadyNotified(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
            />
            <span>Skip parents already sent App Push today</span>
          </label>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300">
            <p className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
              Message Template Preview
            </p>
            <p className="leading-relaxed [overflow-wrap:anywhere]">{messageTemplate}</p>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isBulkSending}
              onClick={() => setIsBulkConfirmOpen(false)}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold justify-center whitespace-normal text-center"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isBulkSending || bulkTargetStudents.length === 0}
              onClick={handleBulkPushAbsentParents}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-sm justify-center whitespace-normal text-center"
            >
              {isBulkSending
                ? 'Sending...'
                : `Send Push (${bulkTargetStudents.length})`}
            </Button>
          </div>
        </div>
      </AppModal>
      {/* Unlock Attendance Register Confirmation Modal */}
      <AppModal
        isOpen={isUnlockConfirmOpen}
        onClose={() => !isUnlocking && setIsUnlockConfirmOpen(false)}
        title="Unlock Attendance Register"
        subtitle={`${selectedClassLabel} • ${selectedDate}`}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
            Unlocking this register allows the assigned teacher to edit and re-submit attendance for <strong>{selectedClassLabel}</strong> on <strong>{selectedDate}</strong>.
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isUnlocking}
              onClick={() => setIsUnlockConfirmOpen(false)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isUnlocking}
              onClick={handleUnlockRegister}
              className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold shadow-sm w-full sm:w-auto"
            >
              {isUnlocking ? 'Unlocking...' : 'Confirm Unlock'}
            </Button>
          </div>
        </div>
      </AppModal>

      {/* Re-Lock & Finalize Attendance Register Confirmation Modal */}
      <AppModal
        isOpen={isRelockConfirmOpen}
        onClose={() => !isUnlocking && setIsRelockConfirmOpen(false)}
        title="Re-Lock & Finalize Register"
        subtitle={`${selectedClassLabel} • ${selectedDate}`}
        maxWidth="md"
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-900 dark:text-emerald-200 space-y-1.5 leading-relaxed">
            <p>
              Re-locking finalizes <strong>{selectedClassLabel}</strong> for <strong>{selectedDate}</strong>.
            </p>
            {relockPreview.missingActiveStudents.length > 0 && (
              <p className="font-semibold text-amber-800 dark:text-amber-300">
                {relockPreview.missingActiveStudents.length} unscanned/unmarked active student(s) will be automatically marked as <strong>Absent (A)</strong> instead of locking a partial register.
              </p>
            )}
          </div>

          {relockPreview.unnotifiedAbsentees.length > 0 && (
            <label className="flex items-start gap-2.5 min-h-[44px] text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={sendAlertsOnRelock}
                onChange={(e) => setSendAlertsOnRelock(e.target.checked)}
                className="h-4 w-4 mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
              />
              <span>
                Send Parent App absentee alerts to {relockPreview.unnotifiedAbsentees.length} unnotified absent student(s)
              </span>
            </label>
          )}

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isUnlocking}
              onClick={() => setIsRelockConfirmOpen(false)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isUnlocking}
              onClick={handleRelockRegister}
              className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm w-full sm:w-auto"
            >
              <Lock className="h-3.5 w-3.5 mr-1.5 shrink-0" />
              {isUnlocking ? 'Locking...' : 'Confirm & Re-Lock Register'}
            </Button>
          </div>
        </div>
      </AppModal>

      {/* Principal All-Campus Gate / Live QR Attendance Scanner */}
      {user && (
        <QrAttendanceScannerModal
          isOpen={isQrScannerOpen}
          onClose={() => setIsQrScannerOpen(false)}
          classes={classes}
          students={users}
          attendanceRecords={attendanceList}
          actor={{ id: user.id, name: user.name, role: user.role }}
          date={getLocalTodayDate()}
          onAttendanceUpdated={loadAttendanceAndNotifications}
          title="Principal Gate & Live QR Scanner"
          subtitle={`Scanning across all ${classes.length} campus classrooms for ${getLocalTodayDate()}`}
        />
      )}

      <AttendanceClosedDialog
        isOpen={isClosedDialogOpen}
        onClose={() => setIsClosedDialogOpen(false)}
        windowState={windowState}
      />

      <StudentAttendanceHistoryModal
        isOpen={Boolean(historyStudent)}
        onClose={() => setHistoryStudent(null)}
        student={historyStudent?.student || null}
        classNameLabel={historyStudent?.classLabel}
        attendanceRecords={attendanceList}
      />
    </div>
  );
}
