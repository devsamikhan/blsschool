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
  fetchAPI,
  getAllAttendance,
  getAllClasses,
  getAllUsers,
  getAllTeacherClasses,
  getAllParentNotifications,
  createParentNotification,
  recordActivityLog,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { EmptyState } from '../../components/ui/EmptyState';
import { AppModal } from '../../components/common/AppModal';
import { QrAttendanceScannerModal } from '../../components/attendance/QrAttendanceScannerModal';
import { cn } from '../../lib/utils';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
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
  BellRing,
  Send,
  RotateCcw,
  BookOpen,
  X,
  ChevronRight,
  UserCheck,
  AlertTriangle,
  Search,
  QrCode,
} from 'lucide-react';

const DEFAULT_ABSENTEE_TEMPLATE =
  'Assalam-o-Alaikum, [Student Name] (Reg: [RegNo], Class: [ClassName]) is absent today ([Date]). Please inform the school office of the reason. — Principal, Brainiacs Learning School';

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

const getLocalTodayDate = () => new Date().toLocaleDateString('en-CA');

export function PrincipalAttendance() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const classIdParam = searchParams.get('classId');
  const filterParam = searchParams.get('filter');
  const tabParam = searchParams.get('tab');
  const detailPanelRef = useRef<HTMLDivElement | null>(null);
  const autoScrolledClassIdRef = useRef<string | null>(null);

  const [attendanceList, setAttendanceList] = useState<AttendanceRecord[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [teacherClasses, setTeacherClasses] = useState<TeacherClass[]>([]);
  const [notifications, setNotifications] = useState<ParentNotification[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [selectedDate, setSelectedDate] = useState(() => getLocalTodayDate());
  const [selectedClassId, setSelectedClassId] = useState<string | null>(classIdParam);
  const [activeTab, setActiveTab] = useState<'classes' | 'all_absent'>(
    tabParam === 'all_absent' ? 'all_absent' : 'classes'
  );
  const [classStatusFilter, setClassStatusFilter] = useState<'all' | 'unsubmitted' | 'submitted'>(
    filterParam === 'unsubmitted' ? 'unsubmitted' : 'all'
  );
  const [absentSearch, setAbsentSearch] = useState('');
  const [messageTemplate, setMessageTemplate] = useState(DEFAULT_ABSENTEE_TEMPLATE);
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [isBulkSending, setIsBulkSending] = useState(false);
  const [isAllAbsentBulkSending, setIsAllAbsentBulkSending] = useState(false);
  const [skipAlreadyNotified, setSkipAlreadyNotified] = useState(true);
  const [isBulkConfirmOpen, setIsBulkConfirmOpen] = useState(false);
  const [isUnlockConfirmOpen, setIsUnlockConfirmOpen] = useState(false);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const [att, cls, usrs, tcs, notifs] = await Promise.all([
        getAllAttendance(),
        getAllClasses(),
        getAllUsers(),
        getAllTeacherClasses(),
        getAllParentNotifications(),
      ]);
      setAttendanceList(att);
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

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Sync ?tab= and ?filter= query params when navigating from Dashboard
  useEffect(() => {
    if (tabParam === 'all_absent') {
      setActiveTab('all_absent');
    }
    if (filterParam === 'unsubmitted') {
      setClassStatusFilter('unsubmitted');
      setActiveTab('classes');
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
      const next = new URLSearchParams(searchParams);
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

  useEventListener(EVENTS.ATTENDANCE_CHANGE, loadData);
  useEventListener(EVENTS.CLASS_CHANGE, loadData);
  useEventListener(EVENTS.USER_CHANGE, loadData);
  useEventListener(EVENTS.PARENT_NOTIFICATION_CHANGE, loadData);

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

      const phoneTeacher = matchedTeachers.find((t) =>
        Boolean(formatWhatsAppDigits(formatPkPhone(t.whatsappPhone || t.phone || '')))
      );
      const waDigits = phoneTeacher
        ? formatWhatsAppDigits(formatPkPhone(phoneTeacher.whatsappPhone || phoneTeacher.phone || ''))
        : '';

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
          return {
            names: marker.name,
            primaryName: marker.name,
            waDigits: waDigits || formatWhatsAppDigits(formatPkPhone(marker.whatsappPhone || marker.phone || '')),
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

  const handleNudgeTeacherWhatsApp = (cls: Class, teacherInfo: { names: string; primaryName: string; waDigits: string }) => {
    if (!teacherInfo.waDigits) {
      toast.error(`No valid phone/WhatsApp number found for ${teacherInfo.names}.`);
      return;
    }
    const classLabel = `Grade ${cls.name}${cls.section ? ` (${cls.section})` : ''}`;
    const reminderText = `Assalam-o-Alaikum ${teacherInfo.primaryName}, reminder from Principal Office: please submit the attendance register for ${classLabel} (${selectedDate}) at your earliest.`;
    window.open(
      `https://wa.me/${teacherInfo.waDigits}?text=${encodeURIComponent(reminderText)}`,
      '_blank',
      'noopener,noreferrer'
    );
    toast.success(`WhatsApp reminder opened for ${teacherInfo.primaryName}.`);
  };

  // School-wide totals for selectedDate
  const schoolTotals = useMemo(() => {
    let submittedClasses = 0;
    let totalPresent = 0;
    let totalAbsent = 0;

    classes.forEach((cls) => {
      const rec = dateAttendanceByClass.get(cls.id);
      if (rec) {
        submittedClasses += 1;
        totalPresent += (rec.records || []).filter((r) => r.status === 'present').length;
        totalAbsent += (rec.records || []).filter((r) => r.status === 'absent').length;
      }
    });

    const totalMarked = totalPresent + totalAbsent;
    const rate = totalMarked > 0 ? Math.round((totalPresent / totalMarked) * 100) : 0;

    return {
      totalClasses: classes.length,
      submittedClasses,
      totalPresent,
      totalAbsent,
      rate,
    };
  }, [classes, dateAttendanceByClass]);

  // Repeated absence frequency across all loaded registers
  const repeatAbsenceCountByStudent = useMemo(() => {
    const counts = new Map<string, number>();
    attendanceList.forEach((rec) => {
      (rec.records || []).forEach((st) => {
        if (st.status === 'absent') {
          counts.set(st.studentId, (counts.get(st.studentId) || 0) + 1);
        }
      });
    });
    return counts;
  }, [attendanceList]);

  const selectedClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) || null,
    [classes, selectedClassId]
  );

  const selectedRecord = useMemo(
    () => (selectedClassId ? dateAttendanceByClass.get(selectedClassId) || null : null),
    [selectedClassId, dateAttendanceByClass]
  );

  const selectedClassLabel = useMemo(() => {
    if (!selectedClass) return '';
    return `Grade ${selectedClass.name}${selectedClass.section ? ` (${selectedClass.section})` : ''}`;
  }, [selectedClass]);

  const presentStudents = useMemo(() => {
    if (!selectedRecord) return [];
    return (selectedRecord.records || []).filter((r) => r.status === 'present');
  }, [selectedRecord]);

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
    if (!selectedRecord || !selectedClass) return [];
    return (selectedRecord.records || [])
      .filter((r) => r.status === 'absent')
      .map((r) => enrichAbsentStudent(r, selectedClass));
  }, [selectedRecord, selectedClass, enrichAbsentStudent]);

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
    const q = absentSearch.trim().toLowerCase();
    if (!q) return allAbsentForDate;
    return allAbsentForDate.filter(
      (s) =>
        s.studentName.toLowerCase().includes(q) ||
        s.regDisplay.toLowerCase().includes(q) ||
        s.classLabel.toLowerCase().includes(q) ||
        (s.fatherName || '').toLowerCase().includes(q)
    );
  }, [allAbsentForDate, absentSearch]);

  const getPrincipalSentLogsForStudent = useCallback(
    (studentId: string) =>
      (notifications as ParentNotificationWithTargetDate[]).filter(
        (n) =>
          n.studentId === studentId &&
          n.senderRole === 'principal' &&
          n.type === 'absent' &&
          (n.targetDate || n.createdAt)?.startsWith(selectedDate)
      ),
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

  const handleSendWhatsAppNotice = async (student: EnrichedAbsentStudent) => {
    const digits = formatWhatsAppDigits(student.waPhone || student.callPhone);
    if (!digits) {
      toast.error(`No valid phone/WhatsApp number found for ${student.studentName}.`);
      return;
    }

    const msg = buildStudentNoticeText(student);
    const url = `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank', 'noopener,noreferrer');

    try {
      setSendingKey(`wa-${student.studentId}`);
      await createParentNotification({
        studentId: student.studentId,
        studentName: student.studentName,
        studentRegNo: student.regDisplay,
        classId: student.classId,
        className: student.classLabel,
        title: 'Principal Absentee Notice (WhatsApp)',
        message: msg,
        type: 'absent',
        senderName: user?.name || 'Principal',
        senderRole: 'principal',
        channel: 'whatsapp',
        targetDate: selectedDate,
        isRead: false,
        createdAt: new Date().toISOString(),
      } as Omit<ParentNotificationWithTargetDate, 'id'> as Omit<ParentNotification, 'id'>);
      toast.success(`WhatsApp notice opened & logged for ${student.studentName}.`);
    } catch {
      toast.error('WhatsApp opened, but failed to log notice history.');
    } finally {
      setSendingKey(null);
    }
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
        title: 'Principal Absentee Notice',
        message: msg,
        type: 'absent',
        senderName: user?.name || 'Principal',
        senderRole: 'principal',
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
      (s) => getPrincipalSentLogsForStudent(s.studentId).length === 0
    );
  }, [absentStudents, skipAlreadyNotified, getPrincipalSentLogsForStudent]);

  const unnotifiedAllAbsent = useMemo(
    () => allAbsentForDate.filter((s) => getPrincipalSentLogsForStudent(s.studentId).length === 0),
    [allAbsentForDate, getPrincipalSentLogsForStudent]
  );

  const allAbsentNotifiedCount = allAbsentForDate.length - unnotifiedAllAbsent.length;

  const filteredClassesList = useMemo(() => {
    if (classStatusFilter === 'unsubmitted') {
      return classes.filter((cls) => !dateAttendanceByClass.has(cls.id));
    }
    if (classStatusFilter === 'submitted') {
      return classes.filter((cls) => dateAttendanceByClass.has(cls.id));
    }
    return classes;
  }, [classes, classStatusFilter, dateAttendanceByClass]);

  const unsubmittedClassesCount = Math.max(0, classes.length - schoolTotals.submittedClasses);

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
            title: 'Principal Absentee Notice',
            message: buildStudentNoticeText(student),
            type: 'absent',
            senderName: user?.name || 'Principal',
            senderRole: 'principal',
            channel: 'push',
            targetDate: selectedDate,
            isRead: false,
            createdAt: nowIso,
          } as Omit<ParentNotificationWithTargetDate, 'id'> as Omit<ParentNotification, 'id'>)
        )
      );
      toast.success(
        `Sent Principal App Push notices to ${unnotifiedAllAbsent.length} unnotified absent parent(s) across all classes.`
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
            title: 'Principal Absentee Notice',
            message: buildStudentNoticeText(student),
            type: 'absent',
            senderName: user?.name || 'Principal',
            senderRole: 'principal',
            channel: 'push',
            targetDate: selectedDate,
            isRead: false,
            createdAt: nowIso,
          } as Omit<ParentNotificationWithTargetDate, 'id'> as Omit<ParentNotification, 'id'>)
        )
      );
      toast.success(
        `Sent Principal App Push notices to ${bulkTargetStudents.length} absent parent(s) in ${selectedClassLabel}.`
      );
      setIsBulkConfirmOpen(false);
    } catch {
      toast.error('Failed to dispatch bulk absentee notifications.');
    } finally {
      setIsBulkSending(false);
    }
  };

  const handleUnlockRegister = async () => {
    if (!selectedRecord || !selectedClass) return;
    setIsUnlocking(true);
    try {
      await fetchAPI<AttendanceRecord>(`/attendance/${selectedRecord.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isLocked: false }),
      });
      await recordActivityLog({
        action: `Unlocked attendance register for ${selectedClassLabel} (${selectedDate}) for teacher re-marking`,
        user: user?.name || 'Principal',
        role: 'principal',
        type: 'system',
        metadata: {
          attendanceId: selectedRecord.id,
          classId: selectedClass.id,
          date: selectedDate,
        },
      }).catch(() => {});
      toast.success(`Register unlocked for ${selectedClassLabel}. Teacher can now re-mark attendance.`);
      setIsUnlockConfirmOpen(false);
      await loadData();
    } catch {
      toast.error('Failed to unlock attendance register.');
    } finally {
      setIsUnlocking(false);
    }
  };

  const handleRelockRegister = async () => {
    if (!selectedRecord || !selectedClass) return;
    setIsUnlocking(true);
    try {
      await fetchAPI<AttendanceRecord>(`/attendance/${selectedRecord.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isLocked: true }),
      });
      await recordActivityLog({
        action: `Re-locked attendance register for ${selectedClassLabel} (${selectedDate})`,
        user: user?.name || 'Principal',
        role: 'principal',
        type: 'system',
        metadata: {
          attendanceId: selectedRecord.id,
          classId: selectedClass.id,
          date: selectedDate,
        },
      }).catch(() => {});
      toast.success(`Register re-locked for ${selectedClassLabel}.`);
      await loadData();
    } catch {
      toast.error('Failed to re-lock attendance register.');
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
            Live Principal Oversight
          </span>
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            School Attendance &amp; Absentee Control
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Real-time classroom registers, absentee parent contacts, WhatsApp alerts, and App Push notifications.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5 w-full md:w-auto shrink-0">
          <div className="w-full sm:w-52">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 mb-1.5">
              <CalendarIcon className="h-3.5 w-3.5 text-emerald-600" /> Attendance Date
            </label>
            <input
              type="date"
              value={selectedDate}
              max={getLocalTodayDate()}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <Button
            type="button"
            disabled={classes.length === 0}
            onClick={() => {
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
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Registers filed</p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
            <Lock className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <div className="p-3.5 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <p className="text-[10px] sm:text-xs font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-normal sm:tracking-wider">
              Attendance Rate
            </p>
            <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
              {schoolTotals.submittedClasses > 0 ? `${schoolTotals.rate}%` : '—'}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums truncate">
              {schoolTotals.totalPresent} present today
            </p>
          </div>
          <div className="h-9 w-9 sm:h-11 sm:w-11 shrink-0 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <UserCheck className="h-4 w-4 sm:h-5 sm:w-5" />
          </div>
        </div>

        <button
          type="button"
          onClick={() => setActiveTab('all_absent')}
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
            onClick={() => setActiveTab('classes')}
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
            onClick={() => setActiveTab('all_absent')}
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

            <div className="relative w-full sm:w-72 shrink-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder="Search student, reg no, or class..."
                value={absentSearch}
                onChange={(e) => setAbsentSearch(e.target.value)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 pl-9 pr-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          {allAbsentForDate.length > 0 && (
            <div className="sticky top-2 z-10 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm p-3 sm:p-3.5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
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
                          <span className="text-sm font-bold text-slate-900 dark:text-white break-words">
                            {student.studentName}
                          </span>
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
                            setActiveTab('classes');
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
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
            Classrooms ({filteredClassesList.length} of {classes.length}) — Click a class for details
          </h2>

          <div className="flex items-center gap-1.5 overflow-x-auto scroll-touch pb-1 sm:pb-0">
            {[
              { id: 'all' as const, label: `All (${classes.length})` },
              { id: 'unsubmitted' as const, label: `Unsubmitted Classes (${unsubmittedClassesCount})` },
              { id: 'submitted' as const, label: `Submitted (${schoolTotals.submittedClasses})` },
            ].map((chip) => (
              <button
                key={chip.id}
                type="button"
                aria-pressed={classStatusFilter === chip.id}
                onClick={() => setClassStatusFilter(chip.id)}
                className={cn(
                  'shrink-0 px-3 min-h-[44px] sm:min-h-[38px] h-auto py-1.5 rounded-full text-xs font-semibold border transition-all whitespace-nowrap',
                  classStatusFilter === chip.id
                    ? chip.id === 'unsubmitted'
                      ? 'bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-700 shadow-xs'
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
                  onClick={() => setClassStatusFilter('all')}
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
              const isSubmitted = Boolean(rec);
              const presentCount = rec ? (rec.records || []).filter((r) => r.status === 'present').length : 0;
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
                          <span className="truncate">Teacher: {teacherInfo.names}</span>
                        </p>
                      </div>

                      {isSubmitted ? (
                        rec?.isLocked === false ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 shrink-0">
                            <Unlock className="h-3 w-3" /> Unlocked
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                            <Lock className="h-3 w-3" /> Submitted
                          </span>
                        )
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800 shrink-0">
                          <Clock className="h-3 w-3" /> Pending
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 w-full text-center">
                      <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Enrolled</p>
                        <p className="text-sm font-bold tabular-nums text-slate-900 dark:text-white">{enrolledCount}</p>
                      </div>
                      <div className="p-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30">
                        <p className="text-[10px] text-emerald-600 dark:text-emerald-400 uppercase font-semibold">
                          Present
                        </p>
                        <p className="text-sm font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                          {isSubmitted ? presentCount : '—'}
                        </p>
                      </div>
                      <div className="p-2 rounded-xl bg-rose-50/70 dark:bg-rose-950/30">
                        <p className="text-[10px] text-rose-600 dark:text-rose-400 uppercase font-semibold">
                          Absent
                        </p>
                        <p className="text-sm font-bold tabular-nums text-rose-700 dark:text-rose-300">
                          {isSubmitted ? absentCount : '—'}
                        </p>
                      </div>
                    </div>
                  </button>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    {!isSubmitted && (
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
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white">
                  {selectedClassLabel} — Detailed Register
                </h2>
                {selectedRecord ? (
                  selectedRecord.isLocked === false ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                      <Unlock className="h-3 w-3" /> Unlocked (Teacher Can Re-mark)
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      <Lock className="h-3 w-3" /> Locked &amp; Submitted
                    </span>
                  )
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                    <Clock className="h-3 w-3" /> Pending Teacher Submission
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-1">
                Date: <span className="font-semibold">{selectedDate}</span> &bull; Teacher:{' '}
                <span className="font-semibold">
                  {resolveClassTeacherName(selectedClass, selectedRecord || undefined)}
                </span>
                {selectedRecord?.submittedAt && (
                  <> &bull; Submitted at {new Date(selectedRecord.submittedAt).toLocaleTimeString()}</>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:gap-3 w-full sm:w-auto justify-between sm:justify-end">
              <div className="flex flex-wrap items-center gap-2">
                <div className="px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                  Present: {selectedRecord ? presentStudents.length : 0}
                </div>
                <div className="px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300">
                  Absent: {selectedRecord ? absentStudents.length : 0}
                </div>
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
                      onClick={handleRelockRegister}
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
                className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-xs"
                title="Close Detailed Register"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {!selectedRecord ? (
            <div className="p-6 sm:p-8 rounded-2xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 text-center space-y-3">
              <Clock className="h-8 w-8 text-amber-500 mx-auto" />
              <p className="text-sm font-bold text-amber-900 dark:text-amber-200">
                Attendance not yet submitted for {selectedClassLabel} on {selectedDate}
              </p>
              <p className="text-xs text-amber-700 dark:text-amber-300">
                Once the class teacher submits the register, Present &amp; Absent lists and parent contact tools will appear here automatically.
              </p>
              {(() => {
                const tInfo = resolveClassTeachersInfo(selectedClass);
                return tInfo.waDigits ? (
                  <div className="pt-1 flex justify-center">
                    <Button
                      type="button"
                      onClick={() => handleNudgeTeacherWhatsApp(selectedClass, tInfo)}
                      className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <MessageCircle className="h-4 w-4 shrink-0" />
                      Send WhatsApp Reminder to {tInfo.primaryName}
                    </Button>
                  </div>
                ) : null;
              })()}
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
                      onClick={() => setMessageTemplate(DEFAULT_ABSENTEE_TEMPLATE)}
                      className="min-h-[44px] h-auto py-2 px-3.5 rounded-xl text-xs font-semibold w-full sm:w-auto justify-center"
                    >
                      <RotateCcw className="h-3.5 w-3.5 mr-1.5 shrink-0" /> Reset Default
                    </Button>
                    {absentStudents.length > 0 && (
                      <Button
                        type="button"
                        disabled={isBulkSending}
                        onClick={() => setIsBulkConfirmOpen(true)}
                        className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-sm w-full sm:w-auto justify-center text-center whitespace-normal"
                      >
                        <BellRing className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                        <span>Notify Absent Parents (App Push) ({absentStudents.length})</span>
                      </Button>
                    )}
                  </div>
                </div>

                <textarea
                  rows={2}
                  value={messageTemplate}
                  onChange={(e) => setMessageTemplate(e.target.value)}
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
                      Skip already notified parents today ({absentStudents.length - bulkTargetStudents.length} already notified)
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
                                  <span className="text-sm font-bold text-slate-900 dark:text-white break-words">
                                    {student.studentName}
                                  </span>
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

                {/* Present Students Column */}
                <div className="space-y-3 min-w-0">
                  <h3 className="text-sm font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0" /> Present Students (P) — {presentStudents.length}
                  </h3>

                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 divide-y divide-slate-100 dark:divide-slate-800 max-h-[480px] overflow-y-auto custom-scrollbar">
                    {presentStudents.length === 0 ? (
                      <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        No students marked present.
                      </p>
                    ) : (
                      presentStudents.map((student, idx) => {
                        const u = users.find((usr) => usr.id === student.studentId);
                        const reg = student.regNo || u?.regNo || u?.schoolId || 'STU-ID';
                        return (
                          <div
                            key={student.studentId}
                            className="px-4 py-2.5 min-h-[44px] flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 dark:text-white truncate">
                                {idx + 1}. {student.studentName}
                              </p>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">{reg}</p>
                                {student.checkInTime && (
                                  <span className="px-1.5 py-0.2 rounded bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold">
                                    {student.scanMethod === 'usb' ? 'USB' : 'QR'} {student.checkInTime}
                                  </span>
                                )}
                              </div>
                            </div>
                            <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold text-[10px] shrink-0">
                              P
                            </span>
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
                Skipping {absentStudents.length - bulkTargetStudents.length} parent(s) already notified today.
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
            <span>Skip already notified parents today</span>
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

      {/* Principal All-Campus Gate / Live QR Attendance Scanner */}
      {user && (
        <QrAttendanceScannerModal
          isOpen={isQrScannerOpen}
          onClose={() => setIsQrScannerOpen(false)}
          classes={classes}
          students={activeStudents}
          attendanceRecords={attendanceList}
          actor={{ id: user.id, name: user.name, role: user.role }}
          date={getLocalTodayDate()}
          onAttendanceUpdated={loadData}
          title="Principal Gate & Live QR Scanner"
          subtitle={`Scanning across all ${classes.length} campus classrooms for ${getLocalTodayDate()}`}
        />
      )}
    </div>
  );
}
