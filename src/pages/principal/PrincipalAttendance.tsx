import React, { useEffect, useState, useCallback, useMemo } from 'react';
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
  getAllAttendance,
  getAllClasses,
  getAllUsers,
  getAllTeacherClasses,
  getAllParentNotifications,
  createParentNotification,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { cn } from '../../lib/utils';
import { toast } from 'sonner';
import {
  Calendar as CalendarIcon,
  Lock,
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
} from 'lucide-react';

const DEFAULT_ABSENTEE_TEMPLATE =
  'Assalam-o-Alaikum, [Student Name] (Reg: [RegNo], Class: [ClassName]) is absent today ([Date]). Please inform the school office of the reason. — Principal, Brainiacs Learning School';

function formatWhatsAppDigits(raw?: string): string {
  if (!raw) return '';
  let digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0092')) {
    digits = `92${digits.slice(4)}`;
  } else if (digits.startsWith('03') && digits.length === 11) {
    digits = `92${digits.slice(1)}`;
  } else if (digits.startsWith('3') && digits.length === 10) {
    digits = `92${digits}`;
  } else if (digits.startsWith('0') && digits.length >= 10) {
    digits = `92${digits.slice(1)}`;
  }
  return digits;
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
}

export function PrincipalAttendance() {
  const { user } = useAuth();

  const [attendanceList, setAttendanceList] = useState<AttendanceRecord[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [teacherClasses, setTeacherClasses] = useState<TeacherClass[]>([]);
  const [notifications, setNotifications] = useState<ParentNotification[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const [selectedDate, setSelectedDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(null);
  const [messageTemplate, setMessageTemplate] = useState(DEFAULT_ABSENTEE_TEMPLATE);
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [isBulkSending, setIsBulkSending] = useState(false);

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

  useEventListener(EVENTS.ATTENDANCE_CHANGE, loadData);
  useEventListener(EVENTS.CLASS_CHANGE, loadData);
  useEventListener(EVENTS.USER_CHANGE, loadData);
  useEventListener(EVENTS.PARENT_NOTIFICATION_CHANGE, loadData);

  const activeStudents = useMemo(
    () =>
      users.filter(
        (u) =>
          u.role === 'student' &&
          u.status !== 'inactive' &&
          (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
      ),
    [users]
  );

  const teachers = useMemo(() => users.filter((u) => u.role === 'teacher'), [users]);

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

  const resolveClassTeacherName = useCallback(
    (cls: Class, record?: AttendanceRecord): string => {
      if (record?.markedByName) return record.markedByName;
      if (record?.markedBy) {
        const marker = users.find((u) => u.id === record.markedBy);
        if (marker) return marker.name;
      }
      const tc = teacherClasses.find((t) => {
        const cid = typeof t.classId === 'object' ? (t.classId as { classId?: string })?.classId : t.classId;
        return cid === cls.id;
      });
      if (tc) {
        const tid = typeof tc.teacherId === 'object' ? (tc.teacherId as { teacherId?: string })?.teacherId : tc.teacherId;
        const found = teachers.find((t) => t.id === tid);
        if (found) return found.name;
      }
      const direct = teachers.find((t) => t.classId === cls.id);
      return direct ? direct.name : 'Unassigned';
    },
    [users, teacherClasses, teachers]
  );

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

    return {
      totalClasses: classes.length,
      submittedClasses,
      totalPresent,
      totalAbsent,
    };
  }, [classes, dateAttendanceByClass]);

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

  const absentStudents: EnrichedAbsentStudent[] = useMemo(() => {
    if (!selectedRecord) return [];
    return (selectedRecord.records || [])
      .filter((r) => r.status === 'absent')
      .map((r) => {
        const studentUser = users.find((u) => u.id === r.studentId);
        const parentUser = users.find(
          (u) => u.role === 'parent' && u.studentIds?.includes(r.studentId)
        );
        const callPhone = r.phone || studentUser?.phone || parentUser?.phone || '';
        const waPhone =
          r.whatsappPhone ||
          studentUser?.whatsappPhone ||
          parentUser?.whatsappPhone ||
          parentUser?.phone ||
          callPhone;
        const regDisplay = r.regNo || studentUser?.regNo || studentUser?.schoolId || 'N/A';
        return {
          ...r,
          regDisplay,
          callPhone,
          waPhone,
          fatherName: studentUser?.fatherName || parentUser?.name,
        };
      });
  }, [selectedRecord, users]);

  const getPrincipalSentLogsForStudent = useCallback(
    (studentId: string) =>
      notifications.filter(
        (n) =>
          n.studentId === studentId &&
          n.senderRole === 'principal' &&
          n.type === 'absent' &&
          n.createdAt?.startsWith(selectedDate)
      ),
    [notifications, selectedDate]
  );

  const buildStudentNoticeText = useCallback(
    (student: EnrichedAbsentStudent) =>
      formatMessageTemplate(messageTemplate, {
        studentName: student.studentName,
        regNo: student.regDisplay,
        className: selectedClassLabel,
        date: selectedDate,
      }),
    [messageTemplate, selectedClassLabel, selectedDate]
  );

  const handleSendWhatsAppNotice = async (student: EnrichedAbsentStudent) => {
    if (!selectedClass) return;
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
        classId: selectedClass.id,
        className: selectedClassLabel,
        title: 'Principal Absentee Notice (WhatsApp)',
        message: msg,
        type: 'absent',
        senderName: user?.name || 'Principal',
        senderRole: 'principal',
        channel: 'whatsapp',
        isRead: false,
        createdAt: new Date().toISOString(),
      });
      toast.success(`WhatsApp notice opened & logged for ${student.studentName}.`);
    } catch {
      toast.error('WhatsApp opened, but failed to log notice history.');
    } finally {
      setSendingKey(null);
    }
  };

  const handleSendPushNotice = async (student: EnrichedAbsentStudent) => {
    if (!selectedClass) return;
    const msg = buildStudentNoticeText(student);
    try {
      setSendingKey(`push-${student.studentId}`);
      await createParentNotification({
        studentId: student.studentId,
        studentName: student.studentName,
        studentRegNo: student.regDisplay,
        classId: selectedClass.id,
        className: selectedClassLabel,
        title: 'Principal Absentee Notice',
        message: msg,
        type: 'absent',
        senderName: user?.name || 'Principal',
        senderRole: 'principal',
        channel: 'push',
        isRead: false,
        createdAt: new Date().toISOString(),
      });
      toast.success(`Push notice sent to ${student.studentName}'s Parent App.`);
    } catch {
      toast.error(`Failed to send push notice for ${student.studentName}.`);
    } finally {
      setSendingKey(null);
    }
  };

  const handleBulkPushAbsentParents = async () => {
    if (!selectedClass || absentStudents.length === 0) return;
    try {
      setIsBulkSending(true);
      const nowIso = new Date().toISOString();
      await Promise.all(
        absentStudents.map((student) =>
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
            isRead: false,
            createdAt: nowIso,
          })
        )
      );
      toast.success(
        `Sent Principal App Push notices to ${absentStudents.length} absent parent(s) in ${selectedClassLabel}.`
      );
    } catch {
      toast.error('Failed to dispatch bulk absentee notifications.');
    } finally {
      setIsBulkSending(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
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
    <div className="space-y-6 pb-16">
      {/* Header + Date Picker */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 mb-2">
            Live Principal Oversight
          </span>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            School Attendance &amp; Absentee Control
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Real-time classroom registers, absentee parent contacts, WhatsApp alerts, and App Push notifications.
          </p>
        </div>

        <div className="w-full md:w-64">
          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 mb-1.5">
            <CalendarIcon className="h-3.5 w-3.5 text-emerald-600" /> Attendance Date
          </label>
          <input
            type="date"
            value={selectedDate}
            max={new Date().toISOString().split('T')[0]}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
          />
        </div>
      </div>

      {/* School-Wide Totals Banner */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Classes</p>
            <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">
              {schoolTotals.totalClasses}
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">Active sections</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 flex items-center justify-center">
            <BookOpen className="h-5 w-5" />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider">
              Submitted
            </p>
            <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
              {schoolTotals.submittedClasses} / {schoolTotals.totalClasses}
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">Locked registers</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
            <Lock className="h-5 w-5" />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">
              Total Present
            </p>
            <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
              {schoolTotals.totalPresent}
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">Marked present today</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <UserCheck className="h-5 w-5" />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-wider">
              Total Absent
            </p>
            <h3 className="text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1">
              {schoolTotals.totalAbsent}
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">Requires follow-up</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 flex items-center justify-center">
            <AlertTriangle className="h-5 w-5" />
          </div>
        </div>
      </div>

      {/* All Classes Clickable Cards */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
            Classrooms ({classes.length}) — Click a class for details
          </h2>
          {selectedClassId && (
            <button
              type="button"
              onClick={() => setSelectedClassId(null)}
              className="text-xs font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white inline-flex items-center gap-1"
            >
              <X className="h-3.5 w-3.5" /> Collapse Detail Panel
            </button>
          )}
        </div>

        {classes.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center text-xs text-slate-400">
            No classes configured yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {classes.map((cls) => {
              const rec = dateAttendanceByClass.get(cls.id);
              const isSubmitted = Boolean(rec);
              const presentCount = rec ? (rec.records || []).filter((r) => r.status === 'present').length : 0;
              const absentCount = rec ? (rec.records || []).filter((r) => r.status === 'absent').length : 0;
              const enrolledCount = activeStudents.filter((s) => s.classId === cls.id).length;
              const teacherName = resolveClassTeacherName(cls, rec);
              const isSelected = selectedClassId === cls.id;

              return (
                <button
                  key={cls.id}
                  type="button"
                  onClick={() => setSelectedClassId(isSelected ? null : cls.id)}
                  className={cn(
                    'text-left bg-white dark:bg-slate-900 rounded-2xl p-5 border transition-all flex flex-col justify-between gap-4 shadow-sm hover:shadow-md',
                    isSelected
                      ? 'border-emerald-500 ring-2 ring-emerald-500/20'
                      : 'border-slate-200 dark:border-slate-800 hover:border-emerald-400/60'
                  )}
                >
                  <div className="flex items-start justify-between gap-2 w-full">
                    <div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-white">
                        Grade {cls.name} {cls.section ? `(${cls.section})` : ''}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1">
                        <Users className="h-3.5 w-3.5" /> Teacher: {teacherName}
                      </p>
                    </div>

                    {isSubmitted ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                        <Lock className="h-3 w-3" /> Submitted
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800 shrink-0">
                        <Clock className="h-3 w-3" /> Pending
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800 w-full text-center">
                    <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                      <p className="text-[10px] text-slate-400 uppercase font-semibold">Enrolled</p>
                      <p className="text-sm font-bold text-slate-900 dark:text-white">{enrolledCount}</p>
                    </div>
                    <div className="p-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30">
                      <p className="text-[10px] text-emerald-600 dark:text-emerald-400 uppercase font-semibold">
                        Present
                      </p>
                      <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
                        {isSubmitted ? presentCount : '—'}
                      </p>
                    </div>
                    <div className="p-2 rounded-xl bg-rose-50/70 dark:bg-rose-950/30">
                      <p className="text-[10px] text-rose-600 dark:text-rose-400 uppercase font-semibold">
                        Absent
                      </p>
                      <p className="text-sm font-bold text-rose-700 dark:text-rose-300">
                        {isSubmitted ? absentCount : '—'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-xs w-full text-emerald-600 dark:text-emerald-400 font-semibold">
                    <span>{isSelected ? 'Viewing Details' : 'Inspect Students & Notify Parents'}</span>
                    <ChevronRight className={cn('h-4 w-4 transition-transform', isSelected && 'rotate-90')} />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Expanded Class Detailed Panel */}
      {selectedClass && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-md space-y-6">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">
                  {selectedClassLabel} — Detailed Register
                </h2>
                {selectedRecord ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                    <Lock className="h-3 w-3" /> Locked &amp; Submitted
                  </span>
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

            <div className="flex items-center gap-3">
              <div className="px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                Present: {selectedRecord ? presentStudents.length : 0}
              </div>
              <div className="px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300">
                Absent: {selectedRecord ? absentStudents.length : 0}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelectedClassId(null)}
                className="rounded-xl text-xs"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {!selectedRecord ? (
            <div className="p-8 rounded-2xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 text-center space-y-2">
              <Clock className="h-8 w-8 text-amber-500 mx-auto" />
              <p className="text-sm font-bold text-amber-900 dark:text-amber-200">
                Attendance not yet submitted for {selectedClassLabel} on {selectedDate}
              </p>
              <p className="text-xs text-amber-700 dark:text-amber-300">
                Once the class teacher submits the register, Present &amp; Absent lists and parent contact tools will appear here automatically.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Principal Built-In Absentee Message Template */}
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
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
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setMessageTemplate(DEFAULT_ABSENTEE_TEMPLATE)}
                      className="h-8 px-3 rounded-xl text-xs font-semibold"
                    >
                      <RotateCcw className="h-3.5 w-3.5 mr-1" /> Reset Default
                    </Button>
                    {absentStudents.length > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={isBulkSending}
                        onClick={handleBulkPushAbsentParents}
                        className="h-8 px-3.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-sm"
                      >
                        <BellRing className="h-3.5 w-3.5 mr-1.5" />
                        {isBulkSending
                          ? 'Notifying...'
                          : `Notify All Absent Parents (App Push) (${absentStudents.length})`}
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
              </div>

              {/* Absent Students (A) & Present Students (P) */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Absent Students Column (2/3 width on desktop) */}
                <div className="lg:col-span-2 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-rose-700 dark:text-rose-400 flex items-center gap-1.5">
                      <XCircle className="h-4 w-4" /> Absent Students (A) — {absentStudents.length}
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

                        return (
                          <div
                            key={student.studentId}
                            className="p-4 rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/30 dark:bg-rose-950/10 space-y-3"
                          >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-bold text-slate-900 dark:text-white">
                                    {student.studentName}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                                    {student.regDisplay}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                                    ABSENT (A)
                                  </span>
                                  {sentLogs.length > 0 && (
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 text-[10px] font-semibold">
                                      Principal Notified ({sentLogs.length})
                                    </span>
                                  )}
                                </div>
                                {student.fatherName && (
                                  <p className="text-[11px] text-slate-500 mt-0.5">
                                    Father / Guardian: {student.fatherName}
                                  </p>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-3 text-xs">
                                <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 font-medium">
                                  <Phone className="h-3.5 w-3.5 text-slate-400" />
                                  Call: <strong className="font-mono">{student.callPhone || 'N/A'}</strong>
                                </span>
                                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                                  <MessageCircle className="h-3.5 w-3.5" />
                                  WhatsApp:{' '}
                                  <strong className="font-mono">{student.waPhone || 'N/A'}</strong>
                                </span>
                              </div>
                            </div>

                            {/* Action Controls */}
                            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-rose-200/60 dark:border-rose-900/40">
                              <Button
                                type="button"
                                size="sm"
                                disabled={!waDigits || sendingKey === `wa-${student.studentId}`}
                                onClick={() => handleSendWhatsAppNotice(student)}
                                className="h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                              >
                                <MessageCircle className="h-3.5 w-3.5 mr-1.5" />
                                {sendingKey === `wa-${student.studentId}`
                                  ? 'Opening...'
                                  : 'Send WhatsApp Notice'}
                              </Button>

                              {student.callPhone ? (
                                <Button
                                  asChild
                                  variant="outline"
                                  size="sm"
                                  className="h-8 px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
                                >
                                  <a href={`tel:${student.callPhone}`}>
                                    <Phone className="h-3.5 w-3.5 mr-1.5 text-blue-600" /> Call Parent
                                  </a>
                                </Button>
                              ) : (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled
                                  className="h-8 px-3 rounded-xl text-xs font-semibold"
                                >
                                  <Phone className="h-3.5 w-3.5 mr-1.5" /> No Phone
                                </Button>
                              )}

                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={sendingKey === `push-${student.studentId}`}
                                onClick={() => handleSendPushNotice(student)}
                                className="h-8 px-3 rounded-xl text-xs font-semibold border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                              >
                                <Send className="h-3.5 w-3.5 mr-1.5" />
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
                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4" /> Present Students (P) — {presentStudents.length}
                  </h3>

                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 divide-y divide-slate-100 dark:divide-slate-800 max-h-[480px] overflow-y-auto custom-scrollbar">
                    {presentStudents.length === 0 ? (
                      <p className="p-6 text-center text-xs text-slate-400">
                        No students marked present.
                      </p>
                    ) : (
                      presentStudents.map((student, idx) => {
                        const u = users.find((usr) => usr.id === student.studentId);
                        const reg = student.regNo || u?.regNo || u?.schoolId || 'STU-ID';
                        return (
                          <div
                            key={student.studentId}
                            className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 dark:text-white truncate">
                                {idx + 1}. {student.studentName}
                              </p>
                              <p className="text-[11px] text-slate-400 font-mono">{reg}</p>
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
    </div>
  );
}
