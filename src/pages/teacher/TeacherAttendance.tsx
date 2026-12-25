import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Class, User, AttendanceRecord, StudentAttendance } from '../../types';
import {
  getTeacherClasses,
  getAllClasses,
  getAllUsers,
  getAttendanceByDate,
  createAttendance,
  updateAttendance,
} from '../../lib/api';
import {
  resolveTeacherClassesAndActiveStudents,
  todayLocalYmd,
} from '../../lib/teacher/teacherScope';
import {
  ATTENDANCE_WINDOW_END_LABEL,
  ATTENDANCE_WINDOW_START_LABEL,
  getAttendanceWindowState,
} from '../../lib/attendance/qrAttendanceEngine';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import {
  Calendar as CalendarIcon,
  Lock,
  CheckCircle2,
  XCircle,
  Search,
  Printer,
  Users,
  BookOpen,
  ArrowLeft,
  ShieldAlert,
  Send,
  ChevronRight,
  Clock,
  BellRing,
  X,
  QrCode,
} from 'lucide-react';
import { toast } from 'sonner';
import { ReportTemplate } from '../../components/reports/ReportTemplate';
import { QrAttendanceScannerModal } from '../../components/attendance/QrAttendanceScannerModal';
import { AttendanceClosedDialog } from '../../components/attendance/AttendanceClosedDialog';
import { cn } from '../../lib/utils';
import { SearchBar } from '@/components/common/SearchBar';
import { matchesSmartSearch } from '@/lib/search/smartSearch';
import { Skeleton } from '../../components/ui/SkeletonLoader';

const getLocalDateString = () => todayLocalYmd();

const VALID_ATTENDANCE_STATUSES = new Set<StudentAttendance['status']>([
  'present',
  'absent',
  'late',
  'leave',
]);

function stripCheckInMetadata(entry: StudentAttendance): StudentAttendance {
  const { checkInTime: _checkInTime, scanMethod: _scanMethod, ...rest } = entry;
  return rest;
}

function getScanMethodLabel(scanMethod?: StudentAttendance['scanMethod']): string {
  if (scanMethod === 'usb') return 'USB';
  if (scanMethod === 'qr') return 'QR';
  return 'Manual';
}

export function TeacherAttendance() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const [classes, setClasses] = useState<Class[]>([]);
  const [allCampusClasses, setAllCampusClasses] = useState<Class[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [allCampusUsers, setAllCampusUsers] = useState<User[]>([]);
  const [dateRecords, setDateRecords] = useState<AttendanceRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);

  // Two-step workflow state: '' = Class Selection View, non-empty = Class Register View
  const [selectedClassId, setSelectedClassId] = useState(() => searchParams.get('classId') || '');
  const [date, setDate] = useState(getLocalDateString);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'absent' | 'late' | 'leave'>('all');
  const [isLockTipDismissed, setIsLockTipDismissed] = useState(false);
  const [viewMode, setViewMode] = useState<'interactive' | 'report'>('interactive');

  // Register state
  const [existingRecord, setExistingRecord] = useState<AttendanceRecord | null>(null);
  const [attendanceState, setAttendanceState] = useState<Record<string, StudentAttendance>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);
  const [isLeaveConfirmOpen, setIsLeaveConfirmOpen] = useState(false);
  const [isQrScannerOpen, setIsQrScannerOpen] = useState(false);
  const [focusedStudentId, setFocusedStudentId] = useState<string | null>(null);
  const [windowState, setWindowState] = useState(() => getAttendanceWindowState());
  const [isClosedDialogOpen, setIsClosedDialogOpen] = useState(false);

  useEffect(() => {
    const refreshWindow = () => setWindowState(getAttendanceWindowState());
    refreshWindow();
    const timer = window.setInterval(refreshWindow, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const ensureWindowOpen = useCallback(() => {
    const current = getAttendanceWindowState();
    setWindowState(current);
    if (!current.isOpen) {
      setIsClosedDialogOpen(true);
      return false;
    }
    return true;
  }, []);

  const assignedClassIds = useMemo(() => classes.map((c) => c.id), [classes]);

  const hasAutoSkippedRef = useRef(false);
  const wasQrSessionKeysRef = useRef<Set<string>>(new Set());
  const rowRefsMap = useRef<Map<string, HTMLDivElement>>(new Map());
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const loadedSessionKeyRef = useRef<string>('');
  const isDirtyRef = useRef(false);
  const touchedStudentIdsRef = useRef<Set<string>>(new Set());
  const lastTodayRef = useRef<string>(getLocalDateString());
  const lastFocusedIndexRef = useRef<number>(0);

  const urlClassId = searchParams.get('classId') || '';

  useEffect(() => {
    if (urlClassId) {
      setSelectedClassId(urlClassId);
      setSearchQuery('');
      setViewMode('interactive');
    }
  }, [urlClassId]);

  useEffect(() => {
    if (
      !isLoading &&
      !urlClassId &&
      !selectedClassId &&
      !hasAutoSkippedRef.current &&
      classes.length === 1
    ) {
      hasAutoSkippedRef.current = true;
      const onlyClassId = classes[0].id;
      setSelectedClassId(onlyClassId);
      setSearchParams({ classId: onlyClassId }, { replace: true });
    }
  }, [isLoading, urlClassId, selectedClassId, classes, setSearchParams]);

  useEffect(() => {
    if (
      !isLoading &&
      selectedClassId &&
      !classes.some((c) => c.id === selectedClassId)
    ) {
      setSelectedClassId('');
      setSearchQuery('');
      setStatusFilter('all');
      setViewMode('interactive');
      setIsConfirmModalOpen(false);
      setSearchParams({}, { replace: true });
      toast.error('You are not assigned to that classroom.');
    }
  }, [isLoading, selectedClassId, classes, setSearchParams]);

  // Match MobileBottomNav soft-keyboard visibility so sticky action bar has zero floating gap
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isTextInputElement = (el: Element | null): boolean => {
      if (!el || !(el instanceof HTMLElement)) return false;
      if (el.isContentEditable) return true;
      const tag = el.tagName;
      if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (tag === 'INPUT') {
        const type = (el as HTMLInputElement).type?.toLowerCase() || 'text';
        return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'hidden'].includes(type);
      }
      return false;
    };
    let blurTimer: number | undefined;
    const evaluateKeyboard = () => {
      if (window.innerWidth >= 1024) {
        setIsKeyboardOpen(false);
        return;
      }
      const isCoarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
      const vv = window.visualViewport;
      const viewportShrunk = vv ? window.innerHeight - vv.height > 140 : false;
      setIsKeyboardOpen(viewportShrunk || (isCoarse && isTextInputElement(document.activeElement)));
    };
    const onFocusIn = () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      evaluateKeyboard();
    };
    const onFocusOut = () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(evaluateKeyboard, 100);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('resize', evaluateKeyboard);
    window.visualViewport?.addEventListener('resize', evaluateKeyboard);
    return () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('resize', evaluateKeyboard);
      window.visualViewport?.removeEventListener('resize', evaluateKeyboard);
    };
  }, []);

  const handleSelectClass = (cid: string) => {
    setSearchQuery('');
    setStatusFilter('all');
    setViewMode('interactive');
    setSelectedClassId(cid);
    setSearchParams({ classId: cid }, { replace: true });
  };

  const handleBackToClasses = () => {
    setSelectedClassId('');
    setSearchQuery('');
    setStatusFilter('all');
    setViewMode('interactive');
    setIsConfirmModalOpen(false);
    setSearchParams({}, { replace: true });
  };

  const fetchBaseData = useCallback(async () => {
    if (!user) return;
    try {
      const [tc, allC, allU] = await Promise.all([
        getTeacherClasses(user.id),
        getAllClasses(),
        getAllUsers(),
      ]);

      const {
        assignedClasses,
        allActiveStudents,
      } = resolveTeacherClassesAndActiveStudents(user, allC, tc, allU);

      setAllCampusClasses(allC);
      setAllCampusUsers(allU);
      setClasses(assignedClasses);
      setStudents(allActiveStudents);
    } catch {
      toast.error('Failed to load assigned classrooms.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  const fetchDateRecords = useCallback(async () => {
    if (!date) return;
    try {
      const records = await getAttendanceByDate(date);
      setDateRecords(records.filter((r) => r.classId !== '__TEACHER_ATTENDANCE__'));
    } catch (error) {
      console.error('Failed to fetch attendance records for date', error);
    }
  }, [date]);

  useEffect(() => {
    fetchBaseData();
  }, [fetchBaseData]);

  useEffect(() => {
    fetchDateRecords();
  }, [fetchDateRecords]);

  useEventListener(EVENTS.USER_CHANGE, fetchBaseData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchBaseData);
  useEventListener(EVENTS.ATTENDANCE_CHANGE, fetchDateRecords);

  // Midnight date-rollover listener on visibility/focus
  useEffect(() => {
    const checkDateRollover = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const nextToday = getLocalDateString();
      if (nextToday !== lastTodayRef.current) {
        const prevToday = lastTodayRef.current;
        lastTodayRef.current = nextToday;
        setDate((current) => (current === prevToday ? nextToday : current));
      }
    };
    window.addEventListener('focus', checkDateRollover);
    document.addEventListener('visibilitychange', checkDateRollover);
    return () => {
      window.removeEventListener('focus', checkDateRollover);
      document.removeEventListener('visibilitychange', checkDateRollover);
    };
  }, []);

  const handleDateChange = useCallback((rawValue: string) => {
    const today = getLocalDateString();
    if (!rawValue) {
      setDate(today);
      return;
    }
    if (rawValue > today) {
      setDate(today);
      toast.info(`Future dates are not allowed. Reset to today (${today}).`);
      return;
    }
    setDate(rawValue);
  }, []);

  // Sync register view whenever selectedClassId, date, students, or dateRecords change
  useEffect(() => {
    if (!selectedClassId || !date) {
      loadedSessionKeyRef.current = '';
      isDirtyRef.current = false;
      touchedStudentIdsRef.current.clear();
      setExistingRecord(null);
      setAttendanceState({});
      return;
    }

    const sessionKey = `${selectedClassId}:${date}`;
    const isNewSession = loadedSessionKeyRef.current !== sessionKey;
    const record = dateRecords.find((r) => r.classId === selectedClassId) || null;
    const classStudents = students.filter((s) => s.classId === selectedClassId);
    const classStudentById = new Map(classStudents.map((s) => [s.id, s]));

    if (record && record.isLocked !== false) {
      wasQrSessionKeysRef.current.delete(sessionKey);
    }

    if (isNewSession) {
      loadedSessionKeyRef.current = sessionKey;
      isDirtyRef.current = false;
      touchedStudentIdsRef.current.clear();
    }

    setExistingRecord(record);

    const hasQrScans = Boolean(
      record && record.records.some((r) => r.scanMethod === 'qr' || r.scanMethod === 'usb')
    );
    if (record && record.isLocked === false && (hasQrScans || record.records.length === 0)) {
      wasQrSessionKeysRef.current.add(sessionKey);
    }
    const isLiveQrSession = Boolean(
      record &&
        record.isLocked === false &&
        (hasQrScans || record.records.length === 0 || wasQrSessionKeysRef.current.has(sessionKey))
    );

    if (isNewSession || !isDirtyRef.current || (record && record.isLocked !== false)) {
      if (record && record.isLocked !== false) {
        isDirtyRef.current = false;
        touchedStudentIdsRef.current.clear();
      }
      const nextState: Record<string, StudentAttendance> = {};
      if (record) {
        record.records.forEach((r) => {
          const matchedStudent = classStudentById.get(r.studentId);
          if (record.isLocked === false && !matchedStudent) return;
          const baseEntry: StudentAttendance = {
            ...r,
            regNo: r.regNo || matchedStudent?.regNo || matchedStudent?.schoolId || '',
            phone: r.phone || matchedStudent?.phone || '',
            whatsappPhone: r.whatsappPhone || matchedStudent?.whatsappPhone || matchedStudent?.phone || '',
          };
          nextState[r.studentId] =
            baseEntry.status === 'absent' || baseEntry.status === 'leave'
              ? stripCheckInMetadata(baseEntry)
              : baseEntry;
        });
        classStudents.forEach((s) => {
          if (!nextState[s.id]) {
            nextState[s.id] = {
              studentId: s.id,
              studentName: s.name,
              regNo: s.regNo || s.schoolId || '',
              phone: s.phone || '',
              whatsappPhone: s.whatsappPhone || s.phone || '',
              status: isLiveQrSession ? 'absent' : 'present',
            };
          }
        });
      } else {
        // Every student defaults to 'present' (P) when opening a pending class
        classStudents.forEach((s) => {
          nextState[s.id] = {
            studentId: s.id,
            studentName: s.name,
            regNo: s.regNo || s.schoolId || '',
            phone: s.phone || '',
            whatsappPhone: s.whatsappPhone || s.phone || '',
            status: 'present',
          };
        });
      }
      setAttendanceState(nextState);
      return;
    }

    // Preserve teacher's unsaved manual roll call while merging incoming QR/USB scans for untouched students
    setAttendanceState((prev) => {
      const next: Record<string, StudentAttendance> = {};
      const incomingByStudentId = new Map<string, StudentAttendance>();
      (record?.records || []).forEach((r) => incomingByStudentId.set(r.studentId, r));

      classStudents.forEach((s) => {
        const existingEntry = prev[s.id];
        const incoming = incomingByStudentId.get(s.id);
        const isTouched = touchedStudentIdsRef.current.has(s.id);

        if (
          !isTouched &&
          incoming &&
          (incoming.scanMethod === 'qr' || incoming.scanMethod === 'usb')
        ) {
          const merged: StudentAttendance = {
            ...incoming,
            regNo: incoming.regNo || s.regNo || s.schoolId || '',
            phone: incoming.phone || s.phone || '',
            whatsappPhone: incoming.whatsappPhone || s.whatsappPhone || s.phone || '',
          };
          next[s.id] =
            merged.status === 'absent' || merged.status === 'leave'
              ? stripCheckInMetadata(merged)
              : merged;
          return;
        }

        if (existingEntry) {
          next[s.id] = {
            ...existingEntry,
            studentName: s.name,
            regNo: existingEntry.regNo || s.regNo || s.schoolId || '',
            phone: existingEntry.phone || s.phone || '',
            whatsappPhone: existingEntry.whatsappPhone || s.whatsappPhone || s.phone || '',
          };
          return;
        }

        if (incoming) {
          const merged: StudentAttendance = {
            ...incoming,
            regNo: incoming.regNo || s.regNo || s.schoolId || '',
            phone: incoming.phone || s.phone || '',
            whatsappPhone: incoming.whatsappPhone || s.whatsappPhone || s.phone || '',
          };
          next[s.id] =
            merged.status === 'absent' || merged.status === 'leave'
              ? stripCheckInMetadata(merged)
              : merged;
          return;
        }

        next[s.id] = {
          studentId: s.id,
          studentName: s.name,
          regNo: s.regNo || s.schoolId || '',
          phone: s.phone || '',
          whatsappPhone: s.whatsappPhone || s.phone || '',
          status: isLiveQrSession ? 'absent' : 'present',
        };
      });

      return next;
    });
  }, [selectedClassId, date, students, dateRecords]);

  const isLocked = Boolean(existingRecord && existingRecord.isLocked !== false);

  const handleStatusChange = useCallback(
    (studentId: string, status: 'present' | 'absent' | 'late' | 'leave') => {
      if (isLocked) return;
      if (!ensureWindowOpen()) return;
      isDirtyRef.current = true;
      touchedStudentIdsRef.current.add(studentId);
      setAttendanceState((prev) => {
        const current = prev[studentId];
        if (!current) return prev;
        if (status === 'absent' || status === 'leave') {
          return {
            ...prev,
            [studentId]: { ...stripCheckInMetadata(current), status },
          };
        }
        return {
          ...prev,
          [studentId]: {
            ...current,
            status,
            scanMethod: current.scanMethod || 'manual',
          },
        };
      });
    },
    [isLocked, ensureWindowOpen]
  );

  const applyMarkAllPresent = useCallback(
    (preserveLeave: boolean) => {
      if (isLocked) return;
      if (!ensureWindowOpen()) return;
      const previousSnapshot = { ...attendanceState };
      const prevTouched = new Set(touchedStudentIdsRef.current);

      isDirtyRef.current = true;
      setAttendanceState((prev) => {
        const next: Record<string, StudentAttendance> = {};
        Object.entries(prev).forEach(([id, entry]) => {
          if (preserveLeave && entry.status === 'leave') {
            next[id] = entry;
            return;
          }
          touchedStudentIdsRef.current.add(id);
          next[id] = {
            ...entry,
            status: 'present',
            scanMethod: entry.scanMethod || 'manual',
          };
        });
        return next;
      });
      setIsLeaveConfirmOpen(false);

      toast.success(
        preserveLeave
          ? 'Marked remaining students Present (existing Leave entries preserved).'
          : 'All students marked Present.',
        {
          duration: 6000,
          action: {
            label: 'Undo',
            onClick: () => {
              touchedStudentIdsRef.current = prevTouched;
              setAttendanceState(previousSnapshot);
              toast.info('Restored previous attendance marks.');
            },
          },
        }
      );
    },
    [isLocked, ensureWindowOpen, attendanceState]
  );

  const resetAllPresent = () => {
    if (isLocked) return;
    if (!ensureWindowOpen()) return;
    const hasNonPresent = Object.values(attendanceState).some((entry) => entry.status !== 'present');
    if (!hasNonPresent) {
      toast.info('All students are already marked Present.');
      return;
    }

    const hasLeaveEntries = Object.values(attendanceState).some((entry) => entry.status === 'leave');
    if (hasLeaveEntries) {
      setIsLeaveConfirmOpen(true);
      return;
    }

    applyMarkAllPresent(false);
  };

  const currentClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) || null,
    [classes, selectedClassId]
  );

  const currentClassStudents = useMemo(
    () => Object.values(attendanceState),
    [attendanceState]
  );

  const filteredStudents = useMemo(() => {
    const hasQuery = searchQuery.trim().length > 0;
    return currentClassStudents
      .map((student, originalIndex) => ({ student, originalIndex }))
      .filter(({ student }) => {
        if (statusFilter === 'absent' && student.status !== 'absent') return false;
        if (statusFilter === 'late' && student.status !== 'late') return false;
        if (statusFilter === 'leave' && student.status !== 'leave') return false;
        if (!hasQuery) return true;
        const u = students.find((st) => st.id === student.studentId);
        return matchesSmartSearch(
          [
            { value: student.studentName, weight: 1.35 },
            { value: student.regNo || u?.regNo, weight: 1.45, isId: true },
            { value: u?.schoolId, weight: 1.35, isId: true },
            { value: u?.fatherName, weight: 1.15 },
            { value: student.phone || u?.phone, weight: 1.25, isPhone: true },
            { value: student.whatsappPhone || u?.whatsappPhone, weight: 1.25, isPhone: true },
          ],
          searchQuery
        );
      });
  }, [currentClassStudents, students, searchQuery, statusFilter]);

  const presentCount = currentClassStudents.filter((s) => s.status === 'present').length;
  const absentCount = currentClassStudents.filter((s) => s.status === 'absent').length;
  const lateCount = currentClassStudents.filter((s) => s.status === 'late').length;
  const leaveCount = currentClassStudents.filter((s) => s.status === 'leave').length;
  const leaveEntriesCount = leaveCount;
  const absentStudentsList = useMemo(
    () => currentClassStudents.filter((s) => s.status === 'absent'),
    [currentClassStudents]
  );

  const getMissingUnmarkedStudents = useCallback((): User[] => {
    const activeClassStudents = students.filter((s) => s.classId === selectedClassId);
    return activeClassStudents.filter((s) => {
      const entry = attendanceState[s.id];
      return !entry || !VALID_ATTENDANCE_STATUSES.has(entry.status);
    });
  }, [students, selectedClassId, attendanceState]);

  const handleOpenConfirmModal = useCallback(() => {
    if (!user || !selectedClassId || !date) return;

    if (isLocked) {
      toast.error('Attendance is already submitted and locked for this date.');
      return;
    }

    if (!ensureWindowOpen()) return;

    const activeClassStudents = students.filter((s) => s.classId === selectedClassId);
    if (activeClassStudents.length === 0) {
      toast.error('No active students in this class to mark.');
      return;
    }

    const missing = getMissingUnmarkedStudents();
    if (missing.length > 0) {
      const sampleNames = missing
        .slice(0, 5)
        .map((s) => s.name)
        .join(', ');
      const suffix = missing.length > 5 ? `, and ${missing.length - 5} more` : '';
      toast.error(
        `Cannot submit incomplete register: ${missing.length} student(s) unmarked (${sampleNames}${suffix}).`
      );
      return;
    }

    setIsConfirmModalOpen(true);
  }, [user, selectedClassId, date, isLocked, ensureWindowOpen, students, getMissingUnmarkedStudents]);

  // Keep focusedStudentId valid when filtered list changes
  useEffect(() => {
    if (filteredStudents.length === 0) {
      setFocusedStudentId(null);
      lastFocusedIndexRef.current = 0;
      return;
    }
    setFocusedStudentId((prev) => {
      const existingIdx = prev
        ? filteredStudents.findIndex((item) => item.student.studentId === prev)
        : -1;
      if (existingIdx !== -1) {
        lastFocusedIndexRef.current = existingIdx;
        return prev;
      }
      const fallbackIdx = Math.min(lastFocusedIndexRef.current, filteredStudents.length - 1);
      lastFocusedIndexRef.current = fallbackIdx;
      return filteredStudents[fallbackIdx].student.studentId;
    });
  }, [filteredStudents]);

  // Desktop & tablet keyboard roll-call shortcuts
  useEffect(() => {
    if (
      !selectedClassId ||
      viewMode !== 'interactive' ||
      isConfirmModalOpen ||
      isQrScannerOpen ||
      isLeaveConfirmOpen
    ) {
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (!isLocked && !isSaving && currentClassStudents.length > 0) {
          e.preventDefault();
          handleOpenConfirmModal();
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (filteredStudents.length === 0) return;

      const insideRosterArea =
        !target ||
        target === document.body ||
        target === document.documentElement ||
        Boolean(listContainerRef.current?.contains(target));

      const currentIdx = Math.max(
        0,
        filteredStudents.findIndex((item) => item.student.studentId === focusedStudentId)
      );
      lastFocusedIndexRef.current = currentIdx;
      const activeStudent = filteredStudents[currentIdx]?.student;

      const moveToIndex = (nextIdx: number) => {
        const clamped = Math.max(0, Math.min(filteredStudents.length - 1, nextIdx));
        lastFocusedIndexRef.current = clamped;
        const nextId = filteredStudents[clamped]?.student.studentId || null;
        setFocusedStudentId(nextId);
        if (nextId) {
          rowRefsMap.current.get(nextId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      };

      if (e.key === 'ArrowDown') {
        if (!insideRosterArea) return;
        e.preventDefault();
        moveToIndex(currentIdx + 1);
        return;
      }

      if (e.key === 'ArrowUp') {
        if (!insideRosterArea) return;
        e.preventDefault();
        moveToIndex(currentIdx - 1);
        return;
      }

      if (isLocked || !activeStudent) return;

      const applyShortcutStatus = (nextStatus: 'present' | 'absent' | 'late' | 'leave') => {
        e.preventDefault();
        handleStatusChange(activeStudent.studentId, nextStatus);
        if (statusFilter === 'all' || nextStatus === statusFilter) {
          moveToIndex(currentIdx + 1);
        }
      };

      const lower = e.key.toLowerCase();
      if (lower === 'p' || e.key === '1') {
        applyShortcutStatus('present');
      } else if (lower === 'a' || e.key === '2') {
        applyShortcutStatus('absent');
      } else if (lower === 'l' || e.key === '3') {
        applyShortcutStatus('late');
      } else if (lower === 'v' || e.key === '4') {
        applyShortcutStatus('leave');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    selectedClassId,
    viewMode,
    isConfirmModalOpen,
    isQrScannerOpen,
    isLeaveConfirmOpen,
    isLocked,
    isSaving,
    currentClassStudents.length,
    filteredStudents,
    focusedStudentId,
    statusFilter,
    handleStatusChange,
    handleOpenConfirmModal,
  ]);

  const handleSubmitAttendance = async () => {
    if (!user || !selectedClassId || !date) return;

    if (isLocked) {
      toast.error('Attendance is already submitted and locked for this date.');
      setIsConfirmModalOpen(false);
      return;
    }

    if (!ensureWindowOpen()) {
      setIsConfirmModalOpen(false);
      return;
    }

    const activeClassStudents = students.filter((s) => s.classId === selectedClassId);
    const activeClassStudentIdSet = new Set(activeClassStudents.map((s) => s.id));

    if (activeClassStudents.length === 0) {
      toast.error('No active students in this class to mark.');
      setIsConfirmModalOpen(false);
      return;
    }

    const missingStudents = activeClassStudents.filter((s) => {
      const entry = attendanceState[s.id];
      return !entry || !VALID_ATTENDANCE_STATUSES.has(entry.status);
    });
    if (missingStudents.length > 0) {
      const sampleNames = missingStudents
        .slice(0, 5)
        .map((s) => s.name)
        .join(', ');
      const suffix = missingStudents.length > 5 ? `, and ${missingStudents.length - 5} more` : '';
      toast.error(
        `Cannot lock incomplete register: ${missingStudents.length} active student(s) missing status (${sampleNames}${suffix}).`
      );
      setIsConfirmModalOpen(false);
      return;
    }

    const recordsToSave = Object.values(attendanceState)
      .filter((entry) => activeClassStudentIdSet.has(entry.studentId))
      .map((entry) => {
        const matched = students.find((s) => s.id === entry.studentId);
        const isAbsentOrLeave = entry.status === 'absent' || entry.status === 'leave';
        return {
          studentId: entry.studentId,
          studentName: entry.studentName,
          regNo: entry.regNo || matched?.regNo || matched?.schoolId || '',
          phone: entry.phone || matched?.phone || '',
          whatsappPhone: entry.whatsappPhone || matched?.whatsappPhone || matched?.phone || '',
          status: entry.status,
          ...(!isAbsentOrLeave && entry.checkInTime ? { checkInTime: entry.checkInTime } : {}),
          ...(!isAbsentOrLeave && entry.scanMethod ? { scanMethod: entry.scanMethod } : {}),
        };
      });

    if (recordsToSave.length !== activeClassStudents.length) {
      toast.error(
        `Cannot lock incomplete register: ${recordsToSave.length}/${activeClassStudents.length} active students marked.`
      );
      setIsConfirmModalOpen(false);
      return;
    }

    const classLabel = currentClass
      ? `${currentClass.name}${currentClass.section ? ` (${currentClass.section})` : ''}`
      : 'Class';

    try {
      setIsSaving(true);
      const nowIso = new Date().toISOString();

      if (existingRecord && existingRecord.isLocked === false) {
        await updateAttendance(existingRecord.id, {
          records: recordsToSave,
          markedBy: user.id,
          markedByName: user.name,
          isLocked: true,
          approvalStatus: 'pending_principal',
          submittedAt: nowIso,
        });
      } else {
        await createAttendance({
          classId: selectedClassId,
          className: classLabel,
          date,
          records: recordsToSave,
          markedBy: user.id,
          markedByName: user.name,
          isLocked: true,
          approvalStatus: 'pending_principal',
          submittedAt: nowIso,
          createdAt: nowIso,
        });
      }

      wasQrSessionKeysRef.current.delete(`${selectedClassId}:${date}`);
      isDirtyRef.current = false;
      touchedStudentIdsRef.current.clear();

      // IMPORTANT: Do NOT dispatch parent absentee notifications here!
      // Parent alerts are strictly dispatched ONLY after Principal approves the register
      // via `approveClassAttendanceAndNotifyParents`.
      const absentCountSaved = recordsToSave.filter((r) => r.status === 'absent').length;

      await fetchDateRecords();
      setIsConfirmModalOpen(false);

      toast.success(
        absentCountSaved > 0
          ? `Attendance locked & sent to Principal for approval. ${absentCountSaved} absent student(s) will be notified to parents after Principal approval.`
          : 'Attendance locked & sent to Principal for approval.'
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to submit attendance.';
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16 lg:pb-8">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-36 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  const handleOpenQrScanner = async () => {
    if (!ensureWindowOpen()) return;
    const today = getLocalDateString();
    if (date !== today) {
      setDate(today);
      toast.info(`Switched date to today (${today}) for live QR attendance.`);
    }
    try {
      const todayRecords = await getAttendanceByDate(today);
      setDateRecords(todayRecords.filter((r) => r.classId !== '__TEACHER_ATTENDANCE__'));
    } catch {
      // Non-blocking: modal triggers its own refresh on scan
    }
    setIsQrScannerOpen(true);
  };

  const qrScannerModal = user ? (
    <QrAttendanceScannerModal
      isOpen={isQrScannerOpen}
      onClose={() => setIsQrScannerOpen(false)}
      classes={allCampusClasses.length > 0 ? allCampusClasses : classes}
      students={allCampusUsers.length > 0 ? allCampusUsers : students}
      attendanceRecords={dateRecords}
      actor={{ id: user.id, name: user.name, role: user.role }}
      allowedClassIds={assignedClassIds}
      targetClassId={selectedClassId || undefined}
      date={getLocalDateString()}
      onAttendanceUpdated={fetchDateRecords}
      title="Student QR Attendance Scanner"
      subtitle={
        selectedClassId
          ? `Scanning for your assigned class (${classes.find((c) => c.id === selectedClassId)?.name || 'Class'})`
          : `Scoped to your ${classes.length} assigned classroom${classes.length === 1 ? '' : 's'}`
      }
    />
  ) : null;

  // STEP 1: Class Selection View
  if (!selectedClassId) {
    return (
      <div className="space-y-6 pb-16 lg:pb-8">
        {/* Header & Date Selector */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words">
              Daily Class Attendance
            </h1>
            <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
              Pick a class or scan a Student QR card.
            </p>
            <div className="mt-2 inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 text-[11px] font-semibold text-indigo-800 dark:text-indigo-200">
              <Clock className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>
                Morning Window: {ATTENDANCE_WINDOW_START_LABEL} – {ATTENDANCE_WINDOW_END_LABEL}
              </span>
              <span className="text-indigo-600/80 dark:text-indigo-300/80">
                &bull;{' '}
                {windowState.isAfterCutoff
                  ? '09:30 AM cutoff passed — flows to Principal Approval'
                  : windowState.isOpen
                  ? `${windowState.minutesRemaining} min left before Principal staging`
                  : `Closed — opens at ${ATTENDANCE_WINDOW_START_LABEL}`}
              </span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5 w-full md:w-auto shrink-0">
            <div className="w-full sm:w-52">
              <label
                htmlFor="teacher-attendance-date-overview"
                className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 mb-1.5"
              >
                <CalendarIcon className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> Attendance Date
              </label>
              <input
                id="teacher-attendance-date-overview"
                aria-label="Attendance Date"
                type="date"
                value={date}
                max={getLocalDateString()}
                onChange={(e) => handleDateChange(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white dark:[color-scheme:dark] focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <Button
              type="button"
              disabled={classes.length === 0}
              onClick={handleOpenQrScanner}
              className="min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm inline-flex items-center justify-center gap-2 shrink-0"
            >
              <QrCode className="h-4 w-4 shrink-0" />
              <span>Scan Student QR</span>
            </Button>
          </div>
        </div>

        {/* Closed Hours Banner */}
        {!windowState.isOpen && (
          <div className="rounded-2xl border border-rose-200 dark:border-rose-800/80 bg-rose-50/90 dark:bg-rose-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <div className="h-10 w-10 rounded-xl bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-300 flex items-center justify-center shrink-0">
                <Lock className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-extrabold uppercase tracking-wider text-rose-900 dark:text-rose-200">
                  Attendance Closed ({ATTENDANCE_WINDOW_START_LABEL} – {ATTENDANCE_WINDOW_END_LABEL})
                </p>
                <p className="text-xs text-rose-800 dark:text-rose-300 mt-0.5">
                  {windowState.phase === 'before_open'
                    ? `Marking opens at ${ATTENDANCE_WINDOW_START_LABEL}. You may view registers anytime.`
                    : `Daily marking ended at ${ATTENDANCE_WINDOW_END_LABEL}. Registers are read-only until tomorrow ${ATTENDANCE_WINDOW_START_LABEL}.`}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsClosedDialogOpen(true)}
              className="min-h-[44px] px-4 rounded-xl border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/40 text-xs font-bold shrink-0 w-full sm:w-auto justify-center"
            >
              View Hours
            </Button>
          </div>
        )}

        {/* Class Cards Grid */}
        {classes.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 sm:p-12 text-center">
            <BookOpen className="h-10 w-10 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              No classrooms found
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Ask the Admin to create classes before taking attendance.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {classes.map((cls) => {
              const activeCount = students.filter((s) => s.classId === cls.id).length;
              const rec = dateRecords.find((r) => r.classId === cls.id);
              const submitted = Boolean(rec && rec.isLocked !== false);
              const isUnlocked = Boolean(rec && rec.isLocked === false);
              const isLiveQrDraft = Boolean(
                isUnlocked && rec?.records.some((r) => r.scanMethod === 'qr' || r.scanMethod === 'usb')
              );
              const recPresent = rec ? rec.records.filter((r) => r.status === 'present').length : 0;
              const recAbsent = rec ? rec.records.filter((r) => r.status === 'absent').length : 0;
              const recLate = rec ? rec.records.filter((r) => r.status === 'late').length : 0;
              const recLeave = rec ? rec.records.filter((r) => r.status === 'leave').length : 0;

              return (
                <button
                  key={cls.id}
                  type="button"
                  onClick={() => handleSelectClass(cls.id)}
                  className="min-h-[44px] text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-500/60 dark:hover:border-emerald-500/50 rounded-2xl p-4 sm:p-5 shadow-sm hover:shadow-md transition-all group flex flex-col justify-between gap-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2.5 w-full">
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 flex items-center justify-center font-extrabold text-sm border border-emerald-100 dark:border-emerald-800 shrink-0">
                        {cls.name.charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-bold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors break-words">
                          Class {cls.name} {cls.section ? `(${cls.section})` : ''}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                          <Users className="h-3.5 w-3.5 shrink-0" /> {activeCount} Active Student{activeCount === 1 ? '' : 's'}
                        </p>
                      </div>
                    </div>

                    {submitted ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                        <Lock className="h-3 w-3" />
                        <span className="sm:hidden">
                          {rec?.approvalStatus === 'approved' ? 'Approved' : 'Pending Approval'}
                        </span>
                        <span className="hidden sm:inline">
                          {rec?.approvalStatus === 'approved'
                            ? 'Principal Approved'
                            : 'Submitted • Pending Principal'}
                        </span>
                      </span>
                    ) : isLiveQrDraft ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 shrink-0">
                        <QrCode className="h-3 w-3" />
                        <span>Live QR ({recPresent})</span>
                      </span>
                    ) : isUnlocked ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300 border border-sky-200 dark:border-sky-800 shrink-0">
                        <Clock className="h-3 w-3" />
                        <span>Unlocked</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800 shrink-0">
                        <Clock className="h-3 w-3" />
                        <span className="sm:hidden">Pending</span>
                        <span className="hidden sm:inline">Pending Today</span>
                      </span>
                    )}
                  </div>

                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 w-full text-xs">
                    {submitted && rec ? (
                      <div className="flex items-center gap-2.5 font-semibold flex-wrap">
                        <span className="text-emerald-600 dark:text-emerald-400">P: {recPresent}</span>
                        <span className="text-rose-600 dark:text-rose-400">A: {recAbsent}</span>
                        {recLate > 0 && (
                          <span className="text-amber-600 dark:text-amber-400">L: {recLate}</span>
                        )}
                        {recLeave > 0 && (
                          <span className="text-sky-600 dark:text-sky-400">LV: {recLeave}</span>
                        )}
                      </div>
                    ) : (
                      <span className="text-slate-500 dark:text-slate-400 font-medium">Tap to open register</span>
                    )}
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400 group-hover:translate-x-0.5 transition-transform">
                      {submitted ? 'View Locked' : 'Take Roll Call'} <ChevronRight className="h-4 w-4" />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
        {qrScannerModal}
        <AttendanceClosedDialog
          isOpen={isClosedDialogOpen}
          onClose={() => setIsClosedDialogOpen(false)}
          windowState={windowState}
        />
      </div>
    );
  }

  const formattedClassLabel = currentClass
    ? `Class ${currentClass.name}${currentClass.section ? ` (${currentClass.section})` : ''}`
    : 'Class';

  // STEP 2: Class Register View
  return (
    <div className="space-y-5 sm:space-y-6 pb-36 sm:pb-24 lg:pb-10">
      {/* Top Bar with Back to Classes */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-4 print:hidden">
        <div className="flex items-start sm:items-center gap-3 flex-col sm:flex-row min-w-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleBackToClasses}
            className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5 mr-1.5" /> Back to Classes
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words">
                {formattedClassLabel}
              </h1>
              {isLocked ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                  <Lock className="h-3 w-3" /> Locked
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                  <span className="sm:hidden">Pending</span>
                  <span className="hidden sm:inline">Pending Submission</span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 break-words">
              {currentClassStudents.length} active student{currentClassStudents.length === 1 ? '' : 's'} &bull; Session {date} &bull; Morning Window: {ATTENDANCE_WINDOW_START_LABEL} – {ATTENDANCE_WINDOW_END_LABEL}
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2.5 w-full lg:w-auto justify-between sm:justify-end">
          {classes.length > 1 && (
            <select
              aria-label="Quick switch class"
              value={selectedClassId}
              onChange={(e) => handleSelectClass(e.target.value)}
              className="min-h-[44px] w-full sm:w-auto min-w-0 sm:max-w-[190px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            >
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  Class {c.name}
                  {c.section ? ` (${c.section})` : ''}
                </option>
              ))}
            </select>
          )}

          <input
            id="teacher-attendance-date-register"
            aria-label="Attendance Date"
            type="date"
            value={date}
            max={getLocalDateString()}
            onChange={(e) => handleDateChange(e.target.value)}
            className="min-h-[44px] w-full sm:w-auto min-w-0 sm:min-w-[150px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white dark:[color-scheme:dark] focus:ring-2 focus:ring-emerald-500"
          />

          <div className="grid grid-cols-2 w-full sm:w-auto items-center min-h-[44px] bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('interactive')}
              className={cn(
                'min-h-[36px] px-3.5 rounded-lg text-xs font-semibold transition-all flex items-center justify-center',
                viewMode === 'interactive'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              )}
            >
              Register
            </button>
            <button
              type="button"
              onClick={() => setViewMode('report')}
              className={cn(
                'min-h-[36px] px-3.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-all',
                viewMode === 'report'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
              )}
            >
              <Printer className="h-3.5 w-3.5" /> Print
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Compact 1-Line Stat Pill Bar (<640px) */}
      <div className="sm:hidden flex items-center justify-between gap-1 px-3 py-2 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm text-[11px] font-bold tabular-nums print:hidden">
        <span className="text-slate-700 dark:text-slate-200">Total: {currentClassStudents.length}</span>
        <span className="text-slate-300 dark:text-slate-700">&middot;</span>
        <span className="text-emerald-600 dark:text-emerald-400">P: {presentCount}</span>
        <span className="text-slate-300 dark:text-slate-700">&middot;</span>
        <span className="text-rose-600 dark:text-rose-400">A: {absentCount}</span>
        <span className="text-slate-300 dark:text-slate-700">&middot;</span>
        <span className="text-amber-600 dark:text-amber-400">L: {lateCount}</span>
        <span className="text-slate-300 dark:text-slate-700">&middot;</span>
        <span className="text-sky-600 dark:text-sky-400">LV: {leaveCount}</span>
      </div>

      {/* Desktop/Tablet Summary Strip */}
      <div className="hidden sm:grid sm:grid-cols-5 gap-3 sm:gap-4 print:hidden">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Students</p>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">{currentClassStudents.length}</h3>
        </div>
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">Present (P)</p>
          <h3 className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">{presentCount}</h3>
        </div>
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-wider">Absent (A)</p>
          <h3 className="text-xl sm:text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1 tabular-nums">{absentCount}</h3>
        </div>
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 uppercase tracking-wider">Late (L)</p>
          <h3 className="text-xl sm:text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1 tabular-nums">{lateCount}</h3>
        </div>
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-[11px] font-semibold text-sky-600 dark:text-sky-400 uppercase tracking-wider">Leave (LV)</p>
          <h3 className="text-xl sm:text-2xl font-bold text-sky-600 dark:text-sky-400 mt-1 tabular-nums">{leaveCount}</h3>
        </div>
      </div>

      {viewMode === 'interactive' ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden space-y-3 sm:space-y-4 p-3.5 sm:p-6">
          {/* Strict Lock Banner or Compact Dismissible Lock Tip */}
          {!windowState.isOpen && !isLocked && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 sm:p-4 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-800">
              <div className="flex items-start sm:items-center gap-2.5 text-xs min-w-0">
                <Lock className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5 sm:mt-0" />
                <p className="text-rose-900 dark:text-rose-200 break-words">
                  <span className="font-bold">Attendance Closed:</span> Marking &amp; submission are only open from{' '}
                  <strong>{ATTENDANCE_WINDOW_START_LABEL}</strong> to <strong>{ATTENDANCE_WINDOW_END_LABEL}</strong>.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsClosedDialogOpen(true)}
                className="min-h-[38px] px-3 rounded-lg border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 text-xs font-bold shrink-0"
              >
                View Hours
              </Button>
            </div>
          )}
          {isLocked ? (
            <div className="flex items-start gap-3 p-3 sm:p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800">
              <Lock className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <div className="text-xs min-w-0">
                <p className="font-bold text-emerald-900 dark:text-emerald-200">
                  {existingRecord?.approvalStatus === 'approved'
                    ? 'Principal Approved Attendance Register'
                    : 'Submitted — Awaiting Principal Approval'}
                </p>
                <p className="text-emerald-700 dark:text-emerald-300 mt-0.5 break-words">
                  Submitted{' '}
                  {existingRecord?.submittedAt
                    ? `on ${new Date(existingRecord.submittedAt).toLocaleString()}`
                    : `for ${date}`}
                  {existingRecord?.markedByName ? ` by ${existingRecord.markedByName}` : ''}.{' '}
                  {existingRecord?.approvalStatus === 'approved'
                    ? `Approved by ${existingRecord.approvedByName || 'Principal'} & sent to parents.`
                    : 'Locked and queued for Principal sign-off & daily parent report dispatch.'}
                </p>
              </div>
            </div>
          ) : !isLockTipDismissed ? (
            <div className="flex items-center justify-between gap-2 px-3 py-2 sm:p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
              <div className="flex items-center gap-2 text-xs min-w-0">
                <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <p className="text-amber-800 dark:text-amber-200 break-words">
                  <span className="font-bold">Lock Notice:</span>{' '}
                  <span className="sm:hidden">Submission locks register &amp; sends Absent alerts.</span>
                  <span className="hidden sm:inline">
                    Once submitted, attendance is permanently locked and sent to the Principal. Absent students automatically trigger Parent App alerts.
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsLockTipDismissed(true)}
                aria-label="Dismiss lock notice"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40 shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {/* Search, Status Filter Chips & Bulk Action Toolbar */}
          <div className="flex flex-col gap-2.5 pb-3 sm:pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="flex flex-col md:flex-row justify-between items-stretch md:items-center gap-2.5">
              <div className="w-full md:w-80">
                <SearchBar
                  value={searchQuery}
                  onChange={setSearchQuery}
                  placeholder="Search student, RegNo, father, or phone..."
                  ariaLabel="Search students in class attendance"
                  enableShortcut
                  showResultCount
                  resultCount={filteredStudents.length}
                  totalCount={currentClassStudents.length}
                  accentColor="emerald"
                />
              </div>

              <div className="flex flex-wrap gap-2 w-full md:w-auto justify-stretch sm:justify-end">
                {!isLocked && (
                  <Button
                    type="button"
                    onClick={handleOpenQrScanner}
                    disabled={isSaving}
                    className="min-h-[44px] flex-1 sm:flex-initial px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm inline-flex items-center justify-center gap-1.5"
                  >
                    <QrCode className="h-3.5 w-3.5 shrink-0" />
                    <span>Scan Student QR</span>
                  </Button>
                )}
                {!isLocked && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={resetAllPresent}
                    disabled={isLocked || isSaving}
                    className="min-h-[44px] flex-1 sm:flex-initial px-3.5 rounded-xl text-xs font-semibold border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400"
                  >
                    Mark All Present
                  </Button>
                )}
                <Button
                  type="button"
                  onClick={handleOpenConfirmModal}
                  disabled={isLocked || isSaving || currentClassStudents.length === 0}
                  className={cn(
                    'hidden md:inline-flex min-h-[44px] px-4 rounded-xl text-xs font-semibold shadow-sm items-center justify-center gap-1.5',
                    isLocked
                      ? 'bg-slate-200 text-slate-500 dark:bg-slate-800 dark:text-slate-400 cursor-not-allowed'
                      : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                  )}
                >
                  {isLocked ? (
                    <>
                      <Lock className="h-3.5 w-3.5 shrink-0" /> Locked &amp; Submitted
                    </>
                  ) : (
                    <>
                      <Send className="h-3.5 w-3.5 shrink-0" />
                      {isSaving ? 'Submitting...' : 'Save & Lock Attendance'}
                    </>
                  )}
                </Button>
              </div>
            </div>

            {/* Filter Chips: All | Absent (N) | Late (N) | Leave (N) + Desktop/Tablet Keyboard Hint */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setStatusFilter('all')}
                  className={cn(
                    'min-h-[36px] px-3 rounded-lg text-xs font-semibold border transition-colors',
                    statusFilter === 'all'
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  )}
                >
                  All ({currentClassStudents.length})
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('absent')}
                  className={cn(
                    'min-h-[36px] px-3 rounded-lg text-xs font-semibold border transition-colors',
                    statusFilter === 'absent'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-rose-50/70 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                  )}
                >
                  Absent ({absentCount})
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('late')}
                  className={cn(
                    'min-h-[36px] px-3 rounded-lg text-xs font-semibold border transition-colors',
                    statusFilter === 'late'
                      ? 'bg-amber-500 text-white border-amber-500'
                      : 'bg-amber-50/70 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                  )}
                >
                  Late ({lateCount})
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('leave')}
                  className={cn(
                    'min-h-[36px] px-3 rounded-lg text-xs font-semibold border transition-colors',
                    statusFilter === 'leave'
                      ? 'bg-sky-600 text-white border-sky-600'
                      : 'bg-sky-50/70 dark:bg-sky-950/30 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800'
                  )}
                >
                  Leave ({leaveCount})
                </button>
              </div>

              {!isLocked && (
                <div className="hidden md:flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  <span className="font-bold text-slate-800 dark:text-slate-100">Keys:</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">P/1</kbd>
                  <span>Present</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">A/2</kbd>
                  <span>Absent</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">L/3</kbd>
                  <span>Late</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">V/4</kbd>
                  <span>Leave</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">&uarr;&darr;</kbd>
                  <span>Move</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">Ctrl+Enter</kbd>
                  <span>Lock</span>
                </div>
              )}
            </div>
          </div>

          {/* Mobile-First Student Attendance Rows (Zero horizontal overflow at 360px) */}
          <div ref={listContainerRef} className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredStudents.length === 0 ? (
              <div className="py-12 text-center">
                {currentClassStudents.length === 0 ? (
                  <div className="space-y-1.5">
                    <Users className="h-8 w-8 text-slate-300 dark:text-slate-600 mx-auto" />
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      0 students enrolled in this class
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Assign active students to this classroom to take roll call.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <Search className="h-8 w-8 text-slate-300 dark:text-slate-600 mx-auto" />
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 break-words">
                      {searchQuery.trim()
                        ? `No students match “${searchQuery.trim()}”`
                        : `No ${statusFilter} students in this class`}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setSearchQuery('');
                        setStatusFilter('all');
                      }}
                      className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
                    >
                      Show All Students
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              filteredStudents.map(({ student, originalIndex }) => {
                const u = students.find((s) => s.id === student.studentId);
                const regDisplay = student.regNo || u?.regNo || u?.schoolId || 'STU-ID';
                const isPresent = student.status === 'present';
                const isAbsent = student.status === 'absent';
                const isLate = student.status === 'late';
                const isLeave = student.status === 'leave';
                const isFocusedRow = !isLocked && focusedStudentId === student.studentId;

                return (
                  <div
                    key={student.studentId}
                    ref={(el) => {
                      if (el) {
                        rowRefsMap.current.set(student.studentId, el);
                      } else {
                        rowRefsMap.current.delete(student.studentId);
                      }
                    }}
                    onClick={() => setFocusedStudentId(student.studentId)}
                    className={cn(
                      'py-2 px-1 sm:py-3 sm:px-3 transition-colors flex flex-row items-center justify-between gap-1.5 sm:gap-3 rounded-xl',
                      isFocusedRow && 'md:ring-2 md:ring-emerald-500/40 md:bg-emerald-50/20 dark:md:bg-emerald-950/15',
                      isAbsent
                        ? 'bg-rose-50/40 dark:bg-rose-950/15'
                        : isLate
                        ? 'bg-amber-50/40 dark:bg-amber-950/15'
                        : isLeave
                        ? 'bg-sky-50/40 dark:bg-sky-950/15'
                        : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/40'
                    )}
                  >
                    <div className="flex items-center gap-1.5 sm:gap-3 min-w-0 flex-1">
                      <span className="inline-flex w-5 sm:w-6 text-[11px] sm:text-xs text-slate-400 dark:text-slate-500 font-mono shrink-0">
                        {originalIndex + 1}.
                      </span>
                      <div
                        className={cn(
                          'hidden sm:flex h-9 w-9 rounded-lg items-center justify-center font-bold text-xs border shrink-0',
                          isAbsent
                            ? 'bg-rose-50 dark:bg-rose-900/30 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-800'
                            : isLate
                            ? 'bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-800'
                            : isLeave
                            ? 'bg-sky-50 dark:bg-sky-900/30 text-sky-700 dark:text-sky-400 border-sky-200 dark:border-sky-800'
                            : 'bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 border-emerald-100 dark:border-emerald-800'
                        )}
                      >
                        {student.studentName.charAt(0)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white min-w-0 truncate sm:whitespace-normal sm:break-words leading-snug">
                          {student.studentName}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 min-w-0 truncate sm:whitespace-normal sm:break-words flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono">{regDisplay}</span>
                          {student.checkInTime && !isAbsent && !isLeave && (
                            <span className="px-1.5 py-0.2 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-semibold text-[10px]">
                              {getScanMethodLabel(student.scanMethod)} {student.checkInTime}
                            </span>
                          )}
                          {u?.fatherName ? (
                            <span className="hidden sm:inline"> &bull; S/D/O {u.fatherName}</span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-4 sm:inline-flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 sm:p-1 rounded-xl border border-slate-200 dark:border-slate-700 gap-0.5 sm:gap-1 shrink-0 w-[144px] sm:w-auto">
                      <button
                        type="button"
                        disabled={isLocked}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFocusedStudentId(student.studentId);
                          handleStatusChange(student.studentId, 'present');
                        }}
                        aria-label={`Mark ${student.studentName} Present`}
                        className={cn(
                          'min-h-[44px] w-full sm:w-auto sm:min-w-[44px] px-0.5 sm:px-3 py-1.5 sm:py-2 rounded-lg text-[11px] sm:text-xs font-bold transition-all active:scale-[0.98] inline-flex items-center justify-center gap-0.5 sm:gap-1',
                          isPresent
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white',
                          isLocked && 'opacity-75 cursor-not-allowed'
                        )}
                      >
                        <CheckCircle2 className="hidden sm:inline-block h-3.5 w-3.5 shrink-0" /> P
                      </button>
                      <button
                        type="button"
                        disabled={isLocked}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFocusedStudentId(student.studentId);
                          handleStatusChange(student.studentId, 'absent');
                        }}
                        aria-label={`Mark ${student.studentName} Absent`}
                        className={cn(
                          'min-h-[44px] w-full sm:w-auto sm:min-w-[44px] px-0.5 sm:px-3 py-1.5 sm:py-2 rounded-lg text-[11px] sm:text-xs font-bold transition-all active:scale-[0.98] inline-flex items-center justify-center gap-0.5 sm:gap-1',
                          isAbsent
                            ? 'bg-rose-600 text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white',
                          isLocked && 'opacity-75 cursor-not-allowed'
                        )}
                      >
                        <XCircle className="hidden sm:inline-block h-3.5 w-3.5 shrink-0" /> A
                      </button>
                      <button
                        type="button"
                        disabled={isLocked}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFocusedStudentId(student.studentId);
                          handleStatusChange(student.studentId, 'late');
                        }}
                        aria-label={`Mark ${student.studentName} Late`}
                        className={cn(
                          'min-h-[44px] w-full sm:w-auto sm:min-w-[44px] px-0.5 sm:px-3 py-1.5 sm:py-2 rounded-lg text-[11px] sm:text-xs font-bold transition-all active:scale-[0.98] inline-flex items-center justify-center gap-0.5 sm:gap-1',
                          isLate
                            ? 'bg-amber-500 text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white',
                          isLocked && 'opacity-75 cursor-not-allowed'
                        )}
                      >
                        <Clock className="hidden sm:inline-block h-3.5 w-3.5 shrink-0" /> L
                      </button>
                      <button
                        type="button"
                        disabled={isLocked}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFocusedStudentId(student.studentId);
                          handleStatusChange(student.studentId, 'leave');
                        }}
                        aria-label={`Mark ${student.studentName} Leave`}
                        className={cn(
                          'min-h-[44px] w-full sm:w-auto sm:min-w-[44px] px-0.5 sm:px-3 py-1.5 sm:py-2 rounded-lg text-[11px] sm:text-xs font-bold transition-all active:scale-[0.98] inline-flex items-center justify-center gap-0.5 sm:gap-1',
                          isLeave
                            ? 'bg-sky-600 text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white',
                          isLocked && 'opacity-75 cursor-not-allowed'
                        )}
                      >
                        LV
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <ReportTemplate
          title="Daily Classroom Attendance Register"
          subtitle={`${formattedClassLabel} • Session Date: ${new Date(`${date}T00:00:00`).toLocaleDateString()}`}
          docRef={`ATT-${selectedClassId.substring(0, 4).toUpperCase()}-${date.replace(/-/g, '')}`}
        >
          <div className="space-y-6 py-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 sm:gap-4 p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
              <div>
                <span className="text-slate-500">Enrolled:</span>{' '}
                <span className="font-bold">{currentClassStudents.length}</span>
              </div>
              <div>
                <span className="text-slate-500">Present:</span>{' '}
                <span className="font-bold text-emerald-700">{presentCount}</span>
              </div>
              <div>
                <span className="text-slate-500">Absent:</span>{' '}
                <span className="font-bold text-rose-700">{absentCount}</span>
              </div>
              <div>
                <span className="text-slate-500">Late:</span>{' '}
                <span className="font-bold text-amber-700">{lateCount}</span>
              </div>
              <div>
                <span className="text-slate-500">Leave:</span>{' '}
                <span className="font-bold text-sky-700">{leaveCount}</span>
              </div>
            </div>

            <div className="overflow-x-auto overscroll-x-contain">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 uppercase text-[10px]">
                    <th className="py-2 pr-2">#</th>
                    <th className="py-2 pr-2">Student Name</th>
                    <th className="py-2 pr-2">RegNo</th>
                    <th className="py-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {currentClassStudents.map((s, idx) => {
                    const u = students.find((st) => st.id === s.studentId);
                    return (
                      <tr key={s.studentId}>
                        <td className="py-2 pr-2 text-slate-400 font-mono">{idx + 1}</td>
                        <td className="py-2 pr-2 font-semibold text-slate-900">{s.studentName}</td>
                        <td className="py-2 pr-2 font-mono text-slate-500">
                          {s.regNo || u?.regNo || u?.schoolId || 'STU-ID'}
                        </td>
                        <td className="py-2 text-right">
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded text-[10px] font-bold uppercase',
                              s.status === 'present' && 'bg-emerald-50 text-emerald-700',
                              s.status === 'absent' && 'bg-rose-50 text-rose-700',
                              s.status === 'late' && 'bg-amber-50 text-amber-700',
                              s.status === 'leave' && 'bg-sky-50 text-sky-700'
                            )}
                          >
                            {s.status}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </ReportTemplate>
      )}

      {/* Sticky Bottom Action Bar while marking */}
      {viewMode === 'interactive' && !isLocked && currentClassStudents.length > 0 && (
        <div
          className={cn(
            'sticky lg:bottom-3 z-20 print:hidden',
            isKeyboardOpen
              ? 'bottom-2'
              : 'bottom-[calc(3.5625rem+env(safe-area-inset-bottom,0px))]'
          )}
        >
          <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200 dark:border-slate-700 rounded-2xl px-3.5 sm:px-4 py-3 shadow-lg flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 sm:gap-3">
            <div className="flex flex-wrap items-center justify-between sm:justify-start gap-2 text-xs">
              <span className="font-semibold text-slate-600 dark:text-slate-300">
                Live Roll Call:
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-bold">
                  P: {presentCount}
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 font-bold">
                  A: {absentCount}
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 font-bold">
                  L: {lateCount}
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800 font-bold">
                  LV: {leaveCount}
                </span>
              </div>
            </div>
            <Button
              type="button"
              onClick={handleOpenConfirmModal}
              disabled={isSaving}
              className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-semibold shadow-sm flex items-center justify-center gap-2"
            >
              <Send className="h-4 w-4 shrink-0" />
              {isSaving ? 'Submitting...' : 'Save & Lock Attendance'}
            </Button>
          </div>
        </div>
      )}

      {/* Confirmation AppModal before Locking Attendance */}
      <AppModal
        isOpen={isConfirmModalOpen}
        onClose={() => {
          if (!isSaving) setIsConfirmModalOpen(false);
        }}
        title="Confirm & Lock Attendance"
        subtitle="Review roll call summary before permanent submission to Principal"
        maxWidth="xl"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase">Class</p>
              <p className="font-bold text-slate-900 dark:text-white mt-0.5 break-words">{formattedClassLabel}</p>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase">Session Date</p>
              <p className="font-bold text-slate-900 dark:text-white font-mono mt-0.5">{date}</p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
              <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 uppercase">Present</p>
              <p className="text-lg font-extrabold text-emerald-700 dark:text-emerald-300 mt-0.5">{presentCount}</p>
            </div>
            <div className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800">
              <p className="text-[11px] font-semibold text-rose-700 dark:text-rose-400 uppercase">Absent</p>
              <p className="text-lg font-extrabold text-rose-700 dark:text-rose-300 mt-0.5">{absentCount}</p>
            </div>
            <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
              <p className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 uppercase">Late</p>
              <p className="text-lg font-extrabold text-amber-700 dark:text-amber-300 mt-0.5">{lateCount}</p>
            </div>
            <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800">
              <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-400 uppercase">Leave</p>
              <p className="text-lg font-extrabold text-sky-700 dark:text-sky-300 mt-0.5">{leaveCount}</p>
            </div>
          </div>

          {absentStudentsList.length > 0 ? (
            <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/20 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-rose-800 dark:text-rose-300">
                <span className="inline-flex items-center gap-2">
                  <BellRing className="h-4 w-4 shrink-0" />
                  Marked Absent ({absentStudentsList.length}) — Alerts send only after Principal approval:
                </span>
                <span className="text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                  Tap to quick-fix
                </span>
              </div>
              <ul className="divide-y divide-rose-200/70 dark:divide-rose-900/60 text-xs">
                {absentStudentsList.map((student) => (
                  <li key={student.studentId} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-slate-900 dark:text-white break-words">
                        {student.studentName}
                      </p>
                      <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                        {student.regNo || 'STU-ID'}
                      </p>
                    </div>
                    <div className="grid grid-cols-3 sm:flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => handleStatusChange(student.studentId, 'present')}
                        className="min-h-[38px] px-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[11px] font-bold active:scale-[0.98] transition-all"
                      >
                        Present
                      </button>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => handleStatusChange(student.studentId, 'late')}
                        className="min-h-[38px] px-2.5 rounded-lg bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 text-[11px] font-bold active:scale-[0.98] transition-all"
                      >
                        Late
                      </button>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => handleStatusChange(student.studentId, 'leave')}
                        className="min-h-[38px] px-2.5 rounded-lg bg-sky-50 hover:bg-sky-100 dark:bg-sky-950/60 dark:hover:bg-sky-900/60 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800 text-[11px] font-bold active:scale-[0.98] transition-all"
                      >
                        Leave
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/20 p-3.5 flex items-center gap-2.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              All {currentClassStudents.length} students are present/late/on leave. No parent absentee alerts will be sent.
            </div>
          )}

          <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/20 px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-emerald-800 dark:text-emerald-300">
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              Roster completeness verified
            </span>
            <span className="font-mono font-bold">
              {currentClassStudents.length}/{students.filter((s) => s.classId === selectedClassId).length} marked
            </span>
          </div>

          <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 flex items-start gap-2.5 text-xs">
            <Lock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <p className="text-amber-800 dark:text-amber-200">
              <span className="font-bold">Pre-Lock Notice:</span> Double-check all Absent students above (tap <span className="font-semibold">Present</span> or <span className="font-semibold">Late</span> to fix any mistake). Once locked for {date}, this register cannot be edited or resubmitted.
            </p>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isSaving}
              onClick={() => setIsConfirmModalOpen(false)}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isSaving}
              onClick={handleSubmitAttendance}
              className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <Lock className="h-3.5 w-3.5 shrink-0" />
              {isSaving ? 'Locking & Submitting...' : 'Confirm & Lock Attendance'}
            </Button>
          </div>
        </div>
      </AppModal>
      {/* Mark All Present Leave Preservation Confirmation */}
      <AppModal
        isOpen={isLeaveConfirmOpen}
        onClose={() => setIsLeaveConfirmOpen(false)}
        title="Preserve Existing Leave Entries?"
        subtitle={`${leaveEntriesCount} student${leaveEntriesCount === 1 ? ' is' : 's are'} currently marked on Leave (LV).`}
        maxWidth="md"
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 text-xs text-sky-900 dark:text-sky-200 leading-relaxed">
            Would you like to preserve approved <strong>Leave (LV)</strong> entries while marking all other students Present, or overwrite everyone as Present?
          </div>
          <div className="flex flex-col gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              onClick={() => applyMarkAllPresent(true)}
              className="min-h-[44px] w-full px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
            >
              Keep Leave ({leaveEntriesCount}) &amp; Mark Others Present
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => applyMarkAllPresent(false)}
              className="min-h-[44px] w-full px-4 rounded-xl border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-xs font-semibold"
            >
              Overwrite All to Present
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setIsLeaveConfirmOpen(false)}
              className="min-h-[44px] w-full px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
          </div>
        </div>
      </AppModal>
      {qrScannerModal}
      <AttendanceClosedDialog
        isOpen={isClosedDialogOpen}
        onClose={() => setIsClosedDialogOpen(false)}
        windowState={windowState}
      />
    </div>
  );
}
