import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import jsQR from 'jsqr';
import { AuthContext } from '@/contexts/AuthContext/AuthContext';
import { AttendanceRecord, Class, StudentAttendance, User } from '@/types';
import { AppModal } from '@/components/common/AppModal';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { isActiveEnrolledStudent, todayLocalYmd } from '@/lib/teacher/teacherScope';
import {
  applyQrAttendanceScan,
  ApplyQrAttendanceScanResult,
  ATTENDANCE_CLOSED_MESSAGE,
  ATTENDANCE_WINDOW_END_LABEL,
  ATTENDANCE_WINDOW_START_LABEL,
  extractRegNoFromQrPayload,
  finalizeQrAttendanceRegisters,
  getAttendanceWindowState,
  QrScanActor,
  revertQrAttendanceScan,
} from '@/lib/attendance/qrAttendanceEngine';
import { AttendanceClosedDialog } from '@/components/attendance/AttendanceClosedDialog';
import { printWholeSchoolDailyAttendanceReport } from '@/lib/pdf/schoolDailyAttendanceReport';
import {
  getStoredScannerSoundMode,
  playDuplicateFeedback,
  playSuccessChime,
  playWarningFeedback,
  playWelcomeFeedback,
  ScannerSoundMode,
  setStoredScannerSoundMode,
  stopScannerSpeech,
  testScannerWelcomeVoice,
  unlockScannerAudio,
} from '@/lib/attendance/scannerAudio';
import {
  AlertTriangle,
  Bell,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  FileText,
  Flashlight,
  FlashlightOff,
  Keyboard,
  Lock,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SwitchCamera,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toast } from 'sonner';

interface NativeDetectedBarcode {
  rawValue?: string;
}

interface NativeBarcodeDetector {
  detect: (source: ImageBitmapSource) => Promise<NativeDetectedBarcode[]>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

interface ScannedRosterItem extends StudentAttendance {
  classId: string;
  classLabel: string;
  isLocked: boolean;
  scannedOrder: number;
}

export interface QrAttendanceScannerModalProps {
  isOpen: boolean;
  onClose?: () => void;
  classes: Class[];
  students: User[];
  attendanceRecords: AttendanceRecord[];
  actor: QrScanActor;
  allowedClassIds?: string[];
  targetClassId?: string;
  date?: string;
  onAttendanceUpdated?: () => void | Promise<void>;
  embedded?: boolean;
  title?: string;
  subtitle?: string;
}

const DUPLICATE_COOLDOWN_MS = 3000;
const FRAME_INTERVAL_MS = 90; // ~11 fps
const NOTIFY_PARENT_PREF_KEY = 'bls_qr_notify_parent_on_arrival';

function formatLocalTimeLabel(now: Date = new Date()): string {
  return now.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function readNotifyParentPref(): boolean {
  if (typeof localStorage === 'undefined') return true;
  try {
    const saved = localStorage.getItem(NOTIFY_PARENT_PREF_KEY);
    // Default ON so gate arrival alerts are never missed; operator can still explicitly toggle OFF.
    return saved === null ? true : saved === 'true';
  } catch {
    return true;
  }
}

function detectCoarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

interface QueuedScanItem {
  rawCode: string;
  source: 'qr' | 'usb';
  normalizedKey: string;
}

function stopMediaStreamTracks(stream: MediaStream | null) {
  if (!stream) return;
  stream.getTracks().forEach((track) => {
    if (track.kind === 'video' && typeof track.applyConstraints === 'function') {
      try {
        const caps =
          typeof track.getCapabilities === 'function'
            ? (track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean })
            : null;
        if (caps?.torch) {
          void track
            .applyConstraints({
              advanced: [{ torch: false } as MediaTrackConstraintSet],
            })
            .catch(() => {});
        }
      } catch {
        /* ignore torch reset errors */
      }
    }
    try {
      track.stop();
    } catch {
      /* ignore track stop errors */
    }
  });
}

export function QrAttendanceScannerModal({
  isOpen,
  onClose,
  classes,
  students,
  attendanceRecords,
  actor,
  allowedClassIds,
  targetClassId,
  date,
  onAttendanceUpdated,
  embedded = false,
  title = 'QR Attendance Scanner',
  subtitle = 'Scan student ID via camera or USB scanner',
}: QrAttendanceScannerModalProps) {
  const navigate = useNavigate();
  const authCtx = useContext(AuthContext);
  const activeTenant = authCtx?.activeTenant || null;
  const effectiveDate = date || todayLocalYmd();
  const isActivePanel = isOpen;

  const normalizedActorRole = String(actor.role || '').trim().toLowerCase();
  const canViewDailyReport =
    normalizedActorRole === 'principal' ||
    normalizedActorRole === 'vice_principal' ||
    normalizedActorRole === 'admin';
  const dailyReportPath =
    normalizedActorRole === 'vice_principal'
      ? '/vice_principal/attendance'
      : normalizedActorRole === 'principal'
        ? '/principal/attendance'
        : undefined;

  const handleViewDailyReport = useCallback(() => {
    if (dailyReportPath) {
      onClose?.();
      navigate(dailyReportPath);
      return;
    }
    if (normalizedActorRole === 'admin') {
      // Admin has no /admin/attendance route in src/App.tsx (and /principal/attendance
      // redirects admin to /admin/dashboard), so open the real A4 Daily Attendance Report directly.
      const res = printWholeSchoolDailyAttendanceReport({
        schoolName: activeTenant?.schoolName?.trim() || 'BLS School',
        schoolLogoUrl: activeTenant?.logoUrl?.trim() || undefined,
        date: effectiveDate,
        classes,
        students,
        attendanceRecords,
        printedByName: actor.name,
        printedByRole: actor.role,
      });
      if (res.method === 'download') {
        toast.info(
          'Downloaded Daily A4 Attendance Report HTML (open to print). Absent parent WhatsApp/SMS actions are on Principal / Vice Principal Attendance.'
        );
      } else if (res.ok) {
        toast.success(
          'Opened Daily A4 Attendance Report. For absent parent WhatsApp/SMS actions, open Principal or Vice Principal Attendance.'
        );
      } else {
        toast.error('Unable to open or download Daily A4 Attendance Report on this device.');
      }
    }
  }, [
    dailyReportPath,
    normalizedActorRole,
    onClose,
    navigate,
    activeTenant?.schoolName,
    activeTenant?.logoUrl,
    effectiveDate,
    classes,
    students,
    attendanceRecords,
    actor.name,
    actor.role,
  ]);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraActive, setCameraActive] = useState(true);
  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'active' | 'error'>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scannerEngineLabel, setScannerEngineLabel] = useState<'BarcodeDetector' | 'jsQR'>('jsQR');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  const [soundMode, setSoundMode] = useState<ScannerSoundMode>(getStoredScannerSoundMode);
  const [notifyParentOnArrival, setNotifyParentOnArrival] = useState<boolean>(readNotifyParentPref);
  const [windowState, setWindowState] = useState(() => getAttendanceWindowState());
  const [localTimeLabel, setLocalTimeLabel] = useState(() => formatLocalTimeLabel());
  const [closedDialogOpen, setClosedDialogOpen] = useState(false);
  const [isCoarsePointer, setIsCoarsePointer] = useState<boolean>(detectCoarsePointer);
  const [mobilePanel, setMobilePanel] = useState<'scanner' | 'roster'>('scanner');
  const [manualInput, setManualInput] = useState('');
  const [rosterSearch, setRosterSearch] = useState('');
  const [isProcessingScan, setIsProcessingScan] = useState(false);
  const [lastFeedback, setLastFeedback] = useState<{
    tone: 'success' | 'info' | 'warning' | 'error';
    headline: string;
    detail: string;
    code?: string;
  } | null>(null);

  const [scanSequenceMap, setScanSequenceMap] = useState<Record<string, number>>({});
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [confirmLockOpen, setConfirmLockOpen] = useState(false);
  const [sendAbsenteeAlerts, setSendAbsenteeAlerts] = useState(true);
  const [isLocking, setIsLocking] = useState(false);
  const [lockTargetClassId, setLockTargetClassId] = useState<string>(targetClassId || 'all_started');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameAtRef = useRef<number>(0);
  const isDecodingRef = useRef<boolean>(false);
  const detectorRef = useRef<NativeBarcodeDetector | null>(null);
  const cooldownMapRef = useRef<Map<string, number>>(new Map());
  const scanCounterRef = useRef<number>(0);
  const scanQueueRef = useRef<QueuedScanItem[]>([]);
  const isDrainingQueueRef = useRef<boolean>(false);
  const activeProcessingKeyRef = useRef<string | null>(null);
  const latestAttendanceRef = useRef<AttendanceRecord[]>(attendanceRecords);
  const cameraSessionIdRef = useRef<number>(0);
  const trackEndedCleanupRef = useRef<(() => void) | null>(null);
  const jsQrFrameCounterRef = useRef<number>(0);
  const confirmLockOpenRef = useRef<boolean>(confirmLockOpen);
  const closedDialogOpenRef = useRef<boolean>(closedDialogOpen);
  const soundModeRef = useRef<ScannerSoundMode>(soundMode);
  const usbInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    latestAttendanceRef.current = attendanceRecords;
  }, [attendanceRecords]);

  useEffect(() => {
    confirmLockOpenRef.current = confirmLockOpen;
  }, [confirmLockOpen]);

  useEffect(() => {
    closedDialogOpenRef.current = closedDialogOpen;
  }, [closedDialogOpen]);

  useEffect(() => {
    soundModeRef.current = soundMode;
  }, [soundMode]);

  useEffect(() => {
    setLockTargetClassId(targetClassId || 'all_started');
  }, [targetClassId]);

  useEffect(() => {
    if (isActivePanel) {
      setSoundMode(getStoredScannerSoundMode());
      setNotifyParentOnArrival(readNotifyParentPref());
      setWindowState(getAttendanceWindowState());
      setLocalTimeLabel(formatLocalTimeLabel());
      unlockScannerAudio();
    } else {
      stopScannerSpeech();
    }
  }, [isActivePanel]);

  useEffect(() => {
    if (!isActivePanel) return;
    const timer = setInterval(() => {
      setWindowState(getAttendanceWindowState());
      setLocalTimeLabel(formatLocalTimeLabel());
    }, 15000);
    return () => clearInterval(timer);
  }, [isActivePanel]);

  useEffect(() => {
    return () => {
      stopScannerSpeech();
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(pointer: coarse)');
    const update = () => setIsCoarsePointer(mq.matches);
    update();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', update);
      return () => mq.removeEventListener('change', update);
    }
    return undefined;
  }, []);

  const handleToggleNotifyParent = (checked: boolean) => {
    unlockScannerAudio();
    setNotifyParentOnArrival(checked);
    try {
      localStorage.setItem(NOTIFY_PARENT_PREF_KEY, String(checked));
    } catch {
      /* ignore */
    }
  };

  const handleChangeSoundMode = (nextMode: ScannerSoundMode) => {
    unlockScannerAudio();
    soundModeRef.current = nextMode;
    setSoundMode(nextMode);
    setStoredScannerSoundMode(nextMode);
    if (nextMode === 'mute') {
      stopScannerSpeech();
    }
  };

  const stopCameraStream = useCallback(() => {
    cameraSessionIdRef.current += 1;
    if (trackEndedCleanupRef.current) {
      trackEndedCleanupRef.current();
      trackEndedCleanupRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      stopMediaStreamTracks(streamRef.current);
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
    isDecodingRef.current = false;
  }, []);

  const effectiveAllowedClassIds = useMemo<string[] | undefined>(() => {
    if (targetClassId && allowedClassIds) {
      const allowed = new Set(allowedClassIds);
      return allowed.has(targetClassId) ? [targetClassId] : [];
    }
    if (targetClassId) return [targetClassId];
    return allowedClassIds;
  }, [targetClassId, allowedClassIds]);

  const scopedClasses = useMemo(() => {
    if (!effectiveAllowedClassIds) return classes;
    const allowed = new Set(effectiveAllowedClassIds);
    return classes.filter((c) => allowed.has(c.id));
  }, [classes, effectiveAllowedClassIds]);

  const classMap = useMemo(() => {
    const map = new Map<string, Class>();
    classes.forEach((c) => map.set(c.id, c));
    return map;
  }, [classes]);

  const todayRecordsInScope = useMemo(() => {
    const allowedSet = effectiveAllowedClassIds ? new Set(effectiveAllowedClassIds) : null;
    return attendanceRecords.filter(
      (rec) =>
        rec.date === effectiveDate &&
        (!allowedSet || allowedSet.has(rec.classId)) &&
        (!targetClassId || rec.classId === targetClassId)
    );
  }, [attendanceRecords, effectiveDate, effectiveAllowedClassIds, targetClassId]);

  const scannedRoster = useMemo<ScannedRosterItem[]>(() => {
    const items: ScannedRosterItem[] = [];
    todayRecordsInScope.forEach((rec) => {
      const cls = classMap.get(rec.classId);
      const classLabel = cls
        ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}`
        : rec.className || 'Class';
      const locked = rec.isLocked !== false;

      (rec.records || []).forEach((entry) => {
        if (entry.status !== 'present') return;
        items.push({
          ...entry,
          classId: rec.classId,
          classLabel,
          isLocked: locked,
          scannedOrder: scanSequenceMap[entry.studentId] || 0,
        });
      });
    });

    items.sort((a, b) => {
      if (b.scannedOrder !== a.scannedOrder) return b.scannedOrder - a.scannedOrder;
      if (a.scanMethod === 'qr' && b.scanMethod !== 'qr') return -1;
      if (b.scanMethod === 'qr' && a.scanMethod !== 'qr') return 1;
      return a.studentName.localeCompare(b.studentName);
    });
    return items;
  }, [todayRecordsInScope, classMap, scanSequenceMap]);

  const totalScopeStudentsCount = useMemo(() => {
    const activeStudents = students.filter(isActiveEnrolledStudent);
    if (effectiveAllowedClassIds) {
      const allowed = new Set(effectiveAllowedClassIds);
      return activeStudents.filter((s) => allowed.has(s.classId)).length;
    }
    return activeStudents.length;
  }, [students, effectiveAllowedClassIds]);

  const qrScannedCount = useMemo(
    () => scannedRoster.filter((s) => s.scanMethod === 'qr' || s.scanMethod === 'usb').length,
    [scannedRoster]
  );

  const filteredScannedRoster = useMemo(() => {
    if (!rosterSearch.trim()) return scannedRoster;
    return smartSearchFilter(scannedRoster, rosterSearch, (item) => [
      { value: item.studentName, weight: 1.35 },
      { value: item.regNo, weight: 1.45, isId: true },
      { value: item.classLabel, weight: 1.1 },
      { value: item.scanMethod, weight: 0.8 },
    ]);
  }, [scannedRoster, rosterSearch]);

  const activeStudentsByClassCount = useMemo(() => {
    const map = new Map<string, number>();
    students.forEach((s) => {
      if (!isActiveEnrolledStudent(s) || !s.classId) return;
      map.set(s.classId, (map.get(s.classId) || 0) + 1);
    });
    return map;
  }, [students]);

  const startedUnlockedIds = useMemo(
    () =>
      new Set(
        todayRecordsInScope
          .filter(
            (r) =>
              r.isLocked === false &&
              Array.isArray(r.records) &&
              r.records.length > 0
          )
          .map((r) => r.classId)
      ),
    [todayRecordsInScope]
  );

  const lockedClassIds = useMemo(
    () =>
      new Set(
        todayRecordsInScope.filter((r) => r.isLocked !== false).map((r) => r.classId)
      ),
    [todayRecordsInScope]
  );

  const lockableClasses = useMemo(() => {
    if (targetClassId) {
      if (effectiveAllowedClassIds && !effectiveAllowedClassIds.includes(targetClassId)) {
        return [];
      }
      if (lockedClassIds.has(targetClassId)) return [];
      if ((activeStudentsByClassCount.get(targetClassId) || 0) === 0) return [];
      const cls = classMap.get(targetClassId);
      return cls ? [cls] : [];
    }

    // Include unlocked classes with >= 1 active enrolled student
    return scopedClasses.filter(
      (cls) =>
        !lockedClassIds.has(cls.id) &&
        (activeStudentsByClassCount.get(cls.id) || 0) > 0
    );
  }, [
    targetClassId,
    effectiveAllowedClassIds,
    lockedClassIds,
    classMap,
    scopedClasses,
    activeStudentsByClassCount,
  ]);

  const startedUnlockedClasses = useMemo(
    () => lockableClasses.filter((c) => startedUnlockedIds.has(c.id)),
    [lockableClasses, startedUnlockedIds]
  );

  useEffect(() => {
    if (targetClassId) return;
    const lockableSet = new Set(lockableClasses.map((c) => c.id));
    if (
      lockTargetClassId !== 'all_started' &&
      lockTargetClassId !== 'all_active' &&
      !lockableSet.has(lockTargetClassId)
    ) {
      setLockTargetClassId(startedUnlockedClasses.length > 0 ? 'all_started' : '');
    } else if (lockTargetClassId === 'all_started' && startedUnlockedClasses.length === 0) {
      setLockTargetClassId('');
    }
  }, [targetClassId, lockableClasses, startedUnlockedClasses.length, lockTargetClassId]);

  const lockSummary = useMemo(() => {
    const lockableIds = new Set(lockableClasses.map((c) => c.id));
    let targetIds: string[];
    if (lockTargetClassId === 'all_started') {
      targetIds = startedUnlockedClasses.map((c) => c.id);
    } else if (lockTargetClassId === 'all_active') {
      targetIds = lockableClasses.map((c) => c.id);
    } else if (lockTargetClassId && lockableIds.has(lockTargetClassId)) {
      targetIds = [lockTargetClassId];
    } else {
      targetIds = [];
    }

    const activeStudents = students.filter(isActiveEnrolledStudent);
    let enrolled = 0;
    let present = 0;
    let late = 0;
    let leave = 0;

    targetIds.forEach((cid) => {
      const clsStudents = activeStudents.filter((s) => s.classId === cid);
      enrolled += clsStudents.length;
      const rec = todayRecordsInScope.find((r) => r.classId === cid);
      const presentIds = new Set(
        (rec?.records || []).filter((r) => r.status === 'present').map((r) => r.studentId)
      );
      const lateIds = new Set(
        (rec?.records || []).filter((r) => r.status === 'late').map((r) => r.studentId)
      );
      const leaveIds = new Set(
        (rec?.records || []).filter((r) => r.status === 'leave').map((r) => r.studentId)
      );
      clsStudents.forEach((stu) => {
        if (presentIds.has(stu.id)) present += 1;
        else if (lateIds.has(stu.id)) late += 1;
        else if (leaveIds.has(stu.id)) leave += 1;
      });
    });

    return {
      targetIds,
      enrolled,
      present,
      late,
      leave,
      remainingAbsent: Math.max(0, enrolled - present - late - leave),
    };
  }, [lockTargetClassId, lockableClasses, startedUnlockedClasses, students, todayRecordsInScope]);

  useEffect(() => {
    if (confirmLockOpen && lockSummary.targetIds.length === 0) {
      setConfirmLockOpen(false);
    }
  }, [confirmLockOpen, lockSummary.targetIds.length]);

  const scanContextRef = useRef({
    classes,
    students,
    actor,
    effectiveAllowedClassIds,
    effectiveDate,
    notifyParentOnArrival,
    onAttendanceUpdated,
  });
  useEffect(() => {
    scanContextRef.current = {
      classes,
      students,
      actor,
      effectiveAllowedClassIds,
      effectiveDate,
      notifyParentOnArrival,
      onAttendanceUpdated,
    };
  }, [
    classes,
    students,
    actor,
    effectiveAllowedClassIds,
    effectiveDate,
    notifyParentOnArrival,
    onAttendanceUpdated,
  ]);

  const processSingleScan = useCallback(async (item: QueuedScanItem) => {
    const { rawCode, source, normalizedKey } = item;
    const currentWindow = getAttendanceWindowState();
    setWindowState(currentWindow);
    if (!currentWindow.isOpen) {
      playWarningFeedback(soundModeRef.current);
      setLastFeedback({
        tone: 'warning',
        headline: 'Attendance Closed',
        detail: ATTENDANCE_CLOSED_MESSAGE,
        code: normalizedKey,
      });
      setClosedDialogOpen(true);
      return;
    }

    const now = Date.now();
    const lastAt = cooldownMapRef.current.get(normalizedKey) || 0;
    if (now - lastAt < DUPLICATE_COOLDOWN_MS) {
      if (source === 'usb') {
        setLastFeedback({
          tone: 'info',
          headline: `Cooldown (3s): ${normalizedKey}`,
          detail: 'Already scanned via USB/manual entry just now — wait 3 seconds before re-scanning.',
          code: normalizedKey,
        });
      }
      return;
    }

    const ctx = scanContextRef.current;
    try {
      const result: ApplyQrAttendanceScanResult = await applyQrAttendanceScan({
        rawCode,
        classList: ctx.classes,
        students: ctx.students,
        existingAttendance: latestAttendanceRef.current,
        actor: ctx.actor,
        allowedClassIds: ctx.effectiveAllowedClassIds,
        date: ctx.effectiveDate,
        autoCreateMissingRecord: true,
        scanMethod: source,
        notifyParentOnArrival: ctx.notifyParentOnArrival,
      });

      if (result.attendanceRecord) {
        const updatedRec = result.attendanceRecord;
        const prev = latestAttendanceRef.current;
        const exists = prev.some(
          (r) =>
            r.id === updatedRec.id ||
            (r.classId === updatedRec.classId && r.date === updatedRec.date)
        );
        latestAttendanceRef.current = exists
          ? prev.map((r) =>
              r.id === updatedRec.id ||
              (r.classId === updatedRec.classId && r.date === updatedRec.date)
                ? updatedRec
                : r
            )
          : [...prev, updatedRec];
      }

      if (
        result.status === 'marked' ||
        result.status === 'already_marked' ||
        result.status === 'register_locked'
      ) {
        const stamp = Date.now();
        cooldownMapRef.current.set(normalizedKey, stamp);
        if (result.normalizedCode) {
          cooldownMapRef.current.set(result.normalizedCode, stamp);
        }
      }

      const activeSoundMode = soundModeRef.current;

      if (result.status === 'marked' && result.student) {
        scanCounterRef.current += 1;
        const seq = scanCounterRef.current;
        setScanSequenceMap((prev) => ({
          ...prev,
          [result.student!.id]: seq,
        }));
        playWelcomeFeedback(result.student.name, activeSoundMode);
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          try {
            navigator.vibrate(80);
          } catch {
            /* ignore */
          }
        }
        setLastFeedback({
          tone: 'success',
          headline: `Welcome ${result.student.name}`,
          detail: `${result.studentClass ? `${result.studentClass.name}${result.studentClass.section ? ` (${result.studentClass.section})` : ''}` : 'Class'} • ${result.checkInTime || 'Marked'}${result.notifiedParent ? ' • Parent Notified' : ''}`,
          code: result.student.regNo || result.student.schoolId,
        });
        void Promise.resolve(ctx.onAttendanceUpdated?.()).catch(() => {});
      } else if (result.status === 'already_marked' && result.student) {
        playDuplicateFeedback(activeSoundMode);
        setLastFeedback({
          tone: 'info',
          headline: `Already Marked Present: ${result.student.name}`,
          detail: result.checkInTime
            ? `Checked in today at ${result.checkInTime}`
            : 'Already marked Present in today’s register.',
          code: result.student.regNo || result.student.schoolId,
        });
      } else if (result.status === 'class_not_allowed') {
        playWarningFeedback(activeSoundMode);
        setLastFeedback({
          tone: 'warning',
          headline: 'Outside Assigned Scope',
          detail: result.message,
          code: result.normalizedCode,
        });
      } else if (result.status === 'inactive_student') {
        playWarningFeedback(activeSoundMode);
        setLastFeedback({
          tone: 'warning',
          headline: 'Inactive / Archived Student',
          detail: result.message,
          code: result.normalizedCode,
        });
      } else if (result.status === 'outside_window') {
        setWindowState(getAttendanceWindowState());
        playWarningFeedback(activeSoundMode);
        setLastFeedback({
          tone: 'warning',
          headline: 'Attendance Closed',
          detail: result.message || ATTENDANCE_CLOSED_MESSAGE,
          code: result.normalizedCode,
        });
        setClosedDialogOpen(true);
        return;
      } else if (result.status === 'register_locked') {
        playWarningFeedback(activeSoundMode);
        setLastFeedback({
          tone: 'warning',
          headline: 'Register Already Locked',
          detail: result.message,
          code: result.normalizedCode,
        });
      } else {
        playWarningFeedback(activeSoundMode);
        setLastFeedback({
          tone: 'error',
          headline: 'Student Not Found',
          detail: result.message,
          code: result.normalizedCode,
        });
      }
    } catch (err) {
      playWarningFeedback(soundModeRef.current);
      const msg = err instanceof Error ? err.message : 'Failed to record QR attendance.';
      setLastFeedback({
        tone: 'error',
        headline: 'Scan Error',
        detail: msg,
      });
      toast.error(msg);
    }
  }, []);

  const drainScanQueue = useCallback(async () => {
    if (isDrainingQueueRef.current) return;
    isDrainingQueueRef.current = true;
    setIsProcessingScan(true);
    try {
      while (scanQueueRef.current.length > 0) {
        const nextItem = scanQueueRef.current.shift();
        if (!nextItem) continue;
        activeProcessingKeyRef.current = nextItem.normalizedKey;
        await processSingleScan(nextItem);
        activeProcessingKeyRef.current = null;
      }
    } finally {
      activeProcessingKeyRef.current = null;
      isDrainingQueueRef.current = false;
      setIsProcessingScan(false);
    }
  }, [processSingleScan]);

  const handleScanPayload = useCallback(
    (rawCode: string, source: 'qr' | 'usb'): boolean => {
      const trimmed = rawCode.trim();
      if (!trimmed) return false;

      const currentWindow = getAttendanceWindowState();
      setWindowState(currentWindow);
      if (!currentWindow.isOpen) {
        const closedKey = extractRegNoFromQrPayload(trimmed) || trimmed.toUpperCase();
        playWarningFeedback(soundModeRef.current);
        setLastFeedback({
          tone: 'warning',
          headline: 'Attendance Closed',
          detail: ATTENDANCE_CLOSED_MESSAGE,
          code: closedKey,
        });
        setClosedDialogOpen(true);
        return false;
      }

      const normalizedKey = extractRegNoFromQrPayload(trimmed) || trimmed.toUpperCase();
      const now = Date.now();
      const lastAt = cooldownMapRef.current.get(normalizedKey) || 0;

      if (now - lastAt < DUPLICATE_COOLDOWN_MS) {
        if (source === 'usb') {
          setLastFeedback({
            tone: 'info',
            headline: `Cooldown (3s): ${normalizedKey}`,
            detail:
              'Already scanned via USB/manual entry just now — wait 3 seconds before re-scanning.',
            code: normalizedKey,
          });
        }
        return false;
      }

      if (
        activeProcessingKeyRef.current === normalizedKey ||
        scanQueueRef.current.some((q) => q.normalizedKey === normalizedKey)
      ) {
        return false;
      }

      scanQueueRef.current.push({ rawCode: trimmed, source, normalizedKey });
      void drainScanQueue();
      return true;
    },
    [drainScanQueue]
  );

  // Keep latest scan handler in ref for requestAnimationFrame loop without restarting camera
  const handleScanPayloadRef = useRef(handleScanPayload);
  useEffect(() => {
    handleScanPayloadRef.current = handleScanPayload;
  }, [handleScanPayload]);

  // Scoped USB Wedge keyboard capture on desktop when focus isn't inside another input
  useEffect(() => {
    if (!isActivePanel || isCoarsePointer || confirmLockOpen || closedDialogOpen) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length !== 1) return;

      const active = document.activeElement as HTMLElement | null;
      if (active) {
        if (active === usbInputRef.current) return;
        const tag = active.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          active.isContentEditable
        ) {
          return;
        }
        if ((tag === 'BUTTON' || tag === 'A') && e.key === ' ') {
          return;
        }
      }

      if (usbInputRef.current) {
        e.preventDefault();
        usbInputRef.current.focus();
        setManualInput((prev) => prev + e.key);
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [isActivePanel, isCoarsePointer, confirmLockOpen, closedDialogOpen]);

  const startCameraAndScanner = useCallback(async () => {
    stopCameraStream();
    const sessionId = ++cameraSessionIdRef.current;

    if (!isActivePanel || !cameraActive) {
      setCameraState('idle');
      return;
    }

    unlockScannerAudio();

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraState('error');
      setCameraError(
        'Camera access is unavailable in this browser/context. Use the USB 2D Scanner / Quick RegNo box below.'
      );
      return;
    }

    setCameraState('starting');
    setCameraError(null);

    try {
      // Detect native BarcodeDetector support for qr_code
      let nativeDetector: NativeBarcodeDetector | null = null;
      if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
        const Ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor })
          .BarcodeDetector;
        if (Ctor) {
          try {
            const formats = Ctor.getSupportedFormats
              ? await Ctor.getSupportedFormats()
              : ['qr_code'];
            if (sessionId !== cameraSessionIdRef.current) return;
            if (formats.includes('qr_code')) {
              nativeDetector = new Ctor({ formats: ['qr_code'] });
            }
          } catch {
            nativeDetector = null;
          }
        }
      }
      if (sessionId !== cameraSessionIdRef.current) return;
      detectorRef.current = nativeDetector;
      setScannerEngineLabel(nativeDetector ? 'BarcodeDetector' : 'jsQR');

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch (primaryErr) {
        const errName = primaryErr instanceof Error ? primaryErr.name : '';
        if (errName === 'OverconstrainedError' || errName === 'NotReadableError') {
          if (sessionId !== cameraSessionIdRef.current) return;
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: facingMode } },
            audio: false,
          });
        } else {
          throw primaryErr;
        }
      }

      if (sessionId !== cameraSessionIdRef.current) {
        stopMediaStreamTracks(stream);
        return;
      }

      streamRef.current = stream;
      const videoEl = videoRef.current;
      if (!videoEl) {
        stopCameraStream();
        return;
      }

      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        const handleTrackEnded = () => {
          if (sessionId !== cameraSessionIdRef.current) return;
          stopCameraStream();
          setCameraState('error');
          setCameraError(
            'Camera stream ended unexpectedly. Tap Retry Camera to resume scanning.'
          );
        };
        videoTrack.addEventListener('ended', handleTrackEnded);
        trackEndedCleanupRef.current = () => {
          videoTrack.removeEventListener('ended', handleTrackEnded);
        };
      }

      videoEl.srcObject = stream;
      await videoEl.play().catch(() => {});
      if (sessionId !== cameraSessionIdRef.current) {
        stopCameraStream();
        return;
      }

      if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
        try {
          const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & {
            torch?: boolean;
            focusMode?: string[];
          };
          setTorchSupported(Boolean(caps?.torch));
          if (
            Array.isArray(caps?.focusMode) &&
            caps.focusMode.includes('continuous') &&
            typeof videoTrack.applyConstraints === 'function'
          ) {
            await videoTrack
              .applyConstraints({
                advanced: [{ focusMode: 'continuous' } as unknown as MediaTrackConstraintSet],
              })
              .catch(() => {});
            if (sessionId !== cameraSessionIdRef.current) {
              stopCameraStream();
              return;
            }
          }
        } catch {
          setTorchSupported(false);
        }
      }

      if (sessionId !== cameraSessionIdRef.current) {
        stopCameraStream();
        return;
      }
      setCameraState('active');
      jsQrFrameCounterRef.current = 0;

      const tick = (timestamp: number) => {
        if (sessionId !== cameraSessionIdRef.current || !streamRef.current || !videoRef.current) {
          return;
        }

        if (
          !confirmLockOpenRef.current &&
          !closedDialogOpenRef.current &&
          timestamp - lastFrameAtRef.current >= FRAME_INTERVAL_MS &&
          !isDecodingRef.current &&
          videoRef.current.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
          videoRef.current.videoWidth > 0 &&
          videoRef.current.videoHeight > 0
        ) {
          lastFrameAtRef.current = timestamp;
          isDecodingRef.current = true;

          const v = videoRef.current;
          const detector = detectorRef.current;

          if (detector) {
            detector
              .detect(v)
              .then((barcodes) => {
                if (
                  confirmLockOpenRef.current ||
                  closedDialogOpenRef.current ||
                  sessionId !== cameraSessionIdRef.current
                ) {
                  return;
                }
                if (barcodes && barcodes.length > 0) {
                  for (const barcode of barcodes) {
                    const raw = barcode?.rawValue?.trim();
                    if (raw) {
                      handleScanPayloadRef.current(raw, 'qr');
                    }
                  }
                }
              })
              .catch(() => {
                // Fallback automatically to jsQR if native detector throws on frame
                detectorRef.current = null;
                setScannerEngineLabel('jsQR');
              })
              .finally(() => {
                isDecodingRef.current = false;
              });
          } else {
            try {
              const canvas = canvasRef.current;
              if (canvas) {
                const vw = v.videoWidth;
                const vh = v.videoHeight;
                const frameIdx = (jsQrFrameCounterRef.current += 1);
                const cropSide = Math.max(1, Math.round(Math.min(vw, vh) * 0.72));
                const sx = Math.max(0, Math.round((vw - cropSide) / 2));
                const sy = Math.max(0, Math.round((vh - cropSide) / 2));
                const roiTarget = Math.min(680, cropSide);

                if (canvas.width !== roiTarget) canvas.width = roiTarget;
                if (canvas.height !== roiTarget) canvas.height = roiTarget;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (ctx) {
                  ctx.drawImage(v, sx, sy, cropSide, cropSide, 0, 0, roiTarget, roiTarget);
                  const roiImageData = ctx.getImageData(0, 0, roiTarget, roiTarget);
                  let decoded = jsQR(roiImageData.data, roiTarget, roiTarget, {
                    inversionAttempts: 'dontInvert',
                  });

                  // Every 3rd frame run 960px full-frame fallback with attemptBoth
                  if (!decoded?.data?.trim() && frameIdx % 3 === 0) {
                    const scale = Math.min(1, 960 / Math.max(vw, vh));
                    const fw = Math.max(1, Math.round(vw * scale));
                    const fh = Math.max(1, Math.round(vh * scale));
                    if (canvas.width !== fw) canvas.width = fw;
                    if (canvas.height !== fh) canvas.height = fh;
                    ctx.drawImage(v, 0, 0, fw, fh);
                    const fullImageData = ctx.getImageData(0, 0, fw, fh);
                    decoded = jsQR(fullImageData.data, fw, fh, {
                      inversionAttempts: 'attemptBoth',
                    });
                  }

                  if (decoded?.data?.trim()) {
                    handleScanPayloadRef.current(decoded.data, 'qr');
                  }
                }
              }
            } catch {
              /* ignore single frame error */
            } finally {
              isDecodingRef.current = false;
            }
          }
        }

        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      if (sessionId !== cameraSessionIdRef.current) return;
      stopCameraStream();
      setCameraState('error');
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setCameraError(
          'Camera permission denied. Allow camera access in Android/Browser settings and tap Retry, or scan via USB 2D Barcode Gun below.'
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setCameraError(
          'No camera detected on this device. Plug in a USB 2D Barcode Scanner or type Student RegNo below.'
        );
      } else {
        setCameraError(
          'Could not start camera preview. You can retry camera or use the USB 2D Scanner / Quick RegNo input below.'
        );
      }
    }
  }, [isActivePanel, cameraActive, facingMode, stopCameraStream]);

  useEffect(() => {
    if (isActivePanel && cameraActive) {
      void startCameraAndScanner();
    } else {
      stopCameraStream();
      setCameraState('idle');
    }
    return () => {
      stopCameraStream();
    };
  }, [isActivePanel, cameraActive, facingMode, startCameraAndScanner, stopCameraStream]);

  const handleToggleTorch = async () => {
    unlockScannerAudio();
    const stream = streamRef.current;
    if (!stream) return;
    const [track] = stream.getVideoTracks();
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      toast.error('Flashlight / Torch could not be toggled on this camera.');
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    unlockScannerAudio();
    const code = manualInput.trim();
    if (!code) return;
    // Clear manualInput right as we dispatch into the FIFO queue so rapid USB gun scans never concatenate
    setManualInput('');
    handleScanPayload(code, 'usb');
    if (!isCoarsePointer) {
      requestAnimationFrame(() => {
        usbInputRef.current?.focus();
      });
    }
  };

  const handleUndoScan = async (item: ScannedRosterItem) => {
    if (item.isLocked) return;
    const currentWindow = getAttendanceWindowState();
    setWindowState(currentWindow);
    if (!currentWindow.isOpen) {
      playWarningFeedback(soundModeRef.current);
      setClosedDialogOpen(true);
      return;
    }
    unlockScannerAudio();
    const revertKey = `${item.classId}-${item.studentId}`;
    try {
      setRevertingId(revertKey);
      const res = await revertQrAttendanceScan({
        studentId: item.studentId,
        classId: item.classId,
        date: effectiveDate,
        existingAttendance: latestAttendanceRef.current,
        actor,
        allowedClassIds: effectiveAllowedClassIds,
      });
      if (res.ok) {
        if (res.attendanceRecord) {
          const updatedRec = res.attendanceRecord;
          latestAttendanceRef.current = latestAttendanceRef.current.map((r) =>
            r.id === updatedRec.id ||
            (r.classId === updatedRec.classId && r.date === updatedRec.date)
              ? updatedRec
              : r
          );
        }
        const stu = students.find((s) => s.id === item.studentId);
        const clearKeys = [item.studentId, item.regNo, stu?.regNo, stu?.schoolId, stu?.id];
        clearKeys.forEach((k) => {
          const norm = k?.trim().toUpperCase();
          if (norm) cooldownMapRef.current.delete(norm);
        });
        toast.info(`Reverted ${item.studentName} back to unmarked.`);
        await onAttendanceUpdated?.();
      } else {
        toast.error(res.message);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to undo scan.');
    } finally {
      setRevertingId(null);
    }
  };

  const handleConfirmLockRegisters = async () => {
    if (lockSummary.targetIds.length === 0) return;
    const currentWindow = getAttendanceWindowState();
    setWindowState(currentWindow);
    if (!currentWindow.isOpen) {
      setConfirmLockOpen(false);
      playWarningFeedback(soundModeRef.current);
      setClosedDialogOpen(true);
      return;
    }
    unlockScannerAudio();
    try {
      setIsLocking(true);
      const res = await finalizeQrAttendanceRegisters({
        classIds: lockSummary.targetIds,
        classList: classes,
        students,
        existingAttendance: latestAttendanceRef.current,
        actor,
        date: effectiveDate,
        sendAbsenteeNotifications: sendAbsenteeAlerts,
        allowedClassIds: effectiveAllowedClassIds,
      });
      setConfirmLockOpen(false);
      playSuccessChime(soundModeRef.current);
      toast.success(
        `Locked ${res.lockedCount} register(s): ${res.totalPresent} Present, ${res.totalAbsent} Marked Absent${res.alertsSent > 0 ? `, ${res.alertsSent} Parent Alert(s) sent` : ''}.`
      );
      await onAttendanceUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to lock register.');
    } finally {
      setIsLocking(false);
    }
  };

  const scannerBody = (
    <div className="space-y-4 min-w-0">
      {/* Scanner Header: Morning Attendance Window Live Badge */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-slate-800">
        <div
          className={cn(
            'inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border',
            windowState.isOpen
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
              : 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
          )}
        >
          {windowState.isOpen ? (
            <Clock className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <Lock className="h-3.5 w-3.5 shrink-0" />
          )}
          <span>
            {ATTENDANCE_WINDOW_START_LABEL} – {ATTENDANCE_WINDOW_END_LABEL}
          </span>
          <span className="font-bold tabular-nums">
            &bull;{' '}
            {windowState.isOpen
              ? `Open (${windowState.minutesRemaining}m left)`
              : windowState.phase === 'before_open'
                ? `Opens ${ATTENDANCE_WINDOW_START_LABEL}`
                : 'Closed'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!windowState.isOpen && canViewDailyReport && (
            <button
              type="button"
              onClick={handleViewDailyReport}
              className="min-h-[36px] px-2.5 rounded-lg text-[11px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200/80 dark:border-indigo-800/70 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 inline-flex items-center gap-1 whitespace-nowrap"
            >
              <FileText className="h-3 w-3 shrink-0" />
              <span>Daily A4 Report</span>
            </button>
          )}
          {!windowState.isOpen && (
            <button
              type="button"
              onClick={() => setClosedDialogOpen(true)}
              className="min-h-[36px] px-2 rounded-lg text-[11px] font-bold text-rose-700 dark:text-rose-300 underline hover:bg-rose-50 dark:hover:bg-rose-950/40"
            >
              Hours
            </button>
          )}
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
            {localTimeLabel}
          </span>
        </div>
      </div>

      {/* Top Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              unlockScannerAudio();
              setCameraActive((prev) => !prev);
            }}
            className={cn(
              'min-h-[44px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors',
              cameraActive
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
            )}
          >
            {cameraActive ? <Camera className="h-4 w-4 shrink-0" /> : <CameraOff className="h-4 w-4 shrink-0" />}
            <span>{cameraActive ? 'Camera On' : 'Camera Paused'}</span>
          </button>

          <button
            type="button"
            disabled={!cameraActive || cameraState === 'starting'}
            onClick={() => {
              unlockScannerAudio();
              setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'));
            }}
            className="min-h-[44px] px-3 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            <SwitchCamera className="h-4 w-4 shrink-0" />
            <span>{facingMode === 'environment' ? 'Back Cam' : 'Front Cam'}</span>
          </button>

          {torchSupported && cameraActive && cameraState === 'active' && (
            <button
              type="button"
              onClick={handleToggleTorch}
              className={cn(
                'min-h-[44px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors',
                torchOn
                  ? 'bg-amber-500 text-white border-amber-500'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
              )}
            >
              {torchOn ? <Flashlight className="h-4 w-4 shrink-0" /> : <FlashlightOff className="h-4 w-4 shrink-0" />}
              <span>{torchOn ? 'Torch On' : 'Torch'}</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto min-w-0">
          <label
            title="Notify parent on arrival"
            className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer select-none"
          >
            <input
              type="checkbox"
              checked={notifyParentOnArrival}
              onChange={(e) => handleToggleNotifyParent(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <Bell className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span>Notify Parent</span>
          </label>

          <div className="flex items-center gap-1.5 min-w-0 flex-1 min-[420px]:flex-initial">
            <div className="relative flex items-center min-w-0 flex-1 min-[420px]:flex-initial">
              {soundMode === 'mute' ? (
                <VolumeX className="h-4 w-4 text-slate-400 absolute left-3 pointer-events-none" />
              ) : (
                <Volume2 className="h-4 w-4 text-emerald-600 absolute left-3 pointer-events-none" />
              )}
              <select
                aria-label="Scanner sound mode"
                value={soundMode === 'voice_chime' ? 'voice' : soundMode}
                onChange={(e) => handleChangeSoundMode(e.target.value as ScannerSoundMode)}
                className="min-h-[44px] w-full min-[420px]:w-auto pl-9 pr-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                <option value="voice">Welcome Voice</option>
                <option value="chime">Chime</option>
                <option value="mute">Muted</option>
              </select>
            </div>

            <button
              type="button"
              disabled={soundMode === 'mute'}
              onClick={() => testScannerWelcomeVoice(soundMode)}
              title={
                soundMode === 'mute'
                  ? 'Unmute sound mode to test audio feedback'
                  : soundMode === 'chime'
                    ? 'Test soft chime'
                    : 'Test welcome voice ("Welcome")'
              }
              className="min-h-[44px] px-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 disabled:opacity-50 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors shrink-0"
            >
              <Volume2 className="h-3.5 w-3.5 shrink-0" />
              <span>Test Voice</span>
            </button>
          </div>
        </div>
      </div>

      {/* Compact Mobile Panel Switcher (<1024px) so Scanned Roster & Lock is 1-tap away */}
      <div className="lg:hidden grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
        <button
          type="button"
          onClick={() => setMobilePanel('scanner')}
          className={cn(
            'min-h-[44px] px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all',
            mobilePanel === 'scanner'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400'
          )}
        >
          <QrCode className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>Scanner</span>
        </button>
        <button
          type="button"
          onClick={() => setMobilePanel('roster')}
          className={cn(
            'min-h-[44px] px-3 rounded-lg text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-all',
            mobilePanel === 'roster'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
              : 'text-slate-600 dark:text-slate-400'
          )}
        >
          <Lock className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
          <span className="tabular-nums">Roster &amp; Lock ({scannedRoster.length})</span>
        </button>
      </div>

      {/* Main Split Grid: Scanner + USB Input (Left) | Live Scanned Roster (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
        {/* Left Column: Camera Viewport + USB Barcode Input + Last Scan Feedback */}
        <div className={cn('lg:col-span-7 space-y-3 min-w-0', mobilePanel !== 'scanner' && 'hidden lg:block')}>
          {/* Camera Preview Box */}
          <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 aspect-[4/3] sm:aspect-video max-h-[38dvh] sm:max-h-[44dvh] w-full flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className={cn(
                'w-full h-full object-cover',
                (!cameraActive || cameraState !== 'active') && 'hidden'
              )}
            />
            <canvas ref={canvasRef} className="hidden" />

            {/* Scanning Reticle Overlay */}
            {cameraActive && cameraState === 'active' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
                <span className="absolute top-2 left-1/2 -translate-x-1/2 z-10 max-w-[calc(100%-1.5rem)] truncate px-2.5 py-0.5 rounded-full bg-slate-950/85 text-emerald-300 text-[10px] font-bold tracking-wider uppercase whitespace-nowrap border border-emerald-500/40">
                  {confirmLockOpen
                    ? 'Paused (Locking)'
                    : `Align QR · ${scannerEngineLabel}`}
                </span>
                <div className="w-36 h-36 min-[420px]:w-44 min-[420px]:h-44 sm:w-52 sm:h-52 rounded-2xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.38)]" />
              </div>
            )}

            {cameraActive && cameraState === 'starting' && (
              <div className="text-center p-6 space-y-2 text-slate-300">
                <RefreshCw className="h-7 w-7 animate-spin mx-auto text-emerald-400" />
                <p className="text-xs font-semibold">Starting camera preview...</p>
              </div>
            )}

            {!cameraActive && (
              <div className="text-center p-6 space-y-2 text-slate-300">
                <Keyboard className="h-8 w-8 mx-auto text-indigo-400" />
                <p className="text-xs font-bold text-white">USB 2D / Keyboard Wedge Mode</p>
                <p className="text-[11px] text-slate-400 max-w-xs mx-auto">
                  Scan with USB gun or type RegNo below.
                </p>
              </div>
            )}

            {cameraActive && cameraState === 'error' && (
              <div className="text-center p-5 space-y-3 max-w-sm">
                <div className="h-11 w-11 rounded-full bg-amber-500/20 text-amber-300 flex items-center justify-center mx-auto border border-amber-400/30">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <p className="text-xs font-semibold text-amber-100 leading-relaxed">
                  {cameraError}
                </p>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void startCameraAndScanner()}
                  className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                >
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry Camera
                </Button>
              </div>
            )}
          </div>

          {/* Always-Available USB 2D Barcode Gun / Quick RegNo Input */}
          <form onSubmit={handleManualSubmit} className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                <Keyboard className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                USB Scanner / RegNo
              </label>
              {isCoarsePointer && (
                <button
                  type="button"
                  onClick={() => usbInputRef.current?.focus()}
                  className="min-h-[44px] px-3 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold inline-flex items-center gap-1"
                >
                  <Keyboard className="h-3 w-3 shrink-0" />
                  USB Focus
                </button>
              )}
            </div>
            <div className="flex flex-col min-[400px]:flex-row gap-2 min-w-0">
              <input
                ref={usbInputRef}
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="Scan or enter RegNo..."
                autoComplete="off"
                autoFocus={isActivePanel && !isCoarsePointer}
                className="flex-1 min-w-0 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3.5 text-base sm:text-sm font-mono text-slate-900 dark:text-white placeholder:font-sans placeholder:text-slate-400 focus:ring-2 focus:ring-emerald-500"
              />
              <Button
                type="submit"
                disabled={!manualInput.trim()}
                className="min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shrink-0"
              >
                <QrCode className="h-3.5 w-3.5 mr-1.5" />
                {isProcessingScan ? 'Queueing...' : 'Mark Present'}
              </Button>
            </div>
          </form>

          {/* Last Scan Status Banner */}
          {lastFeedback && (
            <div
              role="status"
              aria-live="polite"
              className={cn(
                'p-3.5 rounded-2xl border flex items-start gap-3 text-xs',
                lastFeedback.tone === 'success' &&
                  'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-100',
                lastFeedback.tone === 'info' &&
                  'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-100',
                lastFeedback.tone === 'warning' &&
                  'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100',
                lastFeedback.tone === 'error' &&
                  'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-100'
              )}
            >
              {lastFeedback.tone === 'success' ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : lastFeedback.tone === 'info' ? (
                <Clock className="h-5 w-5 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-extrabold">{lastFeedback.headline}</p>
                  {lastFeedback.code && (
                    <span className="px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/80 border border-black/10 dark:border-white/15 font-mono tabular-nums text-[10px] font-bold">
                      {lastFeedback.code}
                    </span>
                  )}
                </div>
                <p className="opacity-90 mt-0.5 break-words">{lastFeedback.detail}</p>
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Today's Live Scanned Roster + Lock Register Action */}
        <div
          className={cn(
            'lg:col-span-5 flex flex-col rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/70 overflow-hidden min-w-0',
            mobilePanel !== 'roster' && 'hidden lg:flex'
          )}
        >
          <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-900 dark:text-white flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                Scanned Today
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                {effectiveDate} &bull; {qrScannedCount} QR/USB
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-extrabold tabular-nums">
                Present: {scannedRoster.length}
                {totalScopeStudentsCount > 0 ? ` / ${totalScopeStudentsCount}` : ''}
              </span>
            </div>
          </div>

          <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80">
            <SearchBar
              value={rosterSearch}
              onChange={setRosterSearch}
              placeholder="Search name, RegNo, class..."
              ariaLabel="Search scanned campus roster"
              clearOnEscape
              showResultCount
              resultCount={filteredScannedRoster.length}
              totalCount={scannedRoster.length}
              accentColor="emerald"
            />
          </div>

          <div className="flex-1 max-h-[300px] lg:max-h-[340px] overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800">
            {scannedRoster.length === 0 ? (
              <div className="p-8 text-center space-y-1.5">
                <QrCode className="h-8 w-8 text-slate-300 dark:text-slate-600 mx-auto" />
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  No scans yet today
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Scan a student ID card or enter RegNo.
                </p>
              </div>
            ) : filteredScannedRoster.length === 0 ? (
              <div className="p-6 text-center space-y-2">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  No scanned students match &ldquo;{rosterSearch.trim()}&rdquo;.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setRosterSearch('')}
                  className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
                >
                  Clear Filter
                </Button>
              </div>
            ) : (
              filteredScannedRoster.map((item) => (
                <div
                  key={`${item.classId}-${item.studentId}`}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white/70 dark:bg-slate-900/40 hover:bg-white dark:hover:bg-slate-800/60 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                      <span className="text-xs font-bold text-slate-900 dark:text-white truncate min-w-0">
                        {item.studentName}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-semibold text-slate-600 dark:text-slate-300 truncate max-w-[140px]">
                        {item.classLabel}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex-wrap tabular-nums">
                      <span className="font-mono">{item.regNo || 'STU'}</span>
                      {item.checkInTime && (
                        <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 font-semibold">
                          <Clock className="h-3 w-3 shrink-0" /> {item.checkInTime}
                        </span>
                      )}
                      {item.scanMethod && (
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[9px] font-bold uppercase">
                          {item.scanMethod}
                        </span>
                      )}
                    </div>
                  </div>

                  {!item.isLocked ? (
                    <button
                      type="button"
                      disabled={revertingId === `${item.classId}-${item.studentId}`}
                      onClick={() => void handleUndoScan(item)}
                      className="min-h-[44px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-rose-600 hover:border-rose-300 dark:hover:text-rose-400 inline-flex items-center gap-1 shrink-0"
                      title="Revert accidental scan"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Undo</span>
                    </button>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold inline-flex items-center gap-1 shrink-0">
                      <Lock className="h-3 w-3" /> Locked
                    </span>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Finalize & Lock Footer */}
          <div className="p-3.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5">
            {!targetClassId && lockableClasses.length > 0 && (
              <select
                aria-label="Select class to lock"
                value={lockTargetClassId}
                onChange={(e) => setLockTargetClassId(e.target.value)}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
              >
                {startedUnlockedClasses.length > 0 ? (
                  <option value="all_started">
                    All Started Unlocked Classes ({startedUnlockedClasses.length})
                  </option>
                ) : (
                  <option value="">-- Select unstarted class to finalize &amp; lock --</option>
                )}
                {lockableClasses.length > startedUnlockedClasses.length && (
                  <option value="all_active">
                    All Unlocked Active Classes incl. Unstarted ({lockableClasses.length})
                  </option>
                )}
                {lockableClasses.map((c) => {
                  const isStarted = startedUnlockedIds.has(c.id);
                  return (
                    <option key={c.id} value={c.id}>
                      Class {c.name} {c.section ? `(${c.section})` : ''}
                      {isStarted ? '' : ' — Unstarted (0 scans today)'}
                    </option>
                  );
                })}
              </select>
            )}

            {confirmLockOpen ? (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2.5 text-xs">
                <p className="font-bold text-amber-900 dark:text-amber-200 tabular-nums">
                  Lock {lockSummary.targetIds.length} class register(s)?
                </p>
                <p className="text-amber-800 dark:text-amber-300 tabular-nums">
                  <strong>{lockSummary.present}</strong> Present
                  {lockSummary.late > 0 && (
                    <>
                      , <strong>{lockSummary.late}</strong> Late
                    </>
                  )}
                  {lockSummary.leave > 0 && (
                    <>
                      , <strong>{lockSummary.leave}</strong> Leave
                    </>
                  )}
                  , <strong>{lockSummary.remainingAbsent}</strong> unscanned will be marked{' '}
                  <strong>Absent</strong>{sendAbsenteeAlerts ? ' & notified' : ''}.
                </p>
                <label className="flex items-center gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200 cursor-pointer select-none min-h-[44px]">
                  <input
                    type="checkbox"
                    checked={sendAbsenteeAlerts}
                    onChange={(e) => setSendAbsenteeAlerts(e.target.checked)}
                    className="h-4 w-4 rounded border-amber-400 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Send Absentee Push Alerts</span>
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={isLocking}
                    onClick={() => void handleConfirmLockRegisters()}
                    className="min-h-[44px] flex-1 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                  >
                    <Lock className="h-3.5 w-3.5 mr-1.5" />
                    {isLocking ? 'Locking...' : 'Confirm & Lock'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isLocking}
                    onClick={() => setConfirmLockOpen(false)}
                    className="min-h-[44px] rounded-xl text-xs font-semibold"
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                {!windowState.isOpen && (
                  <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-[11px] font-semibold text-rose-800 dark:text-rose-200 flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <Lock className="h-3.5 w-3.5 shrink-0" />
                      Attendance Closed ({ATTENDANCE_WINDOW_START_LABEL} – {ATTENDANCE_WINDOW_END_LABEL})
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {canViewDailyReport && (
                        <button
                          type="button"
                          onClick={handleViewDailyReport}
                          className="min-h-[36px] px-2 rounded-lg underline font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50/70 dark:hover:bg-indigo-950/40 inline-flex items-center gap-1 whitespace-nowrap"
                        >
                          <FileText className="h-3 w-3 shrink-0" />
                          <span>Daily A4 Report</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setClosedDialogOpen(true)}
                        className="min-h-[36px] px-2 rounded-lg underline font-bold shrink-0"
                      >
                        Hours
                      </button>
                    </div>
                  </div>
                )}
                <Button
                  type="button"
                  disabled={!windowState.isOpen || lockSummary.targetIds.length === 0 || isLocking}
                  onClick={() => {
                    const currentWindow = getAttendanceWindowState();
                    setWindowState(currentWindow);
                    if (!currentWindow.isOpen) {
                      setClosedDialogOpen(true);
                      return;
                    }
                    setConfirmLockOpen(true);
                  }}
                  className="min-h-[44px] w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                >
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {!windowState.isOpen
                      ? `Closed (${ATTENDANCE_WINDOW_START_LABEL} – ${ATTENDANCE_WINDOW_END_LABEL})`
                      : 'Mark Absent & Lock'}
                  </span>
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (embedded) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm min-w-0">
        {scannerBody}
        <AttendanceClosedDialog
          isOpen={closedDialogOpen}
          onClose={() => setClosedDialogOpen(false)}
          windowState={windowState}
          onViewReport={canViewDailyReport ? handleViewDailyReport : undefined}
          reportPath={dailyReportPath}
        />
      </div>
    );
  }

  return (
    <>
      <AppModal
        isOpen={isOpen}
        onClose={onClose || (() => {})}
        title={title}
        subtitle={subtitle}
        maxWidth="5xl"
      >
        {scannerBody}
      </AppModal>
      <AttendanceClosedDialog
        isOpen={closedDialogOpen}
        onClose={() => setClosedDialogOpen(false)}
        windowState={windowState}
        onViewReport={canViewDailyReport ? handleViewDailyReport : undefined}
        reportPath={dailyReportPath}
      />
    </>
  );
}
