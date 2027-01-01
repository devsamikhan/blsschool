import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import {
  Class,
  User,
  AttendanceRecord,
  FeeRecord,
  ExamResult,
  Homework,
  Submission,
  ParentNotification,
  Announcement,
} from '../../types';
import {
  getAllUsers,
  getAllClasses,
  getAllAttendance,
  getAllFeeRecords,
  getAllHomework,
  getAllSubmissions,
  getAllExamResults,
  getAllParentNotifications,
  getAllAnnouncements,
  markParentNotificationRead,
  createSubmission,
  updateSubmission,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import {
  isPushSupported,
  getPushEnabled,
  setPushEnabled,
  requestPushPermission,
  triggerParentPushNotification,
} from '../../lib/notifications/pushNotifier';
import {
  Bell,
  BellOff,
  BellRing,
  Calendar,
  CheckCircle2,
  AlertTriangle,
  BookOpen,
  Wallet,
  Award,
  Printer,
  Check,
  CheckCheck,
  ChevronRight,
  GraduationCap,
  MessageSquare,
  XCircle,
  Megaphone,
  ExternalLink,
  Phone,
  MessageCircle,
  FileDown,
  ZoomIn,
  Clock,
  ShieldCheck,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Card } from '@/components/ui/card';
import { Button } from '../../components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AppModal } from '../../components/common/AppModal';
import { ILLUSTRATION_ASSETS, ModuleSpotSvg } from '../../components/ui/RoleIllustration';
import { FeeVoucherModal } from '@/components/FeeVoucherModal';
import {
  exportSubjectWiseDiaryPdf,
  isAndroidWebViewEnvironment,
} from '../../lib/pdf/diaryPdfGenerator';
import { printHtmlContentSafely } from '../../lib/pdf/printBridge';
import { downloadSmartA4Pdf } from '../../lib/pdf/pythonPrintClient';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
import {
  buildWhatsAppUrls,
  getWhatsAppActionLabel,
  handleWhatsAppLinkClick,
} from '@/lib/whatsapp';
import {
  extractHomeworkMedia,
  isActiveEnrolledStudent,
  todayLocalYmd,
} from '@/lib/teacher/teacherScope';
import { calculateStudentAdvanceWallet, isAdvanceFeeRecord } from '@/lib/financeEngine';
import {
  filterFeeRecordsByLaunch,
  getFinanceLaunchConfig,
} from '@/lib/finance/launchConfig';
import { toast } from 'sonner';

const PARENT_SELECTED_CHILD_KEY = 'bls_parent_selected_child';

type ParentPopupKey = 'attendance' | 'absent' | 'fees' | 'diary' | 'results' | null;

function parseLocalDate(dateStr?: string): Date | null {
  if (!dateStr) return null;
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (ymd) {
    return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
  }
  const parsed = new Date(dateStr);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatLocalDate(dateStr?: string, options?: Intl.DateTimeFormatOptions): string {
  const d = parseLocalDate(dateStr);
  if (!d) return '—';
  return d.toLocaleDateString(undefined, options);
}

const NOTIFICATION_TYPE_CONFIG: Record<
  ParentNotification['type'],
  { label: string; badgeClass: string; unreadBgClass: string }
> = {
  absent: {
    label: 'Absent Alert',
    badgeClass: 'bg-rose-600 text-white',
    unreadBgClass: 'bg-rose-50/70 dark:bg-rose-950/25 border-rose-200 dark:border-rose-800/70',
  },
  homework: {
    label: 'Daily Diary',
    badgeClass: 'bg-indigo-600 text-white',
    unreadBgClass: 'bg-indigo-50/70 dark:bg-indigo-950/25 border-indigo-200 dark:border-indigo-800/70',
  },
  fee: {
    label: 'Fee Alert',
    badgeClass: 'bg-amber-600 text-white',
    unreadBgClass: 'bg-amber-50/70 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800/70',
  },
  result: {
    label: 'Exam Result',
    badgeClass: 'bg-emerald-600 text-white',
    unreadBgClass: 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/70',
  },
  general: {
    label: 'School Alert',
    badgeClass: 'bg-slate-700 text-white dark:bg-slate-600',
    unreadBgClass: 'bg-blue-50/70 dark:bg-blue-950/25 border-blue-200 dark:border-blue-800/70',
  },
};

interface ChildAttendanceLog {
  id: string;
  classId: string;
  date: string;
  status: 'present' | 'absent' | 'late' | 'leave';
  className: string;
  markedByName: string;
  checkInTime?: string;
  scanMethod?: 'qr' | 'manual' | 'usb';
  approvalStatus?: AttendanceRecord['approvalStatus'];
  approvedByName?: string;
  approvedAt?: string;
}

function escapeAttendanceHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCheckInBadgeText(
  log: Pick<ChildAttendanceLog, 'status' | 'checkInTime' | 'scanMethod'>
): string | null {
  if (log.status !== 'present' && log.status !== 'late') return null;
  if (!log.checkInTime) return null;
  if (log.scanMethod === 'usb') return `USB Check-In at ${log.checkInTime}`;
  if (log.scanMethod === 'manual') return `Check-In at ${log.checkInTime}`;
  return `QR Check-In at ${log.checkInTime}`;
}

function extractAbsentNotifDateKey(
  notif: ParentNotification & { targetDate?: string }
): string {
  if (typeof notif.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(notif.targetDate.trim())) {
    return notif.targetDate.trim();
  }
  const match = /\b(\d{4}-\d{2}-\d{2})\b/.exec(notif.message || '');
  if (match) return match[1];
  const parsed = new Date(notif.createdAt);
  if (!Number.isNaN(parsed.getTime())) return todayLocalYmd(parsed);
  return todayLocalYmd();
}

function getAttendanceTimestampMs(record: AttendanceRecord & { updatedAt?: string }): number {
  const raw = record.updatedAt || record.submittedAt || record.createdAt;
  if (!raw) return 0;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function formatRoleLabel(role?: string): string {
  if (!role) return 'Staff';
  const labels: Record<string, string> = {
    superadmin: 'Super Admin',
    principal: 'Principal',
    vice_principal: 'Vice Principal',
    admin: 'Admin',
    accountant: 'Accountant',
    teacher: 'Teacher',
    parent: 'Parent',
    student: 'Student',
  };
  return labels[role] || role.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function dedupeAttendanceByDateAndClass(records: AttendanceRecord[]): AttendanceRecord[] {
  const byKey = new Map<string, AttendanceRecord>();
  for (const rec of records) {
    if (!rec?.date || !rec?.classId || rec.classId === '__TEACHER_ATTENDANCE__') continue;
    const key = `${rec.date}::${rec.classId}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, rec);
      continue;
    }
    const prevApproved = prev.approvalStatus === 'approved' ? 1 : 0;
    const nextApproved = rec.approvalStatus === 'approved' ? 1 : 0;
    if (nextApproved !== prevApproved) {
      if (nextApproved > prevApproved) byKey.set(key, rec);
      continue;
    }
    const prevLocked = prev.isLocked !== false ? 1 : 0;
    const nextLocked = rec.isLocked !== false ? 1 : 0;
    if (nextLocked !== prevLocked) {
      if (nextLocked > prevLocked) byKey.set(key, rec);
      continue;
    }
    const prevTs = getAttendanceTimestampMs(prev as AttendanceRecord & { updatedAt?: string });
    const nextTs = getAttendanceTimestampMs(rec as AttendanceRecord & { updatedAt?: string });
    if (nextTs !== prevTs) {
      if (nextTs > prevTs) byKey.set(key, rec);
      continue;
    }
    if (String(rec.id || '').localeCompare(String(prev.id || '')) >= 0) {
      byKey.set(key, rec);
    }
  }
  return Array.from(byKey.values());
}

export function ParentDashboard() {
  const { user, activeTenant } = useAuth();
  const location = useLocation();
  const financeLaunchKey = JSON.stringify(
    (activeTenant?.metadata as Record<string, unknown> | undefined)?.financeLaunch ?? null
  );
  const launchConfig = useMemo(
    () => getFinanceLaunchConfig(activeTenant),
    // Depend on serialized value so fresh tenant object refs cannot trigger render/reload loops
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [financeLaunchKey]
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const urlStudentId = searchParams.get('studentId') || '';
  const urlPopup = searchParams.get('popup') || '';

  const [linkedChildren, setLinkedChildren] = useState<User[]>([]);
  const [allClassesList, setAllClassesList] = useState<Class[]>([]);
  const [childrenTodayStatus, setChildrenTodayStatus] = useState<
    Record<string, 'present' | 'absent' | 'late' | 'leave' | 'unmarked'>
  >({});
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [student, setStudent] = useState<User | null>(null);
  const [cls, setCls] = useState<Class | null>(null);

  const [attendanceLogs, setAttendanceLogs] = useState<ChildAttendanceLog[]>([]);
  const [allChildrenNotifications, setAllChildrenNotifications] = useState<ParentNotification[]>([]);
  const [parentAnnouncements, setParentAnnouncements] = useState<Announcement[]>([]);
  const [feeRecords, setFeeRecords] = useState<FeeRecord[]>([]);
  const [childHomeworks, setChildHomeworks] = useState<Homework[]>([]);
  const [childSubmissions, setChildSubmissions] = useState<Submission[]>([]);
  const [examResults, setExamResults] = useState<ExamResult[]>([]);

  const [isLoading, setIsLoading] = useState(true);
  const [isSwitchingChild, setIsSwitchingChild] = useState(false);
  const [activePopup, setActivePopup] = useState<ParentPopupKey>(null);
  const [popupDiaryShowAll, setPopupDiaryShowAll] = useState(false);
  const [showAllAnnouncements, setShowAllAnnouncements] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [isDownloadingAttendancePdf, setIsDownloadingAttendancePdf] = useState(false);
  const [isMarkingAllRead, setIsMarkingAllRead] = useState(false);
  const [doneByHomeworkId, setDoneByHomeworkId] = useState<Record<string, boolean>>({});
  const [todayKey, setTodayKey] = useState<string>(() => todayLocalYmd());
  const todayKeyRef = useRef<string>(todayKey);

  useEffect(() => {
    todayKeyRef.current = todayKey;
  }, [todayKey]);

  const childrenSectionRef = useRef<HTMLDivElement | null>(null);

  const helplineFormatted = useMemo(
    () => formatPkPhone(activeTenant?.phone || '03000136840') || '+923000136840',
    [activeTenant?.phone]
  );
  const helplineWaDigits = useMemo(
    () => normalizeWaDigits(helplineFormatted) || '923000136840',
    [helplineFormatted]
  );
  const schoolDisplayName = useMemo(
    () =>
      activeTenant?.schoolName?.trim() ||
      (typeof localStorage !== 'undefined' && localStorage.getItem('bls_school_name')?.trim()) ||
      'BLS School System',
    [activeTenant?.schoolName]
  );

  // Fee voucher modal state
  const [isVoucherOpen, setIsVoucherOpen] = useState(false);
  const [activeVoucher, setActiveVoucher] = useState<FeeRecord | null>(null);

  // Live Push Notification controls
  const [pushEnabled, setPushEnabledState] = useState<boolean>(() => getPushEnabled());
  const [pushPermission, setPushPermission] = useState<'granted' | 'denied' | 'default' | 'unsupported'>(() => {
    if (!isPushSupported()) return 'unsupported';
    return window.Notification.permission;
  });

  // Track already-initialized students & alerted IDs across child switches so initial load never spams or re-alerts
  const initializedStudentsRef = useRef<Set<string>>(new Set());
  const alertedNotifIdsRef = useRef<Set<string>>(new Set());
  const alertedAbsentKeysRef = useRef<Set<string>>(new Set());
  const selectedStudentRef = useRef<string | null>(null);
  const requestSeqRef = useRef<number>(0);

  useEffect(() => {
    selectedStudentRef.current = selectedStudentId;
  }, [selectedStudentId]);

  const clearChildScopedData = useCallback(() => {
    setCls(null);
    setAttendanceLogs([]);
    setFeeRecords([]);
    setChildHomeworks([]);
    setChildSubmissions([]);
    setExamResults([]);
  }, []);

  const fetchData = useCallback(
    async (targetStudentId?: string, options?: { silent?: boolean }) => {
      const reqId = ++requestSeqRef.current;
      const studentIds = user?.studentIds || [];
      const studentToFetch = targetStudentId || selectedStudentRef.current || studentIds[0];

      if (!studentToFetch || studentIds.length === 0) {
        setLinkedChildren([]);
        setChildrenTodayStatus({});
        setAllChildrenNotifications([]);
        setParentAnnouncements([]);
        setSelectedStudentId(null);
        setStudent(null);
        clearChildScopedData();
        setIsLoading(false);
        setIsSwitchingChild(false);
        return;
      }

      if (!options?.silent) {
        setIsLoading(true);
      }

      try {
        const [
          allUsers,
          allClasses,
          allAttendance,
          allFees,
          allHomework,
          allSubmissions,
          allResults,
          allParentNotifs,
          allAnnouncements,
        ] = await Promise.all([
          getAllUsers(),
          getAllClasses(),
          getAllAttendance(),
          getAllFeeRecords(),
          getAllHomework(),
          getAllSubmissions(),
          getAllExamResults(),
          getAllParentNotifications(),
          getAllAnnouncements(),
        ]);

        if (reqId !== requestSeqRef.current) return;

        setAllClassesList(allClasses);
        // Include both active and archived/past linked children so parents retain read-only history
        const childrenList = allUsers
          .filter((u) => studentIds.includes(u.id))
          .sort((a, b) => {
            const aActive = isActiveEnrolledStudent(a) ? 0 : 1;
            const bActive = isActiveEnrolledStudent(b) ? 0 : 1;
            if (aActive !== bActive) return aActive - bActive;
            return (a.name || '').localeCompare(b.name || '');
          });
        setLinkedChildren(childrenList);

        const linkedChildIds = new Set(childrenList.map((c) => c.id));
        // Strictly show ONLY Principal-approved attendance registers to parents
        const dedupedAttendance = dedupeAttendanceByDateAndClass(
          allAttendance.filter((rec) => rec.approvalStatus === 'approved')
        );

        const todayYmd = todayLocalYmd();
        if (todayYmd !== todayKeyRef.current) {
          setTodayKey(todayYmd);
        }
        const statusByChild: Record<string, 'present' | 'absent' | 'late' | 'leave' | 'unmarked'> = {};
        childrenList.forEach((c) => {
          statusByChild[c.id] = 'unmarked';
        });
        dedupedAttendance.forEach((record: AttendanceRecord) => {
          if (record.date !== todayYmd) return;
          record.records?.forEach((r) => {
            if (linkedChildIds.has(r.studentId)) {
              statusByChild[r.studentId] = r.status;
            }
          });
        });
        setChildrenTodayStatus(statusByChild);

        // Exclude Principal WhatsApp click audit logs from In-App unread list & toast alerts
        const allMyNotifs = allParentNotifs
          .filter((n) => linkedChildIds.has(n.studentId) && n.channel !== 'whatsapp')
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setAllChildrenNotifications(allMyNotifs);

        const childClassIds = new Set(childrenList.map((c) => c.classId).filter(Boolean));
        const now = Date.now();
        const filteredAnnouncements = allAnnouncements
          .filter((ann) => {
            if (ann.isActive === false) return false;
            if (ann.expiresAt) {
              const expTime = new Date(ann.expiresAt).getTime();
              if (!Number.isNaN(expTime) && expTime < now) return false;
            }
            const roles = ann.targetRoles || [];
            const classes = ann.targetClasses || [];
            // Never leak explicitly student-only notices to parents
            if (roles.length > 0 && !roles.includes('all') && !roles.includes('parent')) {
              return false;
            }
            if (classes.length > 0 && !classes.includes('all')) {
              return classes.some((cid) => childClassIds.has(cid));
            }
            return (
              roles.includes('parent') ||
              roles.includes('all') ||
              (classes.includes('all') && roles.length === 0)
            );
          })
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setParentAnnouncements(filteredAnnouncements);

        const child =
          childrenList.find((u) => u.id === studentToFetch) || childrenList[0] || null;
        setStudent(child);

        if (!child) {
          setSelectedStudentId(null);
          clearChildScopedData();
          return;
        }

        if (selectedStudentRef.current !== child.id) {
          setSelectedStudentId(child.id);
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(PARENT_SELECTED_CHILD_KEY, child.id);
          }
        }

        const childClass = allClasses.find((c) => c.id === child.classId) || null;
        setCls(childClass);

        // Extract deterministically deduplicated date-by-date approved attendance logs for this child
        const logsByDate = new Map<string, ChildAttendanceLog>();
        const sortedApprovedRecords = [...dedupedAttendance].sort((a, b) => {
          const tsA = getAttendanceTimestampMs(a as AttendanceRecord & { updatedAt?: string });
          const tsB = getAttendanceTimestampMs(b as AttendanceRecord & { updatedAt?: string });
          if (tsA !== tsB) return tsA - tsB;
          return String(a.id || '').localeCompare(String(b.id || ''));
        });
        sortedApprovedRecords.forEach((record: AttendanceRecord) => {
          if (record.approvalStatus !== 'approved') return;
          const entry = record.records?.find((r) => r.studentId === child.id);
          if (entry) {
            const matchedCls = allClasses.find((c) => c.id === record.classId);
            const showCheckIn = entry.status === 'present' || entry.status === 'late';
            logsByDate.set(record.date, {
              id: record.id,
              classId: record.classId,
              date: record.date,
              status: entry.status,
              className:
                record.className ||
                (matchedCls ? `${matchedCls.name} ${matchedCls.section}`.trim() : 'Class'),
              markedByName: record.markedByName || 'Class Teacher',
              checkInTime: showCheckIn ? entry.checkInTime : undefined,
              scanMethod: showCheckIn ? entry.scanMethod : undefined,
              approvalStatus: record.approvalStatus,
              approvedByName: record.approvedByName,
              approvedAt: record.approvedAt,
            });
          }
        });
        const logs = Array.from(logsByDate.values()).sort(
          (a, b) =>
            (parseLocalDate(b.date)?.getTime() || 0) - (parseLocalDate(a.date)?.getTime() || 0)
        );
        setAttendanceLogs(logs);

        // Fees (exclude soft-deleted records)
        const studentFees = allFees
          .filter((f) => f.studentId === child.id && !f.isDeleted)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setFeeRecords(studentFees);

        // Homework & Submissions (only Principal-approved or legacy entries reach Parents)
        const classHw = allHomework
          .filter(
            (hw) =>
              hw.classId === child.classId &&
              (!hw.approvalStatus ||
                hw.approvalStatus === 'approved' ||
                hw.publishedToParents === true)
          )
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setChildHomeworks(classHw);

        const studentSubs = allSubmissions.filter((s) => s.studentId === child.id);
        setChildSubmissions(studentSubs);

        // Exam Results — strictly hide unpublished drafts from parents until Principal publishes
        const studentResults = allResults
          .filter((r) => r.studentId === child.id && r.isPublished === true)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setExamResults(studentResults);

        // Real-time push detection across ALL linked active children (skip archived children)
        for (const linkedChild of childrenList.filter(isActiveEnrolledStudent)) {
          const childNotifs = allMyNotifs.filter((n) => n.studentId === linkedChild.id);
          const childAbsentDates: string[] = [];
          dedupedAttendance.forEach((record: AttendanceRecord) => {
            const entry = record.records?.find((r) => r.studentId === linkedChild.id);
            if (entry?.status === 'absent') {
              childAbsentDates.push(record.date);
            }
          });

          if (!initializedStudentsRef.current.has(linkedChild.id)) {
            childNotifs.forEach((n) => {
              alertedNotifIdsRef.current.add(n.id);
              if (n.type === 'absent' && n.senderRole !== 'principal') {
                alertedAbsentKeysRef.current.add(`${linkedChild.id}-${extractAbsentNotifDateKey(n)}`);
              }
            });
            childAbsentDates.forEach((d) =>
              alertedAbsentKeysRef.current.add(`${linkedChild.id}-${d}`)
            );
            initializedStudentsRef.current.add(linkedChild.id);
          } else {
            for (const notif of childNotifs) {
              if (!notif.isRead && !alertedNotifIdsRef.current.has(notif.id)) {
                alertedNotifIdsRef.current.add(notif.id);
                if (notif.type === 'absent' && notif.senderRole !== 'principal') {
                  const absentKey = `${linkedChild.id}-${extractAbsentNotifDateKey(notif)}`;
                  if (alertedAbsentKeysRef.current.has(absentKey)) {
                    continue;
                  }
                  alertedAbsentKeysRef.current.add(absentKey);
                }
                triggerParentPushNotification({
                  title: notif.title,
                  message: notif.message,
                  type: notif.type,
                });
              }
            }

            for (const absentDate of childAbsentDates) {
              const key = `${linkedChild.id}-${absentDate}`;
              if (!alertedAbsentKeysRef.current.has(key)) {
                alertedAbsentKeysRef.current.add(key);
                triggerParentPushNotification({
                  title: `Absent Alert: ${linkedChild.name}`,
                  message: `${linkedChild.name} was marked absent on ${formatLocalDate(absentDate)}.`,
                  type: 'absent',
                });
              }
            }
          }
        }
      } catch (error) {
        console.error('Failed to load parent dashboard', error);
        if (!options?.silent) {
          toast.error('Failed to load dashboard. Please try again.');
        }
      } finally {
        if (reqId === requestSeqRef.current) {
          if (!options?.silent) {
            setIsLoading(false);
          }
          setIsSwitchingChild(false);
        }
      }
    },
    [user?.studentIds, clearChildScopedData]
  );

  // Initial load with persisted child selection (?studentId=... -> sessionStorage -> first linked child)
  useEffect(() => {
    if (user?.studentIds && user.studentIds.length > 0) {
      const savedSessionChild =
        typeof sessionStorage !== 'undefined'
          ? sessionStorage.getItem(PARENT_SELECTED_CHILD_KEY) || ''
          : '';
      const validIds = new Set(user.studentIds);
      const initialId =
        (urlStudentId && validIds.has(urlStudentId) ? urlStudentId : '') ||
        (selectedStudentRef.current && validIds.has(selectedStudentRef.current)
          ? selectedStudentRef.current
          : '') ||
        (savedSessionChild && validIds.has(savedSessionChild) ? savedSessionChild : '') ||
        user.studentIds[0];

      setSelectedStudentId(initialId);
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(PARENT_SELECTED_CHILD_KEY, initialId);
      }
      fetchData(initialId);
    } else {
      setLinkedChildren([]);
      setChildrenTodayStatus({});
      setAllChildrenNotifications([]);
      setParentAnnouncements([]);
      setSelectedStudentId(null);
      setStudent(null);
      clearChildScopedData();
      setIsLoading(false);
      setIsSwitchingChild(false);
    }
  }, [user, urlStudentId, fetchData, clearChildScopedData]);

  // Deep-link popup context (?studentId=...&popup=absent|fees|diary|attendance|results)
  useEffect(() => {
    if (isLoading || !student || !urlPopup) return;
    const validPopups = new Set<string>(['attendance', 'absent', 'fees', 'diary', 'results']);
    if (validPopups.has(urlPopup)) {
      if (urlPopup === 'diary') {
        setPopupDiaryShowAll(false);
      }
      setActivePopup(urlPopup as ParentPopupKey);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('popup');
      setSearchParams(nextParams, { replace: true });
    }
  }, [isLoading, student, urlPopup, searchParams, setSearchParams]);

  // Smoothly focus Children switcher/profile when visiting /parent/children
  useEffect(() => {
    if (!isLoading && location.pathname.endsWith('/children') && childrenSectionRef.current) {
      childrenSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [isLoading, location.pathname]);

  // Real-time reactive event listeners
  const handleReactiveRefresh = useCallback(() => {
    if (selectedStudentRef.current) {
      fetchData(selectedStudentRef.current, { silent: true });
    }
  }, [fetchData]);

  useEventListener(EVENTS.PARENT_NOTIFICATION_CHANGE, handleReactiveRefresh);
  useEventListener(EVENTS.ATTENDANCE_CHANGE, handleReactiveRefresh);
  useEventListener(EVENTS.FEE_CHANGE, handleReactiveRefresh);
  useEventListener(EVENTS.HOMEWORK_CHANGE, handleReactiveRefresh);
  useEventListener(EVENTS.SUBMISSION_CHANGE, handleReactiveRefresh);
  useEventListener(EVENTS.EXAM_RESULT_CHANGE, handleReactiveRefresh);
  useEventListener(EVENTS.ANNOUNCEMENT_CHANGE, handleReactiveRefresh);
  useEventListener(EVENTS.USER_CHANGE, handleReactiveRefresh);

  // Midnight & visibility/focus date-rollover refresh so Today status/diary stay accurate overnight
  useEffect(() => {
    let midnightTimer: ReturnType<typeof setTimeout> | null = null;

    const checkRollover = () => {
      const nextToday = todayLocalYmd();
      if (nextToday !== todayKeyRef.current) {
        todayKeyRef.current = nextToday;
        setTodayKey(nextToday);
        handleReactiveRefresh();
      }
    };

    const scheduleMidnight = () => {
      const now = new Date();
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        1
      );
      const delayMs = Math.max(1_000, nextMidnight.getTime() - now.getTime());
      midnightTimer = setTimeout(() => {
        checkRollover();
        scheduleMidnight();
      }, delayMs);
    };

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        checkRollover();
      }
    };

    scheduleMidnight();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', checkRollover);
    }

    return () => {
      if (midnightTimer) clearTimeout(midnightTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', checkRollover);
      }
    };
  }, [handleReactiveRefresh]);

  const handleStudentSwitch = (id: string) => {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(PARENT_SELECTED_CHILD_KEY, id);
    }
    setSearchParams({ studentId: id }, { replace: true });
    if (id === selectedStudentId) return;
    setSelectedStudentId(id);
    setActivePopup(null);
    setPopupDiaryShowAll(false);
    setStudent(null);
    clearChildScopedData();
    setIsSwitchingChild(true);
    fetchData(id, { silent: true });
  };

  const handleNotificationBannerClick = async () => {
    if (pushPermission === 'default' && isPushSupported()) {
      setPushEnabled(true);
      setPushEnabledState(true);
      const result = await requestPushPermission();
      setPushPermission(result);
      if (result === 'granted') {
        toast.success('OS & In-App notifications enabled for live school alerts');
      } else if (result === 'denied') {
        toast.warning('Browser notifications are blocked; In-App alerts remain active');
      } else {
        toast.info('In-App alerts active');
      }
      return;
    }

    const next = !pushEnabled;
    setPushEnabled(next);
    setPushEnabledState(next);
    if (next) {
      toast.success(
        pushPermission === 'granted' ? 'OS + In-App alerts active' : 'In-App alerts active'
      );
    } else {
      toast.info('Live parent alerts paused');
    }
  };

  const handleMarkNotificationRead = async (notifId: string) => {
    try {
      await markParentNotificationRead(notifId);
      setAllChildrenNotifications((prev) =>
        prev.map((n) => (n.id === notifId ? { ...n, isRead: true } : n))
      );
      toast.success('Notification marked as read');
    } catch {
      toast.error('Failed to update notification status');
    }
  };

  const handleMarkAllNotificationsRead = async (unreadIds: string[]) => {
    if (unreadIds.length === 0) return;
    setIsMarkingAllRead(true);
    try {
      await Promise.all(unreadIds.map((id) => markParentNotificationRead(id)));
      const idSet = new Set(unreadIds);
      setAllChildrenNotifications((prev) =>
        prev.map((n) => (idSet.has(n.id) ? { ...n, isRead: true } : n))
      );
      toast.success('All alerts marked as read');
    } catch {
      toast.error('Failed to mark all alerts as read');
    } finally {
      setIsMarkingAllRead(false);
    }
  };

  // Derived metrics
  const parentNotifications = useMemo(() => {
    const activeId = selectedStudentId || student?.id;
    if (!activeId) return [];
    return allChildrenNotifications.filter((n) => n.studentId === activeId);
  }, [allChildrenNotifications, selectedStudentId, student?.id]);

  const attendanceStats = useMemo(() => {
    const present = attendanceLogs.filter((l) => l.status === 'present').length;
    const absent = attendanceLogs.filter((l) => l.status === 'absent').length;
    const late = attendanceLogs.filter((l) => l.status === 'late').length;
    const leave = attendanceLogs.filter((l) => l.status === 'leave').length;
    const total = attendanceLogs.length;
    const percent = total > 0 ? Math.round(((present + late) / total) * 100) : null;
    const todayStr = todayKey;
    const todayLog = attendanceLogs.find((l) => l.date === todayStr) || null;
    const todayStatus: 'present' | 'absent' | 'late' | 'leave' | 'pending' =
      todayLog?.status || 'pending';
    const monthPrefix = todayStr.slice(0, 7);
    const monthLogs = attendanceLogs.filter((l) => l.date.startsWith(monthPrefix));
    const monthPresent = monthLogs.filter((l) => l.status === 'present').length;
    const monthAbsent = monthLogs.filter((l) => l.status === 'absent').length;
    const monthLate = monthLogs.filter((l) => l.status === 'late').length;
    const monthLeave = monthLogs.filter((l) => l.status === 'leave').length;
    const monthTotal = monthLogs.length;
    const monthPercent =
      monthTotal > 0 ? Math.round(((monthPresent + monthLate) / monthTotal) * 100) : null;
    return {
      present,
      absent,
      late,
      leave,
      total,
      percent,
      todayStatus,
      todayLog,
      todayStr,
      monthPrefix,
      monthPresent,
      monthAbsent,
      monthLate,
      monthLeave,
      monthTotal,
      monthPercent,
    };
  }, [attendanceLogs, todayKey]);

  const todayApprovedReportNotif = useMemo(() => {
    const todayStr = attendanceStats.todayStr;
    return (
      parentNotifications.find(
        (n) =>
          n.targetDate === todayStr &&
          (Boolean(n.reportData) || Boolean(n.approvedByName))
      ) || null
    );
  }, [parentNotifications, attendanceStats.todayStr]);

  const todayApprovedByName = useMemo(() => {
    if (attendanceStats.todayLog?.approvalStatus === 'approved') {
      return attendanceStats.todayLog.approvedByName || 'Principal';
    }
    return (
      todayApprovedReportNotif?.reportData?.approvedByName ||
      todayApprovedReportNotif?.approvedByName ||
      ''
    );
  }, [attendanceStats.todayLog, todayApprovedReportNotif]);

  const handlePrintStudentAttendanceReport = useCallback(() => {
    if (!student) return;
    const clsLabel = cls ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}` : 'Unassigned';
    const regNo = student.regNo || student.schoolId || 'N/A';
    const parentName = user?.name || 'Parent';
    const printedBy = `${parentName} (Parent)`;
    const printedAt = new Date().toLocaleString('en-GB');
    const todayCheckIn =
      attendanceStats.todayLog && formatCheckInBadgeText(attendanceStats.todayLog)
        ? formatCheckInBadgeText(attendanceStats.todayLog)
        : todayApprovedReportNotif?.checkInTime
        ? `Check-In at ${todayApprovedReportNotif.checkInTime}`
        : '—';
    const approvalText = todayApprovedByName
      ? `Approved by ${todayApprovedByName}`
      : attendanceStats.todayLog
      ? 'Pending Principal Approval'
      : 'Not Yet Marked Today';

    const historyRowsHtml = attendanceLogs
      .map((log, idx) => {
        const checkIn = formatCheckInBadgeText(log) || '—';
        const approvalLabel =
          log.approvalStatus === 'approved'
            ? `Approved (${log.approvedByName || 'Principal'})`
            : 'Pending Principal';
        return `
          <tr>
            <td style="text-align:center;color:#64748b">${idx + 1}</td>
            <td style="font-family:monospace">${escapeAttendanceHtml(log.date)}</td>
            <td>${escapeAttendanceHtml(log.className)}</td>
            <td style="font-weight:700;text-transform:uppercase">${escapeAttendanceHtml(log.status)}</td>
            <td>${escapeAttendanceHtml(checkIn)}</td>
            <td>${escapeAttendanceHtml(approvalLabel)}</td>
          </tr>`;
      })
      .join('');

    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Student Attendance Report - ${escapeAttendanceHtml(student.name)}</title>
  <style>
    @page { size: A4 portrait; margin: 14mm; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #0f172a; margin: 0; font-size: 12px; }
    .header { background: #0f172a; color: #fff; padding: 14px 18px; border-radius: 8px; display: flex; justify-content: space-between; gap: 12px; }
    .header h1 { margin: 0; font-size: 16px; }
    .header p { margin: 4px 0 0; font-size: 11px; color: #cbd5e1; }
    .profile { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin: 12px 0; }
    .box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; background: #f8fafc; font-size: 11px; }
    .kpis { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; margin: 12px 0; }
    .kpi { border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px; text-align: center; }
    .kpi .lbl { font-size: 9px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .kpi .val { font-size: 15px; font-weight: 800; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 11px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }
    th { background: #e2e8f0; font-size: 10px; text-transform: uppercase; }
    tr:nth-child(even) td { background: #f8fafc; }
    .footer { margin-top: 16px; padding-top: 8px; border-top: 1px solid #cbd5e1; display: flex; justify-content: space-between; font-size: 10px; color: #475569; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>${escapeAttendanceHtml(schoolDisplayName)}</h1>
      <p>Student Daily Attendance Report</p>
    </div>
    <div style="text-align:right;font-size:11px">
      <div><strong>Date:</strong> ${escapeAttendanceHtml(attendanceStats.todayStr)}</div>
      <div><strong>Month:</strong> ${escapeAttendanceHtml(attendanceStats.monthPrefix)}</div>
    </div>
  </div>
  <div class="profile">
    <div class="box"><strong>Student Name:</strong> ${escapeAttendanceHtml(student.name)}</div>
    <div class="box"><strong>Reg No:</strong> ${escapeAttendanceHtml(regNo)}</div>
    <div class="box"><strong>Class:</strong> ${escapeAttendanceHtml(clsLabel)}</div>
    <div class="box"><strong>Father Name:</strong> ${escapeAttendanceHtml(student.fatherName || '—')}</div>
    <div class="box"><strong>Today's Status:</strong> ${escapeAttendanceHtml(attendanceStats.todayStatus.toUpperCase())} (${escapeAttendanceHtml(todayCheckIn || '—')})</div>
    <div class="box"><strong>Principal Approval:</strong> ${escapeAttendanceHtml(approvalText)}</div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="lbl">Month Present</div><div class="val" style="color:#047857">${attendanceStats.monthPresent}</div></div>
    <div class="kpi"><div class="lbl">Month Late</div><div class="val" style="color:#b45309">${attendanceStats.monthLate}</div></div>
    <div class="kpi"><div class="lbl">Month Leave</div><div class="val" style="color:#0369a1">${attendanceStats.monthLeave}</div></div>
    <div class="kpi"><div class="lbl">Month Absent</div><div class="val" style="color:#be123c">${attendanceStats.monthAbsent}</div></div>
    <div class="kpi"><div class="lbl">Month %</div><div class="val">${attendanceStats.monthPercent === null ? '—' : `${attendanceStats.monthPercent}%`}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:32px;text-align:center">#</th>
        <th>Date</th>
        <th>Class</th>
        <th>Status</th>
        <th>Check-In Time</th>
        <th>Principal Approval</th>
      </tr>
    </thead>
    <tbody>
      ${historyRowsHtml || '<tr><td colspan="6" style="text-align:center;color:#64748b">No attendance history logged yet.</td></tr>'}
    </tbody>
  </table>
  <div class="footer">
    <span>Printed By: ${escapeAttendanceHtml(printedBy)} | ${escapeAttendanceHtml(printedAt)}</span>
    <span>Overall: P ${attendanceStats.present} / L ${attendanceStats.late} / LV ${attendanceStats.leave} / A ${attendanceStats.absent} (${attendanceStats.percent === null ? '—' : `${attendanceStats.percent}%`})</span>
  </div>
  <script>window.onload = function () { setTimeout(function () { window.print(); }, 180); };</script>
</body>
</html>`;

    const res = printHtmlContentSafely(html, {
      title: `Attendance Report - ${student.name}`,
      downloadFallbackFilename: `attendance_report_${regNo}_${attendanceStats.todayStr}.html`,
    });
    if (res.method === 'download') {
      toast.info(`Direct print unavailable — downloaded printable attendance report for ${student.name}.`);
    } else if (res.ok) {
      toast.success(`Prepared printable attendance report for ${student.name}.`);
    } else {
      toast.error('Unable to start printing on this device. Please try Download A4 PDF.');
    }
  }, [
    student,
    cls,
    user?.name,
    schoolDisplayName,
    attendanceStats,
    attendanceLogs,
    todayApprovedReportNotif,
    todayApprovedByName,
  ]);

  const handleDownloadStudentAttendancePdf = useCallback(async () => {
    if (!student) return;
    try {
      setIsDownloadingAttendancePdf(true);
      const clsLabel = cls ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}` : 'Unassigned';
      const regNo = student.regNo || student.schoolId || 'N/A';
      const parentName = user?.name || 'Parent';
      const printedBy = `${parentName} (Parent)`;
      const todayCheckIn =
        attendanceStats.todayLog && formatCheckInBadgeText(attendanceStats.todayLog)
          ? formatCheckInBadgeText(attendanceStats.todayLog)
          : todayApprovedReportNotif?.checkInTime || '-';
      const approvalText = todayApprovedByName
        ? `Approved by ${todayApprovedByName}`
        : 'Pending Principal Approval';

      const rows = attendanceLogs.map((log, idx) => [
        idx + 1,
        log.date,
        log.className,
        log.status.toUpperCase(),
        formatCheckInBadgeText(log) || '-',
        log.approvalStatus === 'approved'
          ? `Approved (${log.approvedByName || 'Principal'})`
          : 'Pending',
      ]);

      const safeSlug = `${student.name}_${attendanceStats.todayStr}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');

      const res = await downloadSmartA4Pdf(
        'report',
        {
          schoolName: schoolDisplayName,
          title: `Student Attendance Report - ${student.name}`,
          subtitle: `RegNo: ${regNo} | Class: ${clsLabel} | Father: ${student.fatherName || '-'} | ${approvalText}`,
          docRef: `SAR-${regNo}`,
          printedBy,
          printedByName: parentName,
          printedByRole: 'Parent',
          printedAt: new Date().toLocaleString('en-GB'),
          orientation: 'portrait',
          summary: [
            {
              label: `Today (${attendanceStats.todayStr})`,
              value: `${attendanceStats.todayStatus.toUpperCase()}${todayCheckIn && todayCheckIn !== '-' ? ` (${todayCheckIn})` : ''}`,
            },
            {
              label: 'Month Present / Late',
              value: `${attendanceStats.monthPresent} / ${attendanceStats.monthLate}`,
            },
            {
              label: 'Month Leave / Absent',
              value: `${attendanceStats.monthLeave} / ${attendanceStats.monthAbsent}`,
            },
            {
              label: 'Month / Overall %',
              value: `${attendanceStats.monthPercent === null ? '-' : `${attendanceStats.monthPercent}%`} / ${attendanceStats.percent === null ? '-' : `${attendanceStats.percent}%`}`,
            },
          ],
          sections: [
            {
              heading: `Daily Attendance History (${attendanceLogs.length} day(s)) — ${approvalText}`,
              headers: ['#', 'Date', 'Class', 'Status', 'Check-In', 'Approval'],
              rows,
              summary: [
                { label: 'Student', value: `${student.name} (${regNo})` },
                { label: 'Father', value: student.fatherName || '-' },
                { label: 'Printed By', value: printedBy },
              ],
            },
          ],
        },
        `student_attendance_${safeSlug}.pdf`
      );

      if (res.ok) {
        toast.success(`Downloaded A4 PDF: ${res.filename}`);
      } else {
        toast.error('Could not generate A4 PDF. Please try Print Report.');
      }
    } catch {
      toast.error('Failed to generate attendance PDF.');
    } finally {
      setIsDownloadingAttendancePdf(false);
    }
  }, [
    student,
    cls,
    user?.name,
    schoolDisplayName,
    attendanceStats,
    attendanceLogs,
    todayApprovedReportNotif,
    todayApprovedByName,
  ]);

  const absentLogs = useMemo(
    () => attendanceLogs.filter((l) => l.status === 'absent'),
    [attendanceLogs]
  );

  const alertNotifications = useMemo(
    () =>
      parentNotifications.filter(
        (n) =>
          !n.type ||
          n.type === 'absent' ||
          n.type === 'homework' ||
          n.type === 'fee' ||
          n.type === 'result' ||
          n.type === 'general'
      ),
    [parentNotifications]
  );

  const unreadAbsentNotifications = useMemo(
    () => parentNotifications.filter((n) => !n.isRead && n.type === 'absent'),
    [parentNotifications]
  );

  const unreadAlertCount = useMemo(
    () => alertNotifications.filter((n) => !n.isRead).length,
    [alertNotifications]
  );

  const launchScopedFeeRecords = useMemo(
    () => filterFeeRecordsByLaunch(feeRecords, launchConfig),
    [feeRecords, launchConfig]
  );

  const billableFeeRecords = useMemo(
    () => launchScopedFeeRecords.filter((f) => !isAdvanceFeeRecord(f)),
    [launchScopedFeeRecords]
  );

  const feeStats = useMemo(() => {
    const totalPaid = billableFeeRecords.reduce((sum, f) => sum + (f.paid || 0), 0);
    const totalPending = billableFeeRecords.reduce(
      (sum, f) => sum + (f.balance ?? Math.max(0, (f.totalFee || 0) - (f.paid || 0))),
      0
    );
    const advanceBalance = calculateStudentAdvanceWallet(launchScopedFeeRecords).advanceBalance;
    return {
      totalPaid,
      totalPending,
      count: billableFeeRecords.length,
      advanceBalance,
    };
  }, [billableFeeRecords, launchScopedFeeRecords]);

  const diarySummaryMeta = useMemo(() => {
    const todayStr = todayKey;
    const getEntryDate = (hw: Homework) => {
      if (hw.diaryDate?.trim()) return hw.diaryDate.trim();
      if (hw.createdAt) {
        const parsed = new Date(hw.createdAt);
        if (!Number.isNaN(parsed.getTime())) return todayLocalYmd(parsed);
      }
      return '';
    };

    const datedEntries = childHomeworks.map((hw) => ({ hw, dateKey: getEntryDate(hw) }));
    const sortedDates = Array.from(
      new Set(datedEntries.map((x) => x.dateKey).filter(Boolean))
    ).sort((a, b) => b.localeCompare(a));
    const latestDate = sortedDates[0] || '';
    const todayCount = datedEntries.filter((x) => x.dateKey === todayStr).length;
    const latestDayEntries = latestDate
      ? datedEntries.filter((x) => x.dateKey === latestDate).map((x) => x.hw)
      : childHomeworks;

    return {
      total: childHomeworks.length,
      todayCount,
      latestDate,
      latestDayEntries,
      getEntryDate,
    };
  }, [childHomeworks, todayKey]);

  const popupDiaryEntries = useMemo(() => {
    const base = popupDiaryShowAll ? childHomeworks : diarySummaryMeta.latestDayEntries;
    return [...base].sort((a, b) => (a.subject || '').localeCompare(b.subject || ''));
  }, [popupDiaryShowAll, childHomeworks, diarySummaryMeta.latestDayEntries]);

  const gradedFeedbackItems = useMemo(() => {
    return childSubmissions
      .filter(
        (s) =>
          !s.id.startsWith('chk-') &&
          (s.status === 'checked' || s.status === 'returned' || Boolean(s.feedback?.trim()))
      )
      .map((sub) => {
        const hw = childHomeworks.find((h) => h.id === sub.homeworkId);
        return { sub, hw };
      })
      .sort(
        (a, b) =>
          new Date(b.sub.checkedAt || b.sub.submittedAt).getTime() -
          new Date(a.sub.checkedAt || a.sub.submittedAt).getTime()
      );
  }, [childSubmissions, childHomeworks]);

  // Sync Home Diary checklist state from localStorage + cloud `chk-` submissions
  useEffect(() => {
    const activeId = student?.id || selectedStudentId || '';
    if (!activeId) {
      setDoneByHomeworkId({});
      return;
    }
    const merged: Record<string, boolean> = {};
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(`bls_parent_hw_done_${activeId}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            Object.entries(parsed as Record<string, unknown>).forEach(([k, v]) => {
              if (typeof v === 'boolean') merged[k] = v;
            });
          }
        }
      } catch {
        // ignore corrupted localStorage
      }
    }
    childSubmissions
      .filter((s) => s.studentId === activeId && s.id.startsWith('chk-'))
      .forEach((s) => {
        merged[s.homeworkId] = s.status === 'checked';
      });
    setDoneByHomeworkId(merged);
  }, [student?.id, selectedStudentId, childSubmissions]);

  const togglePopupHomeworkDone = useCallback(
    async (hw: Homework) => {
      const activeId = student?.id || '';
      if (!activeId || (student && !isActiveEnrolledStudent(student))) return;
      const nextDone = !doneByHomeworkId[hw.id];
      setDoneByHomeworkId((prev) => {
        const next = { ...prev, [hw.id]: nextDone };
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(`bls_parent_hw_done_${activeId}`, JSON.stringify(next));
          } catch {
            // ignore storage quota errors
          }
        }
        return next;
      });

      const chkId = `chk-${activeId}-${hw.id}`;
      const nowIso = new Date().toISOString();
      const existingChk = childSubmissions.find((s) => s.id === chkId);
      try {
        if (existingChk) {
          await updateSubmission(chkId, {
            status: nextDone ? 'checked' : 'pending',
            checkedAt: nextDone ? nowIso : '',
            checkedBy: user?.name || 'Parent',
            submissionText: nextDone ? 'Completed at home' : 'Pending',
          });
        } else {
          await createSubmission({
            id: chkId,
            homeworkId: hw.id,
            studentId: activeId,
            studentName: student?.name || 'Student',
            submissionText: nextDone ? 'Completed at home' : 'Pending',
            attachments: [],
            submittedAt: nowIso,
            status: nextDone ? 'checked' : 'pending',
            marks: null,
            totalMarks: hw.totalMarks ?? null,
            feedback: '',
            checkedAt: nextDone ? nowIso : '',
            checkedBy: user?.name || 'Parent',
          } as Omit<Submission, 'id'>);
        }
      } catch {
        toast.error('Saved locally — cloud sync will retry when online.');
      }
    },
    [student?.id, student?.name, doneByHomeworkId, childSubmissions, user?.name]
  );

  const latestResult = examResults[0] || null;

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-6xl mx-auto">
        <div className="rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-7 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0 flex-1">
              <Skeleton className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl shrink-0" />
              <div className="space-y-2 min-w-0 flex-1">
                <Skeleton className="h-4 w-36 max-w-full rounded-full" />
                <Skeleton className="h-7 w-full max-w-[13rem] rounded-lg" />
                <Skeleton className="h-4 w-full max-w-[11rem] rounded-lg" />
              </div>
            </div>
            <Skeleton className="h-10 w-full sm:w-44 rounded-xl shrink-0" />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-5">
          {[0, 1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className={cn(
                'p-5 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-5',
                idx < 3 ? 'lg:col-span-2' : idx === 3 ? 'lg:col-span-3' : 'sm:col-span-2 lg:col-span-3'
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <Skeleton className="w-14 h-11 rounded-xl shrink-0" />
                <Skeleton className="h-6 w-20 rounded-full shrink-0" />
              </div>
              <div className="space-y-2 min-w-0">
                <Skeleton className="h-5 w-40 max-w-full rounded-md" />
                <Skeleton className="h-3.5 w-52 max-w-full rounded-md" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!user?.studentIds || user.studentIds.length === 0 || linkedChildren.length === 0 || (!student && !isSwitchingChild)) {
    return (
      <div className="max-w-2xl mx-auto py-12 animate-in fade-in duration-500">
        <Card className="p-8 sm:p-10 text-center border-slate-200 dark:border-slate-800 rounded-3xl space-y-4">
          <div className="w-16 h-16 bg-amber-50 dark:bg-amber-500/10 rounded-full flex items-center justify-center mx-auto border border-amber-200 dark:border-amber-500/20">
            <AlertTriangle className="h-8 w-8 text-amber-500" />
          </div>
          <div className="space-y-2">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              {!user?.studentIds || user.studentIds.length === 0
                ? 'No Child Linked to This Account'
                : 'Linked Child Profile Unavailable'}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
              Please contact the {schoolDisplayName} office to link your child&apos;s registration, or sign in directly using your child&apos;s App Registration ID (e.g. <span className="font-mono font-semibold">BLS-25-0001</span>) and PIN.
            </p>
          </div>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <a
              href={`tel:${helplineFormatted}`}
              className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5"
            >
              <Phone className="h-3.5 w-3.5 text-indigo-600" /> Call Office ({helplineFormatted})
            </a>
            <a
              href={buildWhatsAppUrls({ phone: helplineWaDigits }).primaryUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={getWhatsAppActionLabel('Contact Support via')}
              onClick={(e) =>
                handleWhatsAppLinkClick(e, {
                  phone: helplineWaDigits,
                  recipientName: 'School Support',
                })
              }
              className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Support
            </a>
            <Button asChild variant="outline" className="min-h-[44px] rounded-xl text-xs font-semibold">
              <Link to="/parent/diary">Open Diary Hub</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-[44px] rounded-xl text-xs font-semibold">
              <Link to="/settings">Account Settings</Link>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const classLabel = cls ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}` : 'Unassigned';
  const childRegNo = student?.regNo || student?.schoolId || 'N/A';

  const notifLabel =
    pushPermission === 'default' && isPushSupported()
      ? 'Enable OS Alerts'
      : !pushEnabled
      ? 'Alerts Paused'
      : pushPermission === 'granted'
      ? 'OS + In-App ON'
      : 'In-App Alerts Active';

  const standingBadgeClass =
    latestResult?.standing === 'PROMOTED'
      ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
      : latestResult?.standing === 'PROBATION'
      ? 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
      : latestResult?.standing === 'HELD'
      ? 'bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700';

  const todayBadgeStyles: Record<'present' | 'absent' | 'late' | 'leave' | 'pending', { label: string; cls: string }> = {
    present: {
      label: 'Today: Present',
      cls: 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
    },
    absent: {
      label: 'Today: Absent',
      cls: 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
    },
    late: {
      label: 'Today: Late',
      cls: 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    },
    leave: {
      label: 'Today: Leave',
      cls: 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800',
    },
    pending: {
      label: 'Today: Pending',
      cls: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
    },
  };
  const todayBadge = todayBadgeStyles[attendanceStats.todayStatus];

  return (
    <div className="space-y-5 sm:space-y-6 max-w-6xl mx-auto animate-in fade-in slide-in-from-bottom-3 duration-500">
      {/* Multi-Child Scrollable Compact Switcher */}
      {linkedChildren.length > 1 && (
        <div
          ref={childrenSectionRef}
          className={cn(
            'bg-white dark:bg-slate-900 border rounded-2xl p-2.5 shadow-xs space-y-2',
            location.pathname.endsWith('/children')
              ? 'border-emerald-400 dark:border-emerald-700 ring-2 ring-emerald-500/20'
              : 'border-slate-200/80 dark:border-slate-800'
          )}
        >
          <div className="flex items-center justify-between px-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              My Children ({linkedChildren.length})
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Tap to switch child
            </span>
          </div>
          <div className="flex items-stretch gap-2 overflow-x-auto overscroll-x-contain pb-1 snap-x">
            {linkedChildren.map((childItem) => {
              const isActive = childItem.id === selectedStudentId;
              const isArchivedChild = !isActiveEnrolledStudent(childItem);
              const childCls = allClassesList.find((c) => c.id === childItem.classId);
              const childClsLabel = childCls
                ? `${childCls.name}${childCls.section ? ` (${childCls.section})` : ''}`
                : 'Unassigned';
              const childUnreadCount = allChildrenNotifications.filter(
                (n) => n.studentId === childItem.id && !n.isRead
              ).length;
              const childToday = childrenTodayStatus[childItem.id] || 'unmarked';
              const statusDotClass =
                childToday === 'present'
                  ? 'bg-emerald-500'
                  : childToday === 'absent'
                  ? 'bg-rose-500'
                  : childToday === 'late'
                  ? 'bg-amber-500'
                  : childToday === 'leave'
                  ? 'bg-blue-500'
                  : 'bg-slate-400';
              const statusDotLabel =
                childToday === 'present'
                  ? 'Present today'
                  : childToday === 'absent'
                  ? 'Absent today'
                  : childToday === 'late'
                  ? 'Late today'
                  : childToday === 'leave'
                  ? 'On leave today'
                  : 'Attendance unmarked today';
              return (
                <button
                  key={childItem.id}
                  type="button"
                  onClick={() => handleStudentSwitch(childItem.id)}
                  className={cn(
                    'snap-start min-h-[52px] min-w-[185px] sm:min-w-[200px] max-w-[250px] shrink-0 px-3 py-2 rounded-xl text-left transition-all active:scale-[0.98] flex flex-col justify-between gap-1 border',
                    isActive
                      ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                      : 'bg-slate-50 dark:bg-slate-800/80 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  )}
                >
                  <div className="flex items-center justify-between gap-2 w-full min-w-0">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span
                        title={statusDotLabel}
                        aria-label={statusDotLabel}
                        className={cn(
                          'h-2.5 w-2.5 rounded-full shrink-0',
                          statusDotClass,
                          isActive && 'ring-2 ring-white/90'
                        )}
                      />
                      <span className="text-xs font-bold truncate min-w-0">{childItem.name}</span>
                      {isArchivedChild && (
                        <span
                          className={cn(
                            'px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0',
                            isActive
                              ? 'bg-white/20 text-white'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                          )}
                        >
                          Read-Only
                        </span>
                      )}
                    </span>
                    {childUnreadCount > 0 && (
                      <span
                        className={cn(
                          'shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-bold',
                          isActive
                            ? 'bg-rose-500 text-white'
                            : 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                        )}
                      >
                        {childUnreadCount}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-1.5 w-full min-w-0">
                    <span
                      className={cn(
                        'text-[10px] font-semibold px-1.5 py-0.5 rounded-md truncate',
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                      )}
                    >
                      Class {childClsLabel}
                    </span>
                    <span
                      className={cn(
                        'text-[10px] font-mono px-1.5 py-0.5 rounded-md shrink-0',
                        isActive
                          ? 'bg-white/15 text-white'
                          : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                      )}
                    >
                      {childItem.regNo || childItem.schoolId}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Serene Minimalist Hero Strip & Body (Skeleton while switching sibling) */}
      {isSwitchingChild || !student ? (
        <div className="space-y-6">
          <div className="rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-7 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0 flex-1">
                <Skeleton className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl shrink-0" />
                <div className="space-y-2 min-w-0 flex-1">
                  <Skeleton className="h-4 w-36 max-w-full rounded-full" />
                  <Skeleton className="h-7 w-full max-w-[13rem] rounded-lg" />
                  <Skeleton className="h-4 w-full max-w-[11rem] rounded-lg" />
                </div>
              </div>
              <Skeleton className="h-10 w-full sm:w-44 rounded-xl shrink-0" />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-5">
            {[0, 1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className={cn(
                  'p-5 sm:p-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-5',
                  idx < 3 ? 'lg:col-span-2' : idx === 3 ? 'lg:col-span-3' : 'sm:col-span-2 lg:col-span-3'
                )}
              >
                <Skeleton className="w-14 h-11 rounded-xl" />
                <Skeleton className="h-5 w-40 max-w-full rounded-md" />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
      {/* Serene Minimalist Hero Strip */}
      <div
        ref={linkedChildren.length <= 1 ? childrenSectionRef : undefined}
        className="relative overflow-hidden rounded-3xl border border-slate-200/80 dark:border-slate-800 bg-gradient-to-br from-white via-emerald-50/40 to-indigo-50/40 dark:from-slate-900 dark:via-slate-900 dark:to-emerald-950/20 p-4 sm:p-7 shadow-sm"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="flex items-center gap-4 sm:gap-5 min-w-0">
            <div className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-2xl overflow-hidden border border-emerald-200/80 dark:border-emerald-800/60 shadow-sm shrink-0 bg-white dark:bg-slate-950">
              <img
                src={ILLUSTRATION_ASSETS.parent}
                alt="Parent Portal"
                className="w-full h-full object-cover"
              />
            </div>

            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                Assalam-o-Alaikum, {user?.name || 'Parent'} &bull;{' '}
                <span className="font-medium text-slate-600 dark:text-slate-300">
                  {attendanceStats.todayStatus === 'absent'
                    ? `${student?.name || 'Student'} was marked absent today — review alerts below.`
                    : feeStats.totalPending > 0
                    ? `Rs ${feeStats.totalPending.toLocaleString()} fee balance is pending.`
                    : attendanceStats.percent !== null && attendanceStats.percent < 85
                    ? `Attendance is ${attendanceStats.percent}% — aim for 85%+ consistency.`
                    : `Everything looks on track for ${student?.name || 'your child'}.`}
                </span>
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center max-w-full truncate px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-mono tabular-nums text-[11px] font-bold border border-slate-200/80 dark:border-slate-700">
                  RegNo: {childRegNo}
                </span>
                {student && !isActiveEnrolledStudent(student) && (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[11px] font-bold border border-amber-200 dark:border-amber-800">
                    Archived / Past Student &bull; Read-Only History
                  </span>
                )}
              </div>

              <h1
                title={student?.name || 'Student Profile'}
                className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words line-clamp-2"
              >
                {student?.name || 'Student Profile'}
              </h1>

              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 font-medium flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="inline-flex items-center gap-1.5 text-slate-800 dark:text-slate-200 font-semibold min-w-0 break-words">
                  <GraduationCap className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  Class {classLabel}
                </span>
                {student?.fatherName && (
                  <span className="text-slate-600 dark:text-slate-300 break-words">
                    &bull; S/O {student.fatherName}
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* Unified Live Notification Control */}
          <div className="flex flex-wrap items-center gap-3 self-start lg:self-center shrink-0 w-full sm:w-auto">
            <button
              type="button"
              onClick={handleNotificationBannerClick}
              className={cn(
                'min-h-[44px] w-full sm:w-auto justify-center inline-flex items-center gap-2 px-4 py-2 rounded-xl border text-xs font-bold transition-all',
                pushPermission === 'default' && isPushSupported()
                  ? 'bg-indigo-600 hover:bg-indigo-500 border-indigo-600 text-white shadow-sm'
                  : pushEnabled
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/60'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              )}
            >
              {pushPermission === 'default' && isPushSupported() ? (
                <BellRing className="h-4 w-4" />
              ) : pushEnabled ? (
                <Bell className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <BellOff className="h-4 w-4" />
              )}
              <span>{notifLabel}</span>
            </button>

            <ModuleSpotSvg topic="dashboard" className="hidden xl:block w-14 h-10 opacity-90" />
          </div>
        </div>
      </div>

      {/* Subtle 1-Click Unread Absent Alert Banner */}
      {unreadAbsentNotifications.length > 0 && (
        <button
          type="button"
          onClick={() => setActivePopup('absent')}
          className="w-full min-h-[44px] text-left rounded-2xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/90 dark:bg-rose-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-rose-100/80 dark:hover:bg-rose-950/50 transition-all group"
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <span className="inline-flex rounded-full h-2.5 w-2.5 bg-rose-600 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-rose-900 dark:text-rose-200 truncate">
                {unreadAbsentNotifications[0].title}
              </p>
              <p className="text-[11px] text-rose-700 dark:text-rose-300 truncate">
                {unreadAbsentNotifications[0].message}
              </p>
            </div>
          </div>
          <span className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 text-white text-[11px] font-bold group-hover:bg-rose-500 transition-colors">
            Open Alert <ChevronRight className="h-3 w-3" />
          </span>
        </button>
      )}

      {/* Visible School Announcements & Circulars Strip */}
      {parentAnnouncements.length > 0 && (
        <div className="rounded-2xl border border-indigo-200/80 dark:border-indigo-900/60 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="h-8 w-8 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                <Megaphone className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  School Notices ({parentAnnouncements.length})
                </h2>
              </div>
            </div>
            {parentAnnouncements.length > 2 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowAllAnnouncements((v) => !v)}
                className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold"
              >
                {showAllAnnouncements ? 'Show Less' : `View All (${parentAnnouncements.length})`}
              </Button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {parentAnnouncements.slice(0, showAllAnnouncements ? undefined : 2).map((ann) => {
              const targetClsIds = (ann.targetClasses || []).filter((c) => c && c !== 'all');
              const targetLabel =
                targetClsIds.length === 0
                  ? 'All Classes'
                  : targetClsIds
                      .map((cid) => {
                        const found = allClassesList.find((c) => c.id === cid);
                        return found ? `Class ${found.name}${found.section ? ` (${found.section})` : ''}` : cid;
                      })
                      .join(', ');
              return (
                <div
                  key={ann.id}
                  className="p-3.5 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-100 dark:border-indigo-900/50 space-y-1.5 min-w-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-xs font-bold text-slate-900 dark:text-white break-words">
                      {ann.title}
                    </span>
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800 shrink-0">
                      {targetLabel}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-300 line-clamp-2 break-words">
                    {ann.message}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {ann.createdByName || 'School Office'} &bull; {new Date(ann.createdAt).toLocaleDateString()}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Today at a Glance Strip */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xs space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="h-2 w-2 rounded-full bg-emerald-500 shrink-0" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Today at a Glance
            </h2>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
              &bull; {formatLocalDate(attendanceStats.todayStr, { weekday: 'short', month: 'short', day: 'numeric' })}
            </span>
          </div>
          <Button
            asChild
            size="sm"
            variant="outline"
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-bold text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30 hover:bg-indigo-100/80 dark:hover:bg-indigo-900/40 shrink-0"
          >
            <Link to={`/parent/diary${student?.id ? `?studentId=${encodeURIComponent(student.id)}` : ''}`}>
              Open Full Diary &amp; PDF &rarr;
            </Link>
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          {/* Today's Attendance Arrival Card */}
          <div className="md:col-span-4 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:border-cyan-300 dark:hover:border-cyan-700 transition-all flex flex-col justify-between gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setActivePopup('attendance')}
              className="text-left w-full space-y-2 focus:outline-none"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Today&apos;s Arrival
                </span>
                <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold border', todayBadge.cls)}>
                  {todayBadge.label}
                </span>
              </div>
              <div className="space-y-1.5">
                <p className="text-xs text-slate-700 dark:text-slate-200 font-medium break-words">
                  {attendanceStats.todayLog
                    ? `${attendanceStats.todayLog.className} • Marked by ${attendanceStats.todayLog.markedByName}`
                    : 'Awaiting today’s classroom roll call'}
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  {attendanceStats.todayLog && formatCheckInBadgeText(attendanceStats.todayLog) && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800 text-[10px] font-bold">
                      <Clock className="h-3 w-3 shrink-0" />
                      {formatCheckInBadgeText(attendanceStats.todayLog)}
                    </span>
                  )}
                  {todayApprovedByName && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800 text-[10px] font-bold">
                      <ShieldCheck className="h-3 w-3 shrink-0" />
                      Approved by {todayApprovedByName}
                    </span>
                  )}
                </div>
              </div>
            </button>

            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handlePrintStudentAttendanceReport}
                className="min-h-[44px] flex-1 px-2.5 rounded-lg text-[11px] font-semibold gap-1 bg-white dark:bg-slate-900"
              >
                <Printer className="h-3.5 w-3.5 shrink-0" /> Print Report
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isDownloadingAttendancePdf}
                onClick={handleDownloadStudentAttendancePdf}
                className="min-h-[44px] flex-1 px-2.5 rounded-lg text-[11px] font-semibold gap-1 bg-white dark:bg-slate-900 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300"
              >
                <FileDown className="h-3.5 w-3.5 shrink-0" />{' '}
                {isDownloadingAttendancePdf ? 'Generating...' : 'Download PDF'}
              </Button>
            </div>
          </div>

          {/* Today's / Latest Diary Subject Preview */}
          <div className="md:col-span-8 p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-2 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                {diarySummaryMeta.todayCount > 0
                  ? `Today’s Diary Preview (${diarySummaryMeta.todayCount} subjects)`
                  : diarySummaryMeta.latestDate
                  ? `Latest Diary Preview (${formatLocalDate(diarySummaryMeta.latestDate)})`
                  : 'Home Diary Preview'}
              </span>
              {diarySummaryMeta.latestDayEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPopupDiaryShowAll(false);
                    setActivePopup('diary');
                  }}
                  className="min-h-[44px] inline-flex items-center px-2.5 rounded-lg text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Quick View ({diarySummaryMeta.latestDayEntries.length})
                </button>
              )}
            </div>

            {diarySummaryMeta.latestDayEntries.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No Principal-approved diary entries published for Class {classLabel} yet.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {diarySummaryMeta.latestDayEntries.slice(0, 3).map((hw) => (
                  <div
                    key={hw.id}
                    className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 min-w-0 space-y-0.5"
                  >
                    <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 max-w-full truncate">
                      {hw.subject}
                    </span>
                    <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {hw.title}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 5 Minimalist Illustrated Action Cards (Symmetrical 3 + 2 Bento Grid) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-5">
        {/* 1. Attendance Summary */}
        <Card
          role="button"
          tabIndex={0}
          onClick={() => setActivePopup('attendance')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setActivePopup('attendance');
            }
          }}
          className="lg:col-span-2 p-5 sm:p-6 rounded-2xl border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 hover:shadow-lg hover:border-cyan-300 dark:hover:border-cyan-700/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:scale-[0.98] transition-all cursor-pointer group flex flex-col justify-between gap-4"
        >
          <div className="flex items-start justify-between gap-3">
            <ModuleSpotSvg topic="attendance" className="w-14 h-11 shrink-0" />
            <span
              className={cn(
                'shrink-0 max-w-[165px] truncate px-2.5 py-1 rounded-full text-[11px] font-bold tabular-nums border',
                attendanceStats.percent === null
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  : attendanceStats.percent >= 75
                  ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                  : 'bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
              )}
            >
              {attendanceStats.percent === null ? 'No Logs Yet' : `${attendanceStats.percent}% Rate`}
            </span>
          </div>
          <div className="min-w-0 space-y-1.5">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center justify-between gap-2">
              <span className="truncate">Attendance Summary</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400 group-hover:translate-x-0.5 group-hover:text-cyan-500 transition-all" />
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={cn(
                  'inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border',
                  todayBadge.cls
                )}
              >
                {todayBadge.label}
              </span>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {attendanceStats.present} Present &bull; {attendanceStats.absent} Absent &bull;{' '}
              {attendanceStats.late} Late
              {attendanceStats.leave > 0 ? ` • ${attendanceStats.leave} Leave` : ''}
            </p>
          </div>
        </Card>

        {/* 2. Absent Notification */}
        <Card
          role="button"
          tabIndex={0}
          onClick={() => setActivePopup('absent')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setActivePopup('absent');
            }
          }}
          className={cn(
            'lg:col-span-2 p-5 sm:p-6 rounded-2xl bg-white dark:bg-slate-900 hover:shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:scale-[0.98] transition-all cursor-pointer group flex flex-col justify-between gap-4',
            unreadAlertCount > 0
              ? 'border-rose-300 dark:border-rose-800/80 shadow-sm shadow-rose-500/10'
              : 'border-slate-200/80 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700/60'
          )}
        >
          <div className="flex items-start justify-between gap-3">
            <ModuleSpotSvg topic="announcements" className="w-14 h-11 shrink-0" />
            {unreadAlertCount > 0 ? (
              <span className="shrink-0 max-w-[160px] truncate inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-600 text-white shadow-sm">
                <BellRing className="h-3 w-3 shrink-0" />
                {unreadAlertCount} Unread
              </span>
            ) : (
              <span className="shrink-0 max-w-[160px] truncate px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                {absentLogs.length + alertNotifications.length} Logged
              </span>
            )}
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center justify-between gap-2">
              <span className="truncate">Alerts &amp; Absences</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400 group-hover:translate-x-0.5 group-hover:text-rose-500 transition-all" />
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
              {absentLogs.length} absence {absentLogs.length === 1 ? 'date' : 'dates'} &bull;{' '}
              {alertNotifications.length} {alertNotifications.length === 1 ? 'alert' : 'alerts'} &bull;{' '}
              {parentAnnouncements.length} {parentAnnouncements.length === 1 ? 'circular' : 'circulars'}
            </p>
          </div>
        </Card>

        {/* 3. Fee Summary */}
        <Card
          role="button"
          tabIndex={0}
          onClick={() => setActivePopup('fees')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setActivePopup('fees');
            }
          }}
          className="lg:col-span-2 p-5 sm:p-6 rounded-2xl border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 hover:shadow-lg hover:border-emerald-300 dark:hover:border-emerald-700/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:scale-[0.98] transition-all cursor-pointer group flex flex-col justify-between gap-4"
        >
          <div className="flex items-start justify-between gap-3">
            <ModuleSpotSvg topic="fees" className="w-14 h-11 shrink-0" />
            <span
              className={cn(
                'shrink-0 max-w-[160px] truncate px-2.5 py-1 rounded-full text-[11px] font-bold tabular-nums border',
                feeStats.totalPending > 0
                  ? 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                  : 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
              )}
            >
              {feeStats.totalPending > 0 ? `Rs ${feeStats.totalPending.toLocaleString()} Due` : 'All Clear'}
            </span>
          </div>
          <div className="min-w-0 space-y-1">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center justify-between gap-2">
              <span className="truncate">Fee Summary</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400 group-hover:translate-x-0.5 group-hover:text-emerald-500 transition-all" />
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Paid Rs {feeStats.totalPaid.toLocaleString()} &bull; {feeStats.count}{' '}
              {feeStats.count === 1 ? 'voucher' : 'vouchers'}
            </p>
            {feeStats.advanceBalance > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-[10px] font-bold">
                Advance Wallet: Rs {feeStats.advanceBalance.toLocaleString()}
              </span>
            )}
          </div>
        </Card>

        {/* 4. Home Diary */}
        <Card
          role="button"
          tabIndex={0}
          onClick={() => {
            setPopupDiaryShowAll(false);
            setActivePopup('diary');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setPopupDiaryShowAll(false);
              setActivePopup('diary');
            }
          }}
          className="lg:col-span-3 p-5 sm:p-6 rounded-2xl border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 hover:shadow-lg hover:border-amber-300 dark:hover:border-amber-700/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:scale-[0.98] transition-all cursor-pointer group flex flex-col justify-between gap-4"
        >
          <div className="flex items-start justify-between gap-3">
            <ModuleSpotSvg topic="diary" className="w-14 h-11 shrink-0" />
            <span className="shrink-0 max-w-[160px] truncate px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              {diarySummaryMeta.todayCount > 0
                ? `${diarySummaryMeta.todayCount} Today`
                : `${diarySummaryMeta.total} Entries`}
            </span>
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center justify-between gap-2">
              <span className="truncate">Home Diary</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400 group-hover:translate-x-0.5 group-hover:text-amber-500 transition-all" />
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
              {diarySummaryMeta.total > 0
                ? `Latest: ${formatLocalDate(diarySummaryMeta.latestDate)} • ${diarySummaryMeta.total} approved`
                : 'No approved classwork or homework entries yet'}
            </p>
          </div>
        </Card>

        {/* 5. Results & Feedback */}
        <Card
          role="button"
          tabIndex={0}
          onClick={() => setActivePopup('results')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setActivePopup('results');
            }
          }}
          className="sm:col-span-2 lg:col-span-3 p-5 sm:p-6 rounded-2xl border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 hover:shadow-lg hover:border-indigo-300 dark:hover:border-indigo-700/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:scale-[0.98] transition-all cursor-pointer group flex flex-col justify-between gap-4"
        >
          <div className="flex items-start justify-between gap-3">
            <ModuleSpotSvg topic="results" className="w-14 h-11 shrink-0" />
            <span
              className={cn(
                'shrink-0 max-w-[160px] truncate px-2.5 py-1 rounded-full text-[11px] font-bold border uppercase',
                standingBadgeClass
              )}
            >
              {latestResult?.standing || 'In Progress'}
            </span>
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center justify-between gap-2">
              <span className="truncate">Results &amp; Feedback</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400 group-hover:translate-x-0.5 group-hover:text-indigo-500 transition-all" />
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
              {examResults.length} report {examResults.length === 1 ? 'card' : 'cards'} &bull;{' '}
              {gradedFeedbackItems.length} teacher remarks
            </p>
          </div>
        </Card>
      </div>

      {/* POPUP 1: Attendance Summary */}
      <AppModal
        isOpen={activePopup === 'attendance'}
        onClose={() => setActivePopup(null)}
        title="Attendance Summary"
        subtitle={`${student?.name || ''} (${childRegNo}) • Class ${classLabel}`}
        maxWidth="lg"
      >
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60">
            <div className="min-w-0">
              <p className="text-xs font-bold text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                {todayApprovedByName
                  ? `Today's Report Approved by ${todayApprovedByName}`
                  : 'Official Student Attendance Report'}
              </p>
              <p className="text-[11px] text-indigo-700/90 dark:text-indigo-300/90">
                Month ({attendanceStats.monthPrefix}): P {attendanceStats.monthPresent} &bull; L{' '}
                {attendanceStats.monthLate} &bull; LV {attendanceStats.monthLeave} &bull; A{' '}
                {attendanceStats.monthAbsent} (
                {attendanceStats.monthPercent === null ? '—%' : `${attendanceStats.monthPercent}%`})
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handlePrintStudentAttendanceReport}
                className="min-h-[44px] flex-1 sm:flex-initial px-3 rounded-xl text-xs font-semibold gap-1.5 bg-white dark:bg-slate-900"
              >
                <Printer className="h-3.5 w-3.5 shrink-0" /> Print Report
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={isDownloadingAttendancePdf}
                onClick={handleDownloadStudentAttendancePdf}
                className="min-h-[44px] flex-1 sm:flex-initial px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold gap-1.5"
              >
                <FileDown className="h-3.5 w-3.5 shrink-0" />
                {isDownloadingAttendancePdf ? 'Generating...' : 'Download PDF'}
              </Button>
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Overall Attendance
              </span>
              <span className="text-2xl font-extrabold text-slate-900 dark:text-white">
                {attendanceStats.percent === null ? '—%' : `${attendanceStats.percent}%`}
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
              <div
                className={cn(
                  'h-full rounded-full transition-all duration-500',
                  attendanceStats.percent === null
                    ? 'bg-slate-300 dark:bg-slate-600'
                    : attendanceStats.percent >= 75
                    ? 'bg-emerald-500'
                    : 'bg-rose-500'
                )}
                style={{ width: `${attendanceStats.percent ?? 0}%` }}
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
              <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800/50 text-center">
                <p className="text-lg font-bold text-emerald-700 dark:text-emerald-300">
                  {attendanceStats.present}
                </p>
                <p className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                  Present
                </p>
              </div>
              <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200/70 dark:border-rose-800/50 text-center">
                <p className="text-lg font-bold text-rose-700 dark:text-rose-300">
                  {attendanceStats.absent}
                </p>
                <p className="text-[10px] font-bold uppercase text-rose-700 dark:text-rose-300">
                  Absent
                </p>
              </div>
              <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/50 text-center">
                <p className="text-lg font-bold text-amber-700 dark:text-amber-300">
                  {attendanceStats.late}
                </p>
                <p className="text-[10px] font-bold uppercase text-amber-700 dark:text-amber-300">
                  Late
                </p>
              </div>
              <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200/70 dark:border-blue-800/50 text-center">
                <p className="text-lg font-bold text-blue-700 dark:text-blue-300">
                  {attendanceStats.leave}
                </p>
                <p className="text-[10px] font-bold uppercase text-blue-700 dark:text-blue-300">
                  Leave
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Daily Attendance Log
            </h4>
            {attendanceLogs.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                No attendance records logged yet.
              </div>
            ) : (
              <div className="space-y-2">
                {attendanceLogs.map((log) => {
                  const checkInText = formatCheckInBadgeText(log);
                  return (
                  <div
                    key={`${log.id}-${log.date}`}
                    className="flex items-center justify-between gap-2 p-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Calendar className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs font-bold text-slate-900 dark:text-white">
                          {formatLocalDate(log.date, {
                            weekday: 'short',
                            year: 'numeric',
                            month: 'short',
                            day: 'numeric',
                          })}
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                          {log.className} &bull; {log.markedByName}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {checkInText && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800 text-[10px] font-bold">
                              <Clock className="h-3 w-3 shrink-0" />
                              {checkInText}
                            </span>
                          )}
                          {log.approvalStatus === 'approved' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800 text-[10px] font-bold">
                              <ShieldCheck className="h-3 w-3 shrink-0" />
                              Approved by {log.approvedByName || 'Principal'}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <span
                      className={cn(
                        'px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase shrink-0',
                        log.status === 'present' &&
                          'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
                        log.status === 'absent' &&
                          'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
                        log.status === 'late' &&
                          'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
                        log.status === 'leave' &&
                          'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                      )}
                    >
                      {log.status}
                    </span>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </AppModal>

      {/* POPUP 2: Absent Notification & School Alerts */}
      <AppModal
        isOpen={activePopup === 'absent'}
        onClose={() => setActivePopup(null)}
        title="Alerts & Absent Notifications"
        subtitle={`Absence records, diary/fee/result alerts, and school circulars for ${student?.name || ''}`}
        maxWidth="lg"
      >
        <div className="space-y-6">
          {/* Teacher & Principal Push Messages */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                School Alerts &amp; Messages ({alertNotifications.length})
              </h4>
              {unreadAlertCount > 0 && (
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">
                    {unreadAlertCount} Unread
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isMarkingAllRead}
                    onClick={() =>
                      handleMarkAllNotificationsRead(
                        alertNotifications.filter((n) => !n.isRead).map((n) => n.id)
                      )
                    }
                    className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold gap-1.5 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    {isMarkingAllRead ? 'Marking...' : 'Mark All Read'}
                  </Button>
                </div>
              )}
            </div>

            {alertNotifications.length === 0 ? (
              <div className="p-5 text-center text-xs text-slate-500 dark:text-slate-400 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                No absentee, diary, fee, result, or Principal alerts yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {alertNotifications.map((notif) => {
                  const cfg =
                    NOTIFICATION_TYPE_CONFIG[notif.type] || NOTIFICATION_TYPE_CONFIG.general;
                  return (
                    <div
                      key={notif.id}
                      className={cn(
                        'p-4 rounded-2xl border transition-all space-y-2.5',
                        !notif.isRead
                          ? cfg.unreadBgClass
                          : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-800'
                      )}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span
                              className={cn(
                                'px-2 py-0.5 rounded-md text-[10px] font-bold uppercase shrink-0',
                                cfg.badgeClass
                              )}
                            >
                              {cfg.label}
                            </span>
                            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 min-w-0 break-words">
                              {notif.senderName} ({formatRoleLabel(notif.senderRole)})
                            </span>
                          </div>
                          <h5 className="text-sm font-bold text-slate-900 dark:text-white break-words">
                            {notif.title}
                          </h5>
                          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed break-words">
                            {notif.message}
                          </p>
                          {(notif.reportData || notif.approvedByName) && (
                            <div className="mt-2 p-2.5 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-indigo-200/80 dark:border-indigo-800/60 text-[11px] space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <span className="inline-flex items-center gap-1 font-bold text-indigo-700 dark:text-indigo-300">
                                  <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                                  Approved by {notif.reportData?.approvedByName || notif.approvedByName || 'Principal'}
                                </span>
                                {notif.reportData?.date && (
                                  <span className="font-mono text-slate-500 dark:text-slate-400">
                                    {notif.reportData.date}
                                  </span>
                                )}
                              </div>
                              {notif.reportData && (
                                <p className="text-slate-600 dark:text-slate-300">
                                  {notif.reportData.className} &bull; Status:{' '}
                                  <strong className="uppercase">{notif.reportData.status}</strong>
                                  {notif.reportData.checkInTime ? ` (${notif.reportData.checkInTime})` : ''}
                                  {typeof notif.reportData.presentCount === 'number'
                                    ? ` • Class: P ${notif.reportData.presentCount}, L ${notif.reportData.lateCount ?? 0}, LV ${notif.reportData.leaveCount ?? 0}, A ${notif.reportData.absentCount ?? 0}`
                                    : ''}
                                </p>
                              )}
                            </div>
                          )}
                        </div>

                        {!notif.isRead ? (
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => handleMarkNotificationRead(notif.id)}
                            className="shrink-0 w-full sm:w-auto min-h-[44px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-1.5"
                          >
                            <Check className="h-3.5 w-3.5" /> Mark as Read
                          </Button>
                        ) : (
                          <span className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Read
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {new Date(notif.createdAt).toLocaleString()}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Parent Announcements & School Circulars */}
          {parentAnnouncements.length > 0 && (
            <div className="space-y-2.5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Megaphone className="h-3.5 w-3.5 text-indigo-500" /> School Announcements &amp; Circulars ({parentAnnouncements.length})
              </h4>
              <div className="space-y-2">
                {parentAnnouncements.map((ann) => (
                  <div
                    key={ann.id}
                    className="p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                      <span className="text-xs font-bold text-slate-900 dark:text-white min-w-0 break-words">
                        {ann.title}
                      </span>
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300 shrink-0">
                        {ann.type || 'general'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line break-words">
                      {ann.message}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
                      {ann.createdByName || 'School Office'} &bull;{' '}
                      {new Date(ann.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* All Absence Dates from Attendance Logs */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              All Recorded Absence Dates ({absentLogs.length})
            </h4>
            {absentLogs.length === 0 ? (
              <div className="p-5 text-center text-xs text-emerald-700 dark:text-emerald-400 rounded-2xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-800/50 font-medium">
                No absences recorded in attendance registers.
              </div>
            ) : (
              <div className="space-y-2">
                {absentLogs.map((log) => (
                  <div
                    key={`${log.id}-${log.date}`}
                    className="flex items-center justify-between gap-2 p-3 rounded-xl border border-rose-200/70 dark:border-rose-900/50 bg-white dark:bg-slate-900"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <XCircle className="h-4 w-4 text-rose-500 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-white">
                          {formatLocalDate(log.date, {
                            weekday: 'long',
                            year: 'numeric',
                            month: 'short',
                            day: 'numeric',
                          })}
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                          {log.className} &bull; Marked by {log.markedByName}
                        </p>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300 shrink-0">
                      Absent
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </AppModal>

      {/* POPUP 3: Fee Summary */}
      <AppModal
        isOpen={activePopup === 'fees'}
        onClose={() => setActivePopup(null)}
        title="Fee Summary & Vouchers"
        subtitle={`${student?.name || ''} (${childRegNo})`}
        maxWidth="lg"
      >
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60">
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                Total Paid
              </p>
              <p className="text-xl font-extrabold tabular-nums text-emerald-800 dark:text-emerald-200 mt-1 flex items-center gap-1.5">
                <Wallet className="h-4 w-4" />
                Rs {feeStats.totalPaid.toLocaleString()}
              </p>
            </div>
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60">
              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                Pending Balance
              </p>
              <p className="text-xl font-extrabold tabular-nums text-amber-800 dark:text-amber-200 mt-1 flex items-center gap-1.5">
                <Wallet className="h-4 w-4" />
                Rs {feeStats.totalPending.toLocaleString()}
              </p>
            </div>
          </div>

          {feeStats.advanceBalance > 0 && (
            <div className="p-3.5 rounded-2xl bg-indigo-50/80 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                  Advance Wallet Credit
                </p>
                <p className="text-[11px] text-indigo-600/90 dark:text-indigo-300/90">
                  Credit on file
                </p>
              </div>
              <span className="text-base font-extrabold tabular-nums text-indigo-800 dark:text-indigo-200 shrink-0">
                Rs {feeStats.advanceBalance.toLocaleString()}
              </span>
            </div>
          )}

          <div className="space-y-2.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Monthly Vouchers / Challans
            </h4>
            {billableFeeRecords.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                No fee vouchers generated for this student yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {billableFeeRecords.map((fee) => {
                  const remaining =
                    fee.balance ?? Math.max(0, (fee.totalFee || 0) - (fee.paid || 0));
                  return (
                    <div
                      key={fee.id}
                      className="p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-slate-900 dark:text-white">
                            {fee.month} {fee.year}
                          </span>
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            {fee.feeType}
                          </span>
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase',
                              fee.status === 'paid' &&
                                'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
                              fee.status === 'partial' &&
                                'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
                              (fee.status === 'pending' || fee.status === 'overdue') &&
                                'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                            )}
                          >
                            {fee.status}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300">
                          Total: Rs {(fee.totalFee || 0).toLocaleString()} &bull; Paid: Rs{' '}
                          {(fee.paid || 0).toLocaleString()} &bull; Due: Rs {remaining.toLocaleString()}
                        </p>
                      </div>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setActivePopup(null);
                          setActiveVoucher(fee);
                          setIsVoucherOpen(true);
                        }}
                        className="w-full sm:w-auto min-h-[44px] rounded-xl text-xs font-bold gap-1.5 shrink-0 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                      >
                        <Printer className="h-3.5 w-3.5" /> View / Print Voucher
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </AppModal>

      {/* POPUP 4: Home Diary */}
      <AppModal
        isOpen={activePopup === 'diary'}
        onClose={() => setActivePopup(null)}
        title="Home Diary"
        subtitle={`Class ${classLabel} • ${childHomeworks.length} approved entries`}
        maxWidth="lg"
      >
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60">
            <div className="min-w-0 space-y-0.5">
              <div className="text-xs text-indigo-900 dark:text-indigo-200 font-semibold">
                Daily Home Diary &amp; Subject PDF
              </div>
              {isAndroidWebViewEnvironment() && (
                <p className="text-[11px] text-indigo-700/90 dark:text-indigo-300/90">
                  Android APK: PDF opens in viewer or saves directly to Downloads.
                </p>
              )}
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
              <Button
                asChild
                size="sm"
                variant="outline"
                className="min-h-[44px] px-3 rounded-xl text-xs font-semibold gap-1.5 border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 bg-white dark:bg-slate-900"
              >
                <Link
                  to={`/parent/diary${student?.id ? `?studentId=${encodeURIComponent(student.id)}` : ''}`}
                  onClick={() => setActivePopup(null)}
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Full Diary Hub
                </Link>
              </Button>
              {popupDiaryEntries.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  disabled={isDownloadingPdf}
                  onClick={() => {
                    setIsDownloadingPdf(true);
                    try {
                      const result = exportSubjectWiseDiaryPdf({
                        className: classLabel,
                        studentName: student?.name || 'Student',
                        studentRegNo: childRegNo,
                        diaryDate:
                          popupDiaryEntries[0]?.diaryDate ||
                          diarySummaryMeta.latestDate ||
                          todayLocalYmd(),
                        entries: popupDiaryEntries,
                      });
                      if (result.outcome === 'opened') {
                        toast.success('Opened Subject-Wise Diary PDF');
                      } else if (result.outcome === 'blocked-fallback') {
                        toast.info(
                          `Saved diary PDF directly to Downloads (${result.filename}).`
                        );
                      } else {
                        toast.success(`Downloaded PDF: ${result.filename}`);
                      }
                    } catch (err) {
                      console.error('Failed to generate diary PDF:', err);
                      toast.error('Could not generate diary PDF. Please try again.');
                    } finally {
                      setIsDownloadingPdf(false);
                    }
                  }}
                  className="min-h-[44px] px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold gap-1.5"
                >
                  <Printer className="h-3.5 w-3.5" />
                  {isDownloadingPdf ? 'Generating PDF...' : 'Download Subject-Wise PDF'}
                </Button>
              )}
            </div>
          </div>

          {/* Latest Day vs All Dates Switcher */}
          {childHomeworks.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => setPopupDiaryShowAll(false)}
                  className={cn(
                    'min-h-[44px] px-3 rounded-lg text-xs font-semibold transition-all',
                    !popupDiaryShowAll
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  )}
                >
                  Latest ({diarySummaryMeta.latestDate ? formatLocalDate(diarySummaryMeta.latestDate) : 'Recent'})
                </button>
                <button
                  type="button"
                  onClick={() => setPopupDiaryShowAll(true)}
                  className={cn(
                    'min-h-[44px] px-3 rounded-lg text-xs font-semibold transition-all',
                    popupDiaryShowAll
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300'
                  )}
                >
                  All Dates ({childHomeworks.length})
                </button>
              </div>
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Showing {popupDiaryEntries.length} {popupDiaryEntries.length === 1 ? 'subject' : 'subjects'}
              </span>
            </div>
          )}

          {popupDiaryEntries.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
              No homework or diary entries published for Class {classLabel} yet.
            </div>
          ) : (
            popupDiaryEntries.map((hw) => {
              const sub = childSubmissions.find(
                (s) => s.homeworkId === hw.id && !s.id.startsWith('chk-')
              );
              const isHomeDone = Boolean(doneByHomeworkId[hw.id]);
              const entryDateKey = diarySummaryMeta.getEntryDate(hw);
              const isTodayEntry = entryDateKey === todayKey;
              const displayBody = hw.aiSummary?.trim() || hw.description;
              const { images, files } = extractHomeworkMedia(hw);

              return (
                <div
                  key={hw.id}
                  className="p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5 min-w-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 shrink-0 max-w-full truncate">
                        {hw.subject}
                      </span>
                      {entryDateKey && (
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                          {formatLocalDate(entryDateKey)}
                        </span>
                      )}
                      <h5 className="text-sm font-bold text-slate-900 dark:text-white min-w-0 break-words">
                        {hw.title}
                      </h5>
                    </div>

                    {sub?.status === 'checked' ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 shrink-0">
                        <CheckCircle2 className="h-3 w-3" /> Checked &bull; {sub.marks ?? '-'}/
                        {hw.totalMarks}
                      </span>
                    ) : sub?.status === 'pending' ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 shrink-0">
                        <CheckCircle2 className="h-3 w-3" /> Submitted
                      </span>
                    ) : sub?.status === 'returned' ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300 shrink-0">
                        <AlertTriangle className="h-3 w-3" /> Revision Requested
                      </span>
                    ) : isTodayEntry ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 shrink-0">
                        <CheckCircle2 className="h-3 w-3" /> Approved &bull; Today
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 shrink-0">
                        <BookOpen className="h-3 w-3" /> Classwork &amp; Homework
                      </span>
                    )}
                  </div>

                  {displayBody && (
                    <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line break-words">
                      {displayBody}
                    </p>
                  )}

                  {(images.length > 0 || files.length > 0) && (
                    <div className="space-y-2 pt-1">
                      {images.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {images.map((imgUrl, idx) => (
                            <button
                              key={`${hw.id}-img-${idx}`}
                              type="button"
                              onClick={() => setLightboxImage(imgUrl)}
                              className="relative group rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 hover:border-indigo-400 transition-colors"
                              aria-label="Zoom attached diary photo"
                            >
                              <img
                                src={imgUrl}
                                alt={`${hw.subject} diary attachment`}
                                className="h-20 w-24 sm:h-24 sm:w-28 object-cover"
                              />
                              <span className="absolute bottom-1 right-1 p-1 rounded-md bg-slate-900/75 text-white">
                                <ZoomIn className="h-3 w-3" />
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {files.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {files.map((file, idx) => (
                            <a
                              key={`${hw.id}-file-${idx}`}
                              href={file.url}
                              download={file.name}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 text-xs font-semibold text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-700"
                            >
                              <FileDown className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate max-w-[180px]">{file.name}</span>
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800 min-w-0">
                    <span className="inline-flex items-center gap-1 min-w-0 break-words">
                      <BookOpen className="h-3 w-3 shrink-0" /> {hw.teacherName}
                      {hw.approvedBy ? ` • Verified by ${hw.approvedBy}` : ''}
                      {' • '}Due: {formatLocalDate(hw.dueDate)}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void togglePopupHomeworkDone(hw)}
                        aria-pressed={isHomeDone}
                        className={cn(
                          'min-h-[44px] px-3 rounded-xl text-[11px] font-bold border inline-flex items-center gap-1.5 transition-all active:scale-[0.98]',
                          isHomeDone
                            ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-emerald-400'
                        )}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        {isHomeDone ? 'Done' : 'Mark Done'}
                      </button>
                      <Link
                        to={`/parent/diary${student?.id ? `?studentId=${encodeURIComponent(student.id)}` : ''}#hw-${encodeURIComponent(hw.id)}`}
                        onClick={() => setActivePopup(null)}
                        className="min-h-[44px] px-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold inline-flex items-center gap-1 hover:bg-indigo-100 dark:hover:bg-indigo-900/40"
                      >
                        Checklist <ChevronRight className="h-3.5 w-3.5" />
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </AppModal>

      {/* POPUP 5: Results & Teacher Feedback */}
      <AppModal
        isOpen={activePopup === 'results'}
        onClose={() => setActivePopup(null)}
        title="Results & Teacher Feedback"
        subtitle={`${student?.name || ''} (${childRegNo})`}
        maxWidth="xl"
      >
        <div className="space-y-6">
          {/* Exam Report Cards */}
          <div className="space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <Award className="h-3.5 w-3.5 text-amber-500" /> Exam Report Card Breakdown
            </h4>

            {examResults.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                No exam results published yet.
              </div>
            ) : (
              examResults.map((res) => {
                const exams = res.exams || [];
                const totalMax = exams.reduce((s, e) => s + (e.totalMarks || 0), 0);
                const totalObt = exams.reduce((s, e) => s + (e.obtainedMarks || 0), 0);
                const pct = totalMax > 0 ? ((totalObt / totalMax) * 100).toFixed(1) : '0.0';

                return (
                  <div
                    key={res.id}
                    className="p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-900 dark:text-white">
                          Session {res.session}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-300">
                          Total: {totalObt}/{totalMax} ({pct}%) &bull; Rank: {res.rank || 'N/A'}
                        </p>
                      </div>
                      <span
                        className={cn(
                          'px-2.5 py-1 rounded-full text-[11px] font-bold uppercase',
                          res.standing === 'PROMOTED' &&
                            'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
                          res.standing === 'PROBATION' &&
                            'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
                          res.standing === 'HELD' &&
                            'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                        )}
                      >
                        {res.standing}
                      </span>
                    </div>

                    {/* Mobile Stacked Subject Rows (360px safe) */}
                    <div className="sm:hidden divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
                      {exams.map((ex, idx) => (
                        <div
                          key={`${res.id}-${ex.subject}-mob-${idx}`}
                          className="p-3 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-bold text-slate-800 dark:text-slate-200 truncate">
                              {ex.subject}
                            </p>
                            <p className="text-[11px] font-mono text-slate-600 dark:text-slate-400 mt-0.5">
                              {ex.obtainedMarks} / {ex.totalMarks} marks
                            </p>
                          </div>
                          <span className="px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 font-bold text-xs border border-indigo-100 dark:border-indigo-800 shrink-0">
                            {ex.grade}
                          </span>
                        </div>
                      ))}
                    </div>

                    {/* Desktop / Tablet Subject Table */}
                    <div className="hidden sm:block overflow-x-auto overscroll-x-contain rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900">
                      <table className="hidden sm:table w-full text-xs text-left">
                        <thead className="bg-slate-50 dark:bg-slate-800/70 text-[10px] uppercase text-slate-600 dark:text-slate-300">
                          <tr>
                            <th className="px-3 py-2 font-bold">Subject</th>
                            <th className="px-3 py-2 font-bold text-right">Obtained</th>
                            <th className="px-3 py-2 font-bold text-right">Total</th>
                            <th className="px-3 py-2 font-bold text-right">Grade</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {exams.map((ex, idx) => (
                            <tr key={`${res.id}-${ex.subject}-${idx}`}>
                              <td className="px-3 py-2 font-semibold text-slate-800 dark:text-slate-200">
                                {ex.subject}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-slate-700 dark:text-slate-300">
                                {ex.obtainedMarks}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-slate-600 dark:text-slate-300">
                                {ex.totalMarks}
                              </td>
                              <td className="px-3 py-2 text-right font-bold text-indigo-600 dark:text-indigo-400">
                                {ex.grade}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {res.remarks && (
                      <p className="text-xs italic text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-900 px-3 py-2 rounded-xl border border-slate-200/60 dark:border-slate-800 break-words">
                        <span className="font-semibold not-italic">Exam Remarks: </span>
                        {res.remarks}
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Teacher Homework Grading Feedback */}
          <div className="space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <MessageSquare className="h-3.5 w-3.5 text-indigo-500 shrink-0" /> Teacher Homework Grading
              Feedback ({gradedFeedbackItems.length})
            </h4>

            {gradedFeedbackItems.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                No graded homework feedback recorded yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {gradedFeedbackItems.map(({ sub, hw }) => (
                  <div
                    key={sub.id}
                    className="p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2 min-w-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                        {hw?.subject && (
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 shrink-0">
                            {hw.subject}
                          </span>
                        )}
                        <span className="text-xs font-bold text-slate-900 dark:text-white min-w-0 break-words">
                          {hw?.title || 'Homework Assignment'}
                        </span>
                      </div>

                      <span
                        className={cn(
                          'px-2.5 py-0.5 rounded-full text-[11px] font-bold shrink-0',
                          sub.status === 'checked'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                        )}
                      >
                        {sub.status === 'checked'
                          ? `Score: ${sub.marks ?? '-'} / ${sub.totalMarks ?? hw?.totalMarks ?? '-'}`
                          : 'Revision Requested'}
                      </span>
                    </div>

                    {sub.feedback && (
                      <p className="text-xs text-slate-700 dark:text-slate-300 italic bg-slate-50 dark:bg-slate-800/50 p-2.5 rounded-xl border border-slate-100 dark:border-slate-800 break-words">
                        &ldquo;{sub.feedback}&rdquo;
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 min-w-0">
                      <span className="min-w-0 break-words">
                        Checked by {sub.checkedBy || hw?.teacherName || 'Teacher'}
                      </span>
                      <span className="shrink-0">
                        {new Date(sub.checkedAt || sub.submittedAt).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </AppModal>

      {/* School Office Helpline & WhatsApp Support Card */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            {schoolDisplayName} — Helpline
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Questions? Call or message the office at{' '}
            <span className="font-mono tabular-nums font-semibold">{helplineFormatted}</span>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <a
            href={`tel:${helplineFormatted}`}
            className="min-h-[44px] flex-1 sm:flex-initial px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-1.5"
          >
            <Phone className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            Call Office
          </a>
          {(() => {
            const supportMsg = `Assalam-o-Alaikum, I am the guardian of ${student?.name || 'a student'} (${childRegNo}, Class ${classLabel}).`;
            return (
              <a
                href={buildWhatsAppUrls({ phone: helplineWaDigits, message: supportMsg }).primaryUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={getWhatsAppActionLabel('Contact Support via')}
                onClick={(e) =>
                  handleWhatsAppLinkClick(e, {
                    phone: helplineWaDigits,
                    message: supportMsg,
                    recipientName: 'School Support',
                  })
                }
                className="min-h-[44px] flex-1 sm:flex-initial px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs"
              >
                <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                WhatsApp Support
              </a>
            );
          })()}
        </div>
      </div>

      {/* Tap-to-Zoom Photo Lightbox Modal */}
      <AppModal
        isOpen={Boolean(lightboxImage)}
        onClose={() => setLightboxImage(null)}
        title="Attached Diary Photo"
        subtitle={student?.name ? `${student.name} • Class ${classLabel}` : undefined}
        maxWidth="xl"
      >
        {lightboxImage && (
          <div className="space-y-3">
            <img
              src={lightboxImage}
              alt="Diary attachment full view"
              className="w-full max-h-[70dvh] object-contain rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              <a
                href={lightboxImage}
                download={`diary-photo-${(student?.name || 'student').replace(/\s+/g, '-').toLowerCase()}.jpg`}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
              >
                <FileDown className="h-3.5 w-3.5" />
                Download / Open Image
              </a>
              <Button
                type="button"
                variant="outline"
                onClick={() => setLightboxImage(null)}
                className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
              >
                Close Preview
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      <FeeVoucherModal
        isOpen={isVoucherOpen}
        onClose={() => setIsVoucherOpen(false)}
        fee={activeVoucher}
        student={student}
      />
        </>
      )}
    </div>
  );
}
