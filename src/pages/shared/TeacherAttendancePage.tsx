import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Calendar,
  Camera,
  CameraOff,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileText,
  Flashlight,
  FlashlightOff,
  IdCard,
  Info,
  Keyboard,
  Loader2,
  Lock,
  MessageCircle,
  Phone,
  QrCode,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SwitchCamera,
  TrendingDown,
  TrendingUp,
  Undo2,
  UserCheck,
  Users,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import type { AttendanceRecord, StudentAttendance, User } from '@/types';
import {
  createAttendance,
  getAllAttendance,
  getAllUsers,
  updateAttendance,
} from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { EVENTS, useEventListener } from '@/lib/events';
import {
  buildUpdatedTeacherAttendanceRecord,
  canAccessTeacherAttendance,
  findTeacherDayEntry,
  isActiveTeacherUser,
  isTeacherAttendanceRecord,
  resolveActiveTeacherByQrCode,
  summarizeTeacherMonthAttendance,
  type TeacherAttendanceStatus,
} from '@/lib/attendance/teacherAttendanceEngine';
import {
  computeTeacherPaySlip,
  formatMoneyExact,
  formatPayrollMonthLabel,
  FREE_LEAVES_PER_MONTH,
  type TeacherPaySlipBreakdown,
} from '@/lib/accounting/teacherPayrollEngine';
import {
  getStoredScannerSoundMode,
  playDuplicateFeedback,
  playWarningFeedback,
  playWelcomeFeedback,
  type ScannerSoundMode,
  setStoredScannerSoundMode,
  stopScannerSpeech,
  testScannerWelcomeVoice,
  unlockScannerAudio,
} from '@/lib/attendance/scannerAudio';
import { DEFAULT_TENANT_ID, normalizeTenantId } from '@/lib/saas/tenantManager';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  DEFAULT_SCHOOL_NAME,
  resolveCanonicalCardRegNo,
  sanitizeCardAssetUri,
} from '@/lib/pdf/idCardSpec';
import { formatPkPhone } from '@/lib/phoneUtils';
import { buildTeacherPaySlipWhatsAppMessage } from '@/lib/pdf/teacherPaySlipPrinter';
import { exportToCSV } from '@/lib/rustReports';
import { todayLocalYmd } from '@/lib/teacher/teacherScope';
import { openWhatsApp } from '@/lib/whatsapp';
import {
  ATTENDANCE_WINDOW_END_LABEL,
  ATTENDANCE_WINDOW_START_LABEL,
  getAttendanceWindowState,
} from '@/lib/attendance/qrAttendanceEngine';
import { AttendanceClosedDialog } from '@/components/attendance/AttendanceClosedDialog';
import { StudentAvatar } from '@/components/cards/StudentCardModal';
import { TeacherPaySlipModal } from '@/components/cards/TeacherPaySlipModal';
import { SearchBar } from '@/components/common/SearchBar';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/input';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import { cn } from '@/lib/utils';

type ActiveTab = 'daily' | 'monthly';
type DailyStatusFilter = 'all' | TeacherAttendanceStatus | 'unmarked';

interface RecentScanEntry {
  id: string;
  teacherId: string;
  teacherName: string;
  employeeCode: string;
  time: string;
  method: 'qr' | 'usb' | 'manual';
  status: 'present' | 'late' | 'duplicate';
}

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

interface TeacherPayrollAdjustment {
  grossPay?: number;
  bestTeacherAllowance?: number;
  insuranceDeduction?: number;
}

type PayrollAdjustmentsMap = Record<string, TeacherPayrollAdjustment>;

interface ScanResultBanner {
  tone: 'success' | 'info' | 'warning' | 'error';
  headline: string;
  detail: string;
  teacherId?: string;
  teacherName?: string;
  employeeCode?: string;
  checkInTime?: string;
  scanMethod?: 'qr' | 'usb' | 'manual';
  canUndo?: boolean;
}

const DUPLICATE_COOLDOWN_MS = 3000;
const FRAME_INTERVAL_MS = 95;

function readTenantScopedStorage(baseKey: string, tenantId: string): string {
  if (typeof localStorage === 'undefined') return '';
  try {
    const scoped = localStorage.getItem(`${baseKey}_${tenantId}`)?.trim();
    if (scoped) return scoped;
    if (tenantId === DEFAULT_TENANT_ID) {
      return localStorage.getItem(baseKey)?.trim() || '';
    }
  } catch {
    /* ignore storage errors */
  }
  return '';
}

function getPayrollAdjStorageKey(tenantId: string, monthYm: string): string {
  return `bls_teacher_payroll_adj_${tenantId}_${monthYm}`;
}

function readPayrollAdjustments(tenantId: string, monthYm: string): PayrollAdjustmentsMap {
  if (typeof localStorage === 'undefined' || !monthYm) return {};
  try {
    const raw = localStorage.getItem(getPayrollAdjStorageKey(tenantId, monthYm));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as PayrollAdjustmentsMap) : {};
  } catch {
    return {};
  }
}

function writePayrollAdjustments(
  tenantId: string,
  monthYm: string,
  map: PayrollAdjustmentsMap
): void {
  if (typeof localStorage === 'undefined' || !monthYm) return;
  try {
    localStorage.setItem(getPayrollAdjStorageKey(tenantId, monthYm), JSON.stringify(map));
  } catch {
    /* ignore quota errors */
  }
}

function currentLocalYm(): string {
  return todayLocalYmd().slice(0, 7);
}

function shiftLocalYmd(ymd: string, deltaDays: number): string {
  const parts = ymd.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return todayLocalYmd();
  }
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftLocalYm(ym: string, deltaMonths: number): string {
  const parts = ym.split('-').map(Number);
  if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) {
    return currentLocalYm();
  }
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1 + deltaMonths, 1));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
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
      /* ignore stop errors */
    }
  });
}

function parseNonNegativeInput(raw: string): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return 0;
  return num;
}

const STATUS_META: Record<
  TeacherAttendanceStatus,
  { label: string; short: string; activeClass: string; badgeClass: string }
> = {
  present: {
    label: 'Present',
    short: 'P',
    activeClass: 'bg-emerald-600 text-white border-emerald-600 shadow-xs',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  late: {
    label: 'Late',
    short: 'L',
    activeClass: 'bg-amber-500 text-white border-amber-500 shadow-xs',
    badgeClass:
      'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  },
  leave: {
    label: 'Leave',
    short: 'LV',
    activeClass: 'bg-sky-600 text-white border-sky-600 shadow-xs',
    badgeClass:
      'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  },
  absent: {
    label: 'Absent',
    short: 'A',
    activeClass: 'bg-rose-600 text-white border-rose-600 shadow-xs',
    badgeClass:
      'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
  },
};

const METHOD_LABEL: Record<string, string> = {
  qr: 'QR',
  usb: 'USB',
  manual: 'Manual',
};

const METHOD_BADGE_CLASS: Record<string, string> = {
  qr: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  usb: 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
  manual: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
};

export function TeacherAttendancePage() {
  const { user: authUser, activeTenant } = useAuth();
  const queryClient = useQueryClient();

  const isAuthorized = canAccessTeacherAttendance(authUser?.role);
  const normalizedRole = (authUser?.role || '').toLowerCase();
  const isVicePrincipal = normalizedRole === 'vice_principal';
  const roleBasePath =
    normalizedRole === 'accountant'
      ? 'accountant'
      : normalizedRole === 'vice_principal'
        ? 'vice_principal'
        : 'principal';
  const tenantId = normalizeTenantId(activeTenant?.id);

  const [activeTab, setActiveTab] = useState<ActiveTab>('daily');
  const [selectedDate, setSelectedDate] = useState<string>(() => todayLocalYmd());
  const [selectedMonth, setSelectedMonth] = useState<string>(() => currentLocalYm());
  const [dailySearch, setDailySearch] = useState('');
  const [dailyFilter, setDailyFilter] = useState<DailyStatusFilter>('all');
  const [monthlySearch, setMonthlySearch] = useState('');
  const [savingTeacherId, setSavingTeacherId] = useState<string | null>(null);
  const [undoingTeacherId, setUndoingTeacherId] = useState<string | null>(null);
  const [isBulkMarking, setIsBulkMarking] = useState(false);
  const [copiedEmpId, setCopiedEmpId] = useState<string | null>(null);
  const [recentScans, setRecentScans] = useState<RecentScanEntry[]>([]);

  // Scanner panel state
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [cameraActive, setCameraActive] = useState(true);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraState, setCameraState] = useState<'idle' | 'starting' | 'active' | 'error'>('idle');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scannerEngine, setScannerEngine] = useState<'BarcodeDetector' | 'jsQR'>('jsQR');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [soundMode, setSoundMode] = useState<ScannerSoundMode>(() => getStoredScannerSoundMode());
  const [manualCode, setManualCode] = useState('');
  const [lastScanBanner, setLastScanBanner] = useState<ScanResultBanner | null>(null);

  // Payroll adjustments & Pay Slip modal state
  const [adjustments, setAdjustments] = useState<PayrollAdjustmentsMap>(() =>
    readPayrollAdjustments(tenantId, currentLocalYm())
  );
  const [activePaySlip, setActivePaySlip] = useState<TeacherPaySlipBreakdown | null>(null);
  const [windowState, setWindowState] = useState(() => getAttendanceWindowState());
  const [isClosedDialogOpen, setIsClosedDialogOpen] = useState(false);

  // Refs for camera & deduplication loop
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const detectorRef = useRef<NativeBarcodeDetector | null>(null);
  const lastFrameAtRef = useRef<number>(0);
  const isDecodingRef = useRef<boolean>(false);
  const frameCounterRef = useRef<number>(0);
  const sessionIdRef = useRef<number>(0);
  const cooldownRef = useRef<Map<string, number>>(new Map());
  const trackEndedCleanupRef = useRef<(() => void) | null>(null);
  const usbInputRef = useRef<HTMLInputElement | null>(null);
  const isProcessingScanRef = useRef<boolean>(false);
  const soundModeRef = useRef<ScannerSoundMode>(soundMode);
  const stopCameraStreamRef = useRef<() => void>(() => {});

  useEffect(() => {
    const timer = window.setInterval(() => {
      setWindowState(getAttendanceWindowState());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const ensureWindowOpen = useCallback(() => {
    const fresh = getAttendanceWindowState();
    setWindowState(fresh);
    if (!fresh.isOpen) {
      stopCameraStreamRef.current();
      setIsScannerOpen(false);
      setIsClosedDialogOpen(true);
      return false;
    }
    return true;
  }, []);

  useEffect(() => {
    soundModeRef.current = soundMode;
  }, [soundMode]);

  useEffect(() => {
    setAdjustments(readPayrollAdjustments(tenantId, selectedMonth));
  }, [tenantId, selectedMonth]);

  const usersQuery = useQuery({
    queryKey: ['users', tenantId],
    queryFn: getAllUsers,
    enabled: isAuthorized,
  });

  const attendanceQuery = useQuery({
    queryKey: ['attendance', tenantId],
    queryFn: getAllAttendance,
    enabled: isAuthorized,
  });

  const invalidateUsers = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['users'] });
  }, [queryClient]);

  const invalidateAttendance = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['attendance'] });
  }, [queryClient]);

  useEventListener(EVENTS.USER_CHANGE, invalidateUsers);
  useEventListener(EVENTS.ATTENDANCE_CHANGE, invalidateAttendance);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key.includes('users')) invalidateUsers();
      if (!e.key || e.key.includes('attendance')) invalidateAttendance();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [invalidateUsers, invalidateAttendance]);

  const schoolName = useMemo(
    () =>
      activeTenant?.schoolName?.trim() ||
      readTenantScopedStorage('bls_school_name', tenantId) ||
      DEFAULT_SCHOOL_NAME,
    [activeTenant?.schoolName, tenantId]
  );

  const schoolLogoUrl = useMemo(() => {
    const scopedLogo = sanitizeCardAssetUri(readTenantScopedStorage('bls_school_logo', tenantId));
    const tenantLogo = sanitizeCardAssetUri(activeTenant?.logoUrl);
    return scopedLogo || tenantLogo || BUNDLED_DEFAULT_LOGO_PATH;
  }, [activeTenant?.logoUrl, tenantId]);

  const activeTeachers = useMemo(() => {
    const list = (usersQuery.data ?? []).filter(isActiveTeacherUser);
    return [...list].sort((a, b) => a.name.localeCompare(b.name));
  }, [usersQuery.data]);

  const teacherAttendanceRecords = useMemo(
    () => (attendanceQuery.data ?? []).filter(isTeacherAttendanceRecord),
    [attendanceQuery.data]
  );

  const selectedDayRecord = useMemo(
    () => teacherAttendanceRecords.find((r) => r.date === selectedDate) ?? null,
    [teacherAttendanceRecords, selectedDate]
  );

  const latestDayRecordRef = useRef<AttendanceRecord | null>(selectedDayRecord);
  useEffect(() => {
    latestDayRecordRef.current = selectedDayRecord;
  }, [selectedDayRecord]);

  const latestTeachersRef = useRef<User[]>(activeTeachers);
  useEffect(() => {
    latestTeachersRef.current = activeTeachers;
  }, [activeTeachers]);

  const dailyKpis = useMemo(() => {
    let present = 0;
    let late = 0;
    let leave = 0;
    let absent = 0;
    for (const t of activeTeachers) {
      const entry = findTeacherDayEntry(selectedDayRecord, t.id);
      if (!entry) continue;
      if (entry.status === 'present') present += 1;
      else if (entry.status === 'late') late += 1;
      else if (entry.status === 'leave') leave += 1;
      else if (entry.status === 'absent') absent += 1;
    }
    const unmarked = Math.max(0, activeTeachers.length - present - late - leave - absent);
    return { total: activeTeachers.length, present, late, leave, absent, unmarked };
  }, [activeTeachers, selectedDayRecord]);

  const filteredDailyTeachers = useMemo(() => {
    const byStatus =
      dailyFilter === 'all'
        ? activeTeachers
        : activeTeachers.filter((t) => {
            const entry = findTeacherDayEntry(selectedDayRecord, t.id);
            if (dailyFilter === 'unmarked') return !entry;
            return entry?.status === dailyFilter;
          });
    if (!dailySearch.trim()) return byStatus;
    return smartSearchFilter(byStatus, dailySearch, (t) => [
      { value: t.name, weight: 1.5 },
      { value: t.regNo || '', weight: 1.5, isId: true },
      { value: t.schoolId || '', weight: 1.4, isId: true },
      { value: t.designation || '', weight: 1.1 },
      { value: t.qualification || '', weight: 0.9 },
      { value: t.phone || '', weight: 1.0, isPhone: true },
    ]);
  }, [activeTeachers, selectedDayRecord, dailyFilter, dailySearch]);

  const markedCount = dailyKpis.present + dailyKpis.late + dailyKpis.leave + dailyKpis.absent;
  const markedPct = dailyKpis.total > 0 ? Math.round((markedCount / dailyKpis.total) * 100) : 0;

  const pushRecentScan = useCallback((entry: Omit<RecentScanEntry, 'id'>) => {
    setRecentScans((prev) => [
      { ...entry, id: `${entry.teacherId}-${Date.now()}` },
      ...prev.filter((item) => item.teacherId !== entry.teacherId),
    ].slice(0, 5));
  }, []);

  const handleCopyEmpCode = useCallback((empCode: string) => {
    if (!empCode) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(empCode).then(
        () => {
          setCopiedEmpId(empCode);
          toast.success(`Copied ${empCode}`);
          setTimeout(() => {
            setCopiedEmpId((prev) => (prev === empCode ? null : prev));
          }, 1600);
        },
        () => toast.error('Could not copy Employee ID.')
      );
    } else {
      toast.info(`Employee ID: ${empCode}`);
    }
  }, []);

  const handleBulkMarkUnmarkedPresent = useCallback(async () => {
    if (!ensureWindowOpen()) return;
    const existingRecord = latestDayRecordRef.current;
    const unmarkedTeachers = latestTeachersRef.current.filter(
      (t) => !findTeacherDayEntry(existingRecord, t.id)
    );
    if (unmarkedTeachers.length === 0) {
      toast.info('All active teachers are already marked for this date.');
      return;
    }

    setIsBulkMarking(true);
    try {
      let workingRecord: AttendanceRecord | null = existingRecord;
      for (const teacher of unmarkedTeachers) {
        workingRecord = buildUpdatedTeacherAttendanceRecord({
          existingRecord: workingRecord,
          tenantId,
          date: selectedDate,
          teacher,
          status: 'present',
          markedBy: authUser?.id || '',
          markedByName: authUser?.name || authUser?.role || 'Staff',
          scanMethod: 'manual',
        });
      }
      if (!workingRecord) return;

      let saved: AttendanceRecord;
      if (existingRecord && existingRecord.isLocked === false) {
        saved = await updateAttendance(existingRecord.id, {
          records: workingRecord.records,
          markedBy: workingRecord.markedBy,
          markedByName: workingRecord.markedByName,
        });
      } else {
        const { id: _ignoredId, ...payload } = workingRecord;
        saved = await createAttendance({
          ...payload,
          isLocked: false,
          approvalStatus: 'open_window',
        });
      }

      latestDayRecordRef.current = saved;
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
      toast.success(
        `Marked ${unmarkedTeachers.length} unmarked teacher${unmarkedTeachers.length === 1 ? '' : 's'} Present.`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to mark remaining teachers.');
    } finally {
      setIsBulkMarking(false);
    }
  }, [ensureWindowOpen, tenantId, selectedDate, authUser?.id, authUser?.name, authUser?.role, queryClient]);

  const persistTeacherStatus = useCallback(
    async (
      teacher: User,
      status: TeacherAttendanceStatus,
      scanMethod: 'qr' | 'usb' | 'manual' = 'manual'
    ): Promise<{ updatedRecord: AttendanceRecord; entry?: StudentAttendance }> => {
      const existingRecord = latestDayRecordRef.current;
      const updated = buildUpdatedTeacherAttendanceRecord({
        existingRecord,
        tenantId,
        date: selectedDate,
        teacher,
        status,
        markedBy: authUser?.id || '',
        markedByName: authUser?.name || authUser?.role || 'Staff',
        scanMethod,
      });

      let saved: AttendanceRecord;
      if (existingRecord && existingRecord.isLocked === false) {
        saved = await updateAttendance(existingRecord.id, {
          records: updated.records,
          markedBy: updated.markedBy,
          markedByName: updated.markedByName,
        });
      } else {
        const { id: _ignoredId, ...payload } = updated;
        saved = await createAttendance({
          ...payload,
          isLocked: false,
          approvalStatus: 'open_window',
        });
      }

      latestDayRecordRef.current = saved;
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
      const savedEntry = findTeacherDayEntry(saved, teacher.id);
      return { updatedRecord: saved, entry: savedEntry };
    },
    [tenantId, selectedDate, authUser?.id, authUser?.name, authUser?.role, queryClient]
  );

  const handleManualStatusClick = async (teacher: User, status: TeacherAttendanceStatus) => {
    if (!ensureWindowOpen()) return;
    setSavingTeacherId(teacher.id);
    try {
      await persistTeacherStatus(teacher, status, 'manual');
      toast.success(`${teacher.name} marked ${STATUS_META[status].label}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save attendance.');
    } finally {
      setSavingTeacherId(null);
    }
  };

  const handleUndoTeacherEntry = useCallback(
    async (teacherId: string, teacherName?: string) => {
      if (!ensureWindowOpen()) return;
      const existingRecord = latestDayRecordRef.current;
      if (!existingRecord) return;
      setUndoingTeacherId(teacherId);
      try {
        const remaining = (existingRecord.records || []).filter((r) => r.studentId !== teacherId);
        const saved = await updateAttendance(existingRecord.id, {
          records: remaining,
          markedBy: authUser?.id || existingRecord.markedBy,
          markedByName: authUser?.name || existingRecord.markedByName,
        });
        latestDayRecordRef.current = saved;
        queryClient.invalidateQueries({ queryKey: ['attendance'] });
        setLastScanBanner((prev) =>
          prev && prev.teacherId === teacherId
            ? {
                tone: 'info',
                headline: `Undid check-in for ${teacherName || 'teacher'}`,
                detail: 'Status reverted to unmarked for this date.',
              }
            : prev
        );
        toast.info(`Removed attendance entry for ${teacherName || 'teacher'}.`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Could not undo check-in.');
      } finally {
        setUndoingTeacherId(null);
      }
    },
    [ensureWindowOpen, authUser?.id, authUser?.name, queryClient]
  );

  const processScannedCode = useCallback(
    async (rawCode: string, method: 'qr' | 'usb') => {
      const trimmed = (rawCode || '').trim();
      if (!trimmed || isProcessingScanRef.current) return;
      if (!ensureWindowOpen()) return;

      const resolved = resolveActiveTeacherByQrCode(trimmed, latestTeachersRef.current);
      const cooldownKey = (
        resolved.teacher?.id ||
        resolved.matchedCode ||
        trimmed.toUpperCase()
      ).trim();

      const now = Date.now();
      const lastScanAt = cooldownRef.current.get(cooldownKey) || 0;
      if (now - lastScanAt < DUPLICATE_COOLDOWN_MS) {
        if (method === 'usb') {
          setLastScanBanner({
            tone: 'info',
            headline: `Cooldown (3s): ${resolved.teacher?.name || cooldownKey}`,
            detail: 'Already scanned just now. Please wait 3 seconds before re-scanning.',
          });
        }
        return;
      }

      isProcessingScanRef.current = true;
      cooldownRef.current.set(cooldownKey, now);

      try {
        if (!resolved.teacher) {
          playWarningFeedback(soundModeRef.current);
          if (resolved.reason === 'not_teacher') {
            setLastScanBanner({
              tone: 'warning',
              headline: `Not a Teacher ID (${resolved.matchedCode})`,
              detail: 'This QR code belongs to a student or non-teaching account.',
            });
          } else if (resolved.reason === 'invalid_qr') {
            setLastScanBanner({
              tone: 'warning',
              headline: 'Unrecognized QR Payload',
              detail: 'Hold a valid Teacher ID Card QR steady inside the frame.',
            });
          } else {
            setLastScanBanner({
              tone: 'error',
              headline: `Teacher Not Found (${resolved.matchedCode})`,
              detail: 'No active teacher matches this Employee ID or QR code.',
            });
          }
          return;
        }

        const teacher = resolved.teacher;
        const empCode = resolveCanonicalCardRegNo(teacher, 'TCH');
        const existingEntry = findTeacherDayEntry(latestDayRecordRef.current, teacher.id);

        if (existingEntry && (existingEntry.status === 'present' || existingEntry.status === 'late')) {
          playDuplicateFeedback(soundModeRef.current);
          pushRecentScan({
            teacherId: teacher.id,
            teacherName: teacher.name,
            employeeCode: empCode,
            time: existingEntry.checkInTime || new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
            method: existingEntry.scanMethod || method,
            status: 'duplicate',
          });
          setLastScanBanner({
            tone: 'info',
            headline: `${teacher.name} already checked in`,
            detail: `Marked ${STATUS_META[existingEntry.status].label}${existingEntry.checkInTime ? ` at ${existingEntry.checkInTime}` : ''}.`,
            teacherId: teacher.id,
            teacherName: teacher.name,
            employeeCode: empCode,
            checkInTime: existingEntry.checkInTime,
            scanMethod: existingEntry.scanMethod || method,
            canUndo: true,
          });
          return;
        }

        const { entry } = await persistTeacherStatus(teacher, 'present', method);
        playWelcomeFeedback(teacher.name, soundModeRef.current);
        pushRecentScan({
          teacherId: teacher.id,
          teacherName: teacher.name,
          employeeCode: empCode,
          time: entry?.checkInTime || new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
          method,
          status: 'present',
        });
        setLastScanBanner({
          tone: 'success',
          headline: `Welcome, ${teacher.name}`,
          detail: `Marked Present via ${METHOD_LABEL[method] || method}${entry?.checkInTime ? ` at ${entry.checkInTime}` : ''}.`,
          teacherId: teacher.id,
          teacherName: teacher.name,
          employeeCode: empCode,
          checkInTime: entry?.checkInTime,
          scanMethod: method,
          canUndo: true,
        });
      } catch (err) {
        playWarningFeedback(soundModeRef.current);
        setLastScanBanner({
          tone: 'error',
          headline: 'Could not save attendance',
          detail: err instanceof Error ? err.message : 'Unexpected error while saving scan.',
        });
      } finally {
        isProcessingScanRef.current = false;
      }
    },
    [ensureWindowOpen, persistTeacherStatus, pushRecentScan]
  );

  const processScannedCodeRef = useRef(processScannedCode);
  useEffect(() => {
    processScannedCodeRef.current = processScannedCode;
  }, [processScannedCode]);

  const stopCameraStream = useCallback(() => {
    sessionIdRef.current += 1;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (trackEndedCleanupRef.current) {
      trackEndedCleanupRef.current();
      trackEndedCleanupRef.current = null;
    }
    stopMediaStreamTracks(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    isDecodingRef.current = false;
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  useEffect(() => {
    stopCameraStreamRef.current = stopCameraStream;
  }, [stopCameraStream]);

  useEffect(() => {
    if (!windowState.isOpen && isScannerOpen) {
      stopCameraStream();
      setIsScannerOpen(false);
    }
  }, [windowState.isOpen, isScannerOpen, stopCameraStream]);

  const startCameraAndScanner = useCallback(async () => {
    stopCameraStream();
    const mySessionId = ++sessionIdRef.current;

    if (!isScannerOpen || activeTab !== 'daily' || !cameraActive) {
      setCameraState('idle');
      return;
    }
    if (!getAttendanceWindowState().isOpen) {
      setIsScannerOpen(false);
      setCameraState('idle');
      setIsClosedDialogOpen(true);
      return;
    }

    unlockScannerAudio();

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCameraState('error');
      setCameraError('Camera unavailable. Use USB / Manual ID below.');
      return;
    }

    setCameraState('starting');
    setCameraError(null);

    try {
      let nativeDetector: NativeBarcodeDetector | null = null;
      if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
        const Ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor })
          .BarcodeDetector;
        if (Ctor) {
          try {
            const formats = Ctor.getSupportedFormats
              ? await Ctor.getSupportedFormats()
              : ['qr_code'];
            if (mySessionId !== sessionIdRef.current) return;
            if (formats.includes('qr_code')) {
              nativeDetector = new Ctor({ formats: ['qr_code'] });
            }
          } catch {
            nativeDetector = null;
          }
        }
      }
      if (mySessionId !== sessionIdRef.current) return;
      detectorRef.current = nativeDetector;
      setScannerEngine(nativeDetector ? 'BarcodeDetector' : 'jsQR');

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      if (mySessionId !== sessionIdRef.current) {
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
        const onEnded = () => {
          if (mySessionId !== sessionIdRef.current) return;
          stopCameraStream();
          setCameraState('error');
          setCameraError('Camera stopped. Tap Retry to resume.');
        };
        videoTrack.addEventListener('ended', onEnded);
        trackEndedCleanupRef.current = () => {
          videoTrack.removeEventListener('ended', onEnded);
        };
      }

      videoEl.srcObject = stream;
      await videoEl.play().catch(() => {});
      if (mySessionId !== sessionIdRef.current) {
        stopCameraStream();
        return;
      }

      if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
        try {
          const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & {
            torch?: boolean;
          };
          setTorchSupported(Boolean(caps?.torch));
        } catch {
          setTorchSupported(false);
        }
      }

      setCameraState('active');
      frameCounterRef.current = 0;

      const tick = (ts: number) => {
        if (mySessionId !== sessionIdRef.current || !streamRef.current || !videoRef.current) {
          return;
        }

        if (
          ts - lastFrameAtRef.current >= FRAME_INTERVAL_MS &&
          !isDecodingRef.current &&
          videoRef.current.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
          videoRef.current.videoWidth > 0 &&
          videoRef.current.videoHeight > 0
        ) {
          lastFrameAtRef.current = ts;
          isDecodingRef.current = true;
          const v = videoRef.current;
          const detector = detectorRef.current;

          if (detector) {
            detector
              .detect(v)
              .then((barcodes) => {
                if (mySessionId !== sessionIdRef.current) return;
                const raw = barcodes?.[0]?.rawValue?.trim();
                if (raw) {
                  void processScannedCodeRef.current(raw, 'qr');
                }
              })
              .catch(() => {
                detectorRef.current = null;
                setScannerEngine('jsQR');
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
                const frameIdx = (frameCounterRef.current += 1);
                const cropSide = Math.max(1, Math.round(Math.min(vw, vh) * 0.72));
                const sx = Math.max(0, Math.round((vw - cropSide) / 2));
                const sy = Math.max(0, Math.round((vh - cropSide) / 2));
                const roiSize = Math.min(640, cropSide);

                if (canvas.width !== roiSize) canvas.width = roiSize;
                if (canvas.height !== roiSize) canvas.height = roiSize;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (ctx) {
                  ctx.drawImage(v, sx, sy, cropSide, cropSide, 0, 0, roiSize, roiSize);
                  const roiData = ctx.getImageData(0, 0, roiSize, roiSize);
                  let decoded = jsQR(roiData.data, roiSize, roiSize, {
                    inversionAttempts: 'dontInvert',
                  });

                  if (!decoded?.data?.trim() && frameIdx % 3 === 0) {
                    const scale = Math.min(1, 900 / Math.max(vw, vh));
                    const fw = Math.max(1, Math.round(vw * scale));
                    const fh = Math.max(1, Math.round(vh * scale));
                    if (canvas.width !== fw) canvas.width = fw;
                    if (canvas.height !== fh) canvas.height = fh;
                    ctx.drawImage(v, 0, 0, fw, fh);
                    const fullData = ctx.getImageData(0, 0, fw, fh);
                    decoded = jsQR(fullData.data, fw, fh, {
                      inversionAttempts: 'attemptBoth',
                    });
                  }

                  if (decoded?.data?.trim()) {
                    void processScannedCodeRef.current(decoded.data, 'qr');
                  }
                }
              }
            } catch {
              /* ignore single frame decode error */
            } finally {
              isDecodingRef.current = false;
            }
          }
        }

        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    } catch (err) {
      if (mySessionId !== sessionIdRef.current) return;
      stopCameraStream();
      setCameraState('error');
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setCameraError('Camera permission denied. Enable access or use USB / Manual ID.');
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setCameraError('No camera found. Use USB / Manual ID below.');
      } else {
        setCameraError('Could not start camera. Retry or use Manual ID.');
      }
    }
  }, [isScannerOpen, activeTab, cameraActive, facingMode, stopCameraStream]);

  useEffect(() => {
    if (isScannerOpen && activeTab === 'daily' && cameraActive) {
      void startCameraAndScanner();
    } else {
      stopCameraStream();
      setCameraState('idle');
    }
    return () => {
      stopCameraStream();
    };
  }, [isScannerOpen, activeTab, cameraActive, facingMode, startCameraAndScanner, stopCameraStream]);

  useEffect(() => {
    return () => {
      stopScannerSpeech();
    };
  }, []);

  // Desktop USB wedge keyboard capture when scanner panel is open
  useEffect(() => {
    if (!isScannerOpen || activeTab !== 'daily') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
      const active = document.activeElement as HTMLElement | null;
      if (active) {
        if (active === usbInputRef.current) return;
        const tag = active.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) {
          return;
        }
        if ((tag === 'BUTTON' || tag === 'A') && e.key === ' ') return;
      }
      if (usbInputRef.current) {
        e.preventDefault();
        usbInputRef.current.focus();
        setManualCode((prev) => prev + e.key);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isScannerOpen, activeTab]);

  const handleToggleTorch = async () => {
    const [track] = streamRef.current?.getVideoTracks() || [];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      toast.error('Flashlight could not be toggled on this camera.');
    }
  };

  const handleSoundModeChange = (nextMode: ScannerSoundMode) => {
    unlockScannerAudio();
    soundModeRef.current = nextMode;
    setSoundMode(nextMode);
    setStoredScannerSoundMode(nextMode);
    testScannerWelcomeVoice(nextMode);
  };

  const handleManualCodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ensureWindowOpen()) return;
    unlockScannerAudio();
    const code = manualCode.trim();
    if (!code) return;
    setManualCode('');
    void processScannedCode(code, 'usb');
    requestAnimationFrame(() => usbInputRef.current?.focus());
  };

  // Tab 2: Monthly Payroll Summary & Pay Slips
  const updateTeacherAdjustment = (
    teacherId: string,
    field: keyof TeacherPayrollAdjustment,
    rawValue: string
  ) => {
    const parsed = parseNonNegativeInput(rawValue);
    setAdjustments((prev) => {
      const next: PayrollAdjustmentsMap = {
        ...prev,
        [teacherId]: {
          ...prev[teacherId],
          [field]: parsed,
        },
      };
      writePayrollAdjustments(tenantId, selectedMonth, next);
      return next;
    });
  };

  const monthlyRows = useMemo(() => {
    return activeTeachers.map((teacher) => {
      const summary = summarizeTeacherMonthAttendance(
        teacher.id,
        selectedMonth,
        teacherAttendanceRecords
      );
      const adj = adjustments[teacher.id] || {};
      const grossPay = adj.grossPay ?? teacher.monthlySalary ?? 0;
      const bestTeacherAllowance = adj.bestTeacherAllowance ?? teacher.defaultAllowance ?? 0;
      const insuranceDeduction = adj.insuranceDeduction ?? teacher.insuranceDeduction ?? 0;

      const paySlip = computeTeacherPaySlip({
        teacherId: teacher.id,
        teacherName: teacher.name,
        schoolId: teacher.schoolId,
        regNo: teacher.regNo,
        designation: teacher.designation,
        qualification: teacher.qualification,
        phone: teacher.whatsappPhone || teacher.phone,
        cnic: teacher.cnic,
        month: selectedMonth,
        grossPay,
        bestTeacherAllowance,
        insuranceDeduction,
        totalLeaves: summary.totalLeaves,
        freeLeaves: FREE_LEAVES_PER_MONTH,
        attendance: summary,
      });

      return { teacher, summary, paySlip, grossPay, bestTeacherAllowance, insuranceDeduction };
    });
  }, [activeTeachers, selectedMonth, teacherAttendanceRecords, adjustments]);

  const filteredMonthlyRows = useMemo(() => {
    if (!monthlySearch.trim()) return monthlyRows;
    return smartSearchFilter(monthlyRows, monthlySearch, (row) => [
      { value: row.teacher.name, weight: 1.5 },
      { value: row.teacher.regNo || '', weight: 1.5, isId: true },
      { value: row.teacher.schoolId || '', weight: 1.4, isId: true },
      { value: row.teacher.designation || '', weight: 1.1 },
    ]);
  }, [monthlyRows, monthlySearch]);

  const monthlyTotals = useMemo(() => {
    let totalGrossPay = 0;
    let totalBestAllowance = 0;
    let totalInsurance = 0;
    let totalDeductions = 0;
    let totalNetBalance = 0;
    let totalLeaveDeductions = 0;
    let teachersWithDeduction = 0;
    let totalPresentDays = 0;
    for (const row of monthlyRows) {
      totalGrossPay += row.paySlip.grossPay;
      totalBestAllowance += row.paySlip.bestTeacherAllowance;
      totalInsurance += row.paySlip.insuranceDeduction;
      totalDeductions += row.paySlip.totalDeductions;
      totalNetBalance += row.paySlip.netBalance;
      totalLeaveDeductions += row.paySlip.leaveDeduction;
      if (row.paySlip.leaveRuleApplied) teachersWithDeduction += 1;
      totalPresentDays += row.summary.presentDays;
    }
    return {
      totalGrossPay,
      totalBestAllowance,
      totalInsurance,
      totalDeductions,
      totalNetBalance,
      totalLeaveDeductions,
      teachersWithDeduction,
      totalPresentDays,
    };
  }, [monthlyRows]);

  const handleExportPayrollCsv = useCallback(() => {
    if (filteredMonthlyRows.length === 0) {
      toast.info('No payroll rows to export.');
      return;
    }
    const headers = [
      'Employee ID',
      'Teacher Name',
      'Designation',
      'Month',
      'Present',
      'Late',
      'Leave',
      'Absent',
      'Total Leaves',
      'Chargeable Leaves',
      'Gross Pay (PKR)',
      'Best Teacher Allowance (PKR)',
      'Leave Deduction (PKR)',
      'Insurance Deduction (PKR)',
      'Total Deductions (PKR)',
      'Net Balance Payable (PKR)',
    ];
    const rows = filteredMonthlyRows.map(({ teacher, summary, paySlip }) => [
      resolveCanonicalCardRegNo(teacher, 'TCH'),
      teacher.name,
      teacher.designation?.trim() || 'Teacher',
      selectedMonth,
      summary.presentDays,
      summary.lateDays,
      summary.leaveDays,
      summary.absentDays,
      summary.totalLeaves,
      paySlip.chargeableLeaves,
      paySlip.grossPay,
      paySlip.bestTeacherAllowance,
      paySlip.leaveDeduction,
      paySlip.insuranceDeduction,
      paySlip.totalDeductions,
      paySlip.netBalance,
    ]);
    const safeSlug = selectedMonth.replace(/[^0-9-]+/g, '');
    exportToCSV(`teacher_payroll_${safeSlug || 'month'}.csv`, headers, rows);
    toast.success(`Exported ${rows.length} teacher payroll row${rows.length === 1 ? '' : 's'} to CSV.`);
  }, [filteredMonthlyRows, selectedMonth]);

  const handleQuickWhatsAppSlip = useCallback(
    (slip: TeacherPaySlipBreakdown) => {
      const message = buildTeacherPaySlipWhatsAppMessage(slip, schoolName);
      void openWhatsApp({
        phone: slip.phone,
        message,
        recipientName: slip.teacherName,
      });
    },
    [schoolName]
  );

  if (!isAuthorized) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-4">
        <div className="max-w-sm w-full rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 shadow-lg p-6 text-center">
          <div className="mx-auto mb-3 h-12 w-12 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 flex items-center justify-center">
            <ShieldAlert className="h-6 w-6 text-rose-600 dark:text-rose-400" />
          </div>
          <h1 className="text-lg font-extrabold text-slate-900 dark:text-white tracking-tight">
            Access Restricted
          </h1>
          <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
            Principal, Vice Principal &amp; Accountant only.
          </p>
          <div className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-slate-100 dark:bg-slate-800 px-3 py-1 text-xs font-semibold text-slate-600 dark:text-slate-300">
            <Lock className="h-3.5 w-3.5" />
            <span>{authUser?.role || 'Guest'}</span>
          </div>
        </div>
      </div>
    );
  }

  const presentPct = dailyKpis.total > 0 ? (dailyKpis.present / dailyKpis.total) * 100 : 0;
  const latePct = dailyKpis.total > 0 ? (dailyKpis.late / dailyKpis.total) * 100 : 0;
  const leavePct = dailyKpis.total > 0 ? (dailyKpis.leave / dailyKpis.total) * 100 : 0;
  const absentPct = dailyKpis.total > 0 ? (dailyKpis.absent / dailyKpis.total) * 100 : 0;
  const isTodaySelected = selectedDate === todayLocalYmd();

  const dailyKpiTiles: Array<{
    id: DailyStatusFilter;
    label: string;
    value: number;
    dotClass: string;
    valueClass: string;
    activeRing: string;
  }> = [
    {
      id: 'all',
      label: 'Total',
      value: dailyKpis.total,
      dotClass: 'bg-slate-500 dark:bg-slate-400',
      valueClass: 'text-slate-900 dark:text-white',
      activeRing: 'ring-2 ring-slate-900 dark:ring-white border-slate-400 dark:border-slate-500',
    },
    {
      id: 'present',
      label: 'Present',
      value: dailyKpis.present,
      dotClass: 'bg-emerald-500',
      valueClass: 'text-emerald-700 dark:text-emerald-400',
      activeRing: 'ring-2 ring-emerald-500 border-emerald-400 dark:border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/30',
    },
    {
      id: 'late',
      label: 'Late',
      value: dailyKpis.late,
      dotClass: 'bg-amber-500',
      valueClass: 'text-amber-600 dark:text-amber-400',
      activeRing: 'ring-2 ring-amber-500 border-amber-400 dark:border-amber-600 bg-amber-50/70 dark:bg-amber-950/30',
    },
    {
      id: 'leave',
      label: 'Leave',
      value: dailyKpis.leave,
      dotClass: 'bg-sky-500',
      valueClass: 'text-sky-700 dark:text-sky-400',
      activeRing: 'ring-2 ring-sky-500 border-sky-400 dark:border-sky-600 bg-sky-50/70 dark:bg-sky-950/30',
    },
    {
      id: 'absent',
      label: 'Absent',
      value: dailyKpis.absent,
      dotClass: 'bg-rose-500',
      valueClass: 'text-rose-700 dark:text-rose-400',
      activeRing: 'ring-2 ring-rose-500 border-rose-400 dark:border-rose-600 bg-rose-50/70 dark:bg-rose-950/30',
    },
    {
      id: 'unmarked',
      label: 'Unmarked',
      value: dailyKpis.unmarked,
      dotClass: 'bg-slate-300 dark:bg-slate-600',
      valueClass: 'text-slate-600 dark:text-slate-300',
      activeRing: 'ring-2 ring-slate-500 border-slate-400 dark:border-slate-600 bg-slate-100/80 dark:bg-slate-800/80',
    },
  ];

  return (
    <div className="space-y-4 sm:space-y-5 pb-8 min-w-0">
      {/* ==================== COMPACT HEADER ==================== */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-800/90 bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950 text-white shadow-lg p-3.5 sm:p-5">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-20 -right-16 h-56 w-56 rounded-full bg-[radial-gradient(circle,rgba(16,185,129,0.22)_0%,transparent_70%)]"
        />

        <div className="relative z-10 space-y-3">
          {/* Top Row: Title + Compact Action Buttons */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
            <h1 className="text-lg sm:text-2xl font-black tracking-tight text-white truncate">
              Teacher Attendance
            </h1>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 flex-wrap">
              {!isVicePrincipal && (
                <Link
                  to={`/${roleBasePath}/teacher-cards`}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 px-3 py-1.5 text-xs font-bold text-white transition-colors min-h-[36px] whitespace-nowrap"
                >
                  <IdCard className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
                  <span>ID Cards</span>
                </Link>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label="Refresh"
                title="Refresh"
                onClick={() => {
                  void usersQuery.refetch();
                  void attendanceQuery.refetch();
                }}
                disabled={usersQuery.isFetching || attendanceQuery.isFetching}
                className="bg-white/10 hover:bg-white/20 text-white border-white/15 font-bold gap-1.5 rounded-xl min-h-[36px] px-2.5 sm:px-3"
              >
                <RefreshCw
                  className={cn(
                    'h-3.5 w-3.5',
                    (usersQuery.isFetching || attendanceQuery.isFetching) && 'animate-spin'
                  )}
                />
                <span className="hidden sm:inline">Refresh</span>
              </Button>
              {activeTab === 'daily' && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    if (isScannerOpen) {
                      setIsScannerOpen(false);
                      return;
                    }
                    if (!ensureWindowOpen()) return;
                    unlockScannerAudio();
                    setIsScannerOpen(true);
                  }}
                  className={cn(
                    'rounded-xl text-xs font-extrabold gap-1.5 min-h-[36px] px-3 sm:px-3.5 transition-all whitespace-nowrap',
                    isScannerOpen
                      ? 'bg-slate-800 hover:bg-slate-700 text-white border border-slate-600'
                      : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md shadow-emerald-500/25'
                  )}
                >
                  {isScannerOpen ? <X className="h-3.5 w-3.5" /> : <QrCode className="h-3.5 w-3.5" />}
                  <span>{isScannerOpen ? 'Close' : 'QR Scanner'}</span>
                </Button>
              )}
            </div>
          </div>

          {/* Slim Progress Bar */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px] font-bold tabular-nums">
              <span className="text-slate-200">
                {markedCount}/{dailyKpis.total} Marked
              </span>
              <span className="text-emerald-400 font-black">{markedPct}%</span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-800/90 overflow-hidden flex">
              {presentPct > 0 && (
                <div
                  className="h-full bg-emerald-400 transition-all duration-500"
                  style={{ width: `${presentPct}%` }}
                />
              )}
              {latePct > 0 && (
                <div
                  className="h-full bg-amber-400 transition-all duration-500"
                  style={{ width: `${latePct}%` }}
                />
              )}
              {leavePct > 0 && (
                <div
                  className="h-full bg-sky-400 transition-all duration-500"
                  style={{ width: `${leavePct}%` }}
                />
              )}
              {absentPct > 0 && (
                <div
                  className="h-full bg-rose-400 transition-all duration-500"
                  style={{ width: `${absentPct}%` }}
                />
              )}
            </div>
          </div>

          {/* Compact Segmented Tabs */}
          <div className="flex w-full sm:inline-flex sm:w-auto rounded-xl bg-slate-950/50 p-1 border border-white/10 gap-1 overflow-x-auto overscroll-x-contain">
            <button
              type="button"
              onClick={() => setActiveTab('daily')}
              className={cn(
                'inline-flex flex-1 sm:flex-none items-center justify-center gap-1.5 rounded-lg px-2.5 sm:px-3.5 py-2 text-[11px] sm:text-xs font-bold transition-all cursor-pointer whitespace-nowrap min-h-[36px]',
                activeTab === 'daily'
                  ? 'bg-emerald-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white hover:bg-white/10'
              )}
            >
              <QrCode className="h-3.5 w-3.5 shrink-0" />
              <span>Daily</span>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[10px] font-black tabular-nums leading-none',
                  activeTab === 'daily'
                    ? 'bg-slate-950/15 text-slate-950'
                    : 'bg-white/10 text-emerald-300'
                )}
              >
                {markedCount}/{dailyKpis.total}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('monthly')}
              className={cn(
                'inline-flex flex-[1.5] sm:flex-none items-center justify-center gap-1.5 rounded-lg px-2.5 sm:px-3.5 py-2 text-[11px] sm:text-xs font-bold transition-all cursor-pointer whitespace-nowrap min-h-[36px]',
                activeTab === 'monthly'
                  ? 'bg-emerald-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white hover:bg-white/10'
              )}
            >
              <Receipt className="h-3.5 w-3.5 shrink-0" />
              <span>Monthly &amp; Slips</span>
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.5 text-[10px] font-black tabular-nums leading-none',
                  activeTab === 'monthly'
                    ? 'bg-slate-950/15 text-slate-950'
                    : 'bg-white/10 text-emerald-300'
                )}
              >
                {formatMoneyExact(monthlyTotals.totalNetBalance)}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* ==================== TAB 1: DAILY QR ATTENDANCE ==================== */}
      {activeTab === 'daily' && (
        <div className="space-y-3.5 sm:space-y-4 min-w-0">
          {!windowState.isOpen && (
            <div className="rounded-xl border border-amber-300/80 dark:border-amber-700/70 bg-amber-50/90 dark:bg-amber-950/40 px-3 py-2 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0 text-amber-900 dark:text-amber-200 font-semibold">
                <Lock className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400 shrink-0" />
                <span className="truncate tabular-nums">
                  Closed · Open {ATTENDANCE_WINDOW_START_LABEL} – {ATTENDANCE_WINDOW_END_LABEL}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsClosedDialogOpen(true)}
                className="shrink-0 rounded-lg bg-amber-200/70 hover:bg-amber-200 dark:bg-amber-900/60 dark:hover:bg-amber-800/70 px-2.5 py-1 text-[11px] font-bold text-amber-950 dark:text-amber-100 transition-colors cursor-pointer"
              >
                Details
              </button>
            </div>
          )}
          {/* Date Toolbar */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs p-2.5 sm:p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedDate((prev) => shiftLocalYmd(prev, -1))}
                  aria-label="Previous day"
                  className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 transition-colors cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-1.5 px-1.5 sm:px-2">
                  <Calendar className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <input
                    id="teacher-attendance-date"
                    type="date"
                    aria-label="Attendance date"
                    value={selectedDate}
                    onChange={(e) => {
                      if (e.target.value) setSelectedDate(e.target.value);
                    }}
                    className="bg-transparent text-xs sm:text-sm font-bold text-slate-900 dark:text-white tabular-nums focus:outline-none cursor-pointer max-w-[132px] sm:max-w-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedDate((prev) => shiftLocalYmd(prev, 1))}
                  aria-label="Next day"
                  className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 transition-colors cursor-pointer"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>

              {!isTodaySelected && (
                <button
                  type="button"
                  onClick={() => setSelectedDate(todayLocalYmd())}
                  className="inline-flex items-center rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors cursor-pointer whitespace-nowrap"
                >
                  Today
                </button>
              )}
            </div>

            {dailyKpis.unmarked > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isBulkMarking}
                onClick={() => void handleBulkMarkUnmarkedPresent()}
                className="rounded-xl border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 text-xs font-bold gap-1.5 min-h-[36px] whitespace-nowrap"
              >
                {isBulkMarking ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <UserCheck className="h-3.5 w-3.5" />
                )}
                <span className="tabular-nums">
                  Mark All Present ({dailyKpis.unmarked})
                </span>
              </Button>
            )}
          </div>

          {/* Clickable 3×2 Mobile / 6-col Desktop KPI Strip */}
          <div className="grid grid-cols-3 lg:grid-cols-6 gap-2 sm:gap-2.5">
            {dailyKpiTiles.map((tile) => {
              const isSelected = dailyFilter === tile.id;
              return (
                <button
                  key={tile.id}
                  type="button"
                  onClick={() =>
                    setDailyFilter((prev) => (prev === tile.id && tile.id !== 'all' ? 'all' : tile.id))
                  }
                  aria-pressed={isSelected}
                  className={cn(
                    'text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 sm:p-3 shadow-xs transition-all hover:shadow-sm cursor-pointer min-w-0',
                    isSelected && tile.activeRing
                  )}
                >
                  <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
                    <span className={cn('h-1.5 w-1.5 rounded-full shrink-0', tile.dotClass)} />
                    <span className="truncate">{tile.label}</span>
                  </div>
                  <div className={cn('mt-1 text-xl sm:text-2xl font-black tabular-nums leading-none', tile.valueClass)}>
                    {tile.value}
                  </div>
                </button>
              );
            })}
          </div>

          {/* QR Scanner Panel */}
          {isScannerOpen && (
            <section className="rounded-2xl border border-slate-800 bg-white dark:bg-slate-900 shadow-lg overflow-hidden">
              <div className="px-3.5 sm:px-4 py-2.5 bg-gradient-to-r from-slate-900 via-slate-900 to-emerald-950 text-white border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <QrCode className="h-4 w-4 text-emerald-400 shrink-0" />
                  <h2 className="text-xs sm:text-sm font-extrabold text-white whitespace-nowrap">
                    QR Scanner
                  </h2>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider border',
                      cameraState === 'active'
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                        : cameraState === 'starting'
                          ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                          : 'bg-slate-800 border-slate-700 text-slate-300'
                    )}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        cameraState === 'active'
                          ? 'bg-emerald-400 animate-pulse'
                          : cameraState === 'starting'
                            ? 'bg-amber-400'
                            : 'bg-slate-400'
                      )}
                    />
                    {cameraState === 'active' ? 'Live' : cameraState === 'starting' ? 'Starting' : 'Paused'}
                  </span>
                  <span className="hidden sm:inline-flex items-center rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-mono text-emerald-300/90">
                    {scannerEngine}
                  </span>
                </div>

                {/* Audio Mode Switcher + Icon-Only Test */}
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: 'voice', label: 'Voice', icon: Volume2 },
                      { id: 'chime', label: 'Chime', icon: Volume2 },
                      { id: 'mute', label: 'Mute', icon: VolumeX },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active =
                      soundMode === opt.id || (opt.id === 'voice' && soundMode === 'voice_chime');
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleSoundModeChange(opt.id)}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold border transition-colors cursor-pointer min-h-[30px]',
                          active
                            ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                            : 'bg-slate-800/80 text-slate-300 border-slate-700 hover:border-emerald-500/60 hover:text-white'
                        )}
                      >
                        <Icon className="h-3 w-3 shrink-0" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    aria-label="Test sound"
                    title="Test sound"
                    onClick={() => {
                      unlockScannerAudio();
                      const played = testScannerWelcomeVoice(soundMode);
                      if (!played) {
                        toast.info('Audio is muted.');
                      }
                    }}
                    className="h-[30px] w-[30px] inline-flex items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 transition-colors cursor-pointer"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="p-3.5 sm:p-4 grid grid-cols-1 lg:grid-cols-12 gap-3.5 sm:gap-4 items-start">
                {/* Camera Viewport */}
                <div className="lg:col-span-6 space-y-2.5">
                  <div className="relative aspect-[4/3] w-full rounded-xl overflow-hidden bg-slate-950 border border-slate-800">
                    <video
                      ref={videoRef}
                      playsInline
                      muted
                      autoPlay
                      className="h-full w-full object-cover"
                    />
                    <canvas ref={canvasRef} className="hidden" />

                    {cameraState === 'active' && (
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                        <div className="relative h-44 w-44 sm:h-52 sm:w-52 rounded-2xl shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]">
                          <span className="absolute -top-0.5 -left-0.5 h-7 w-7 rounded-tl-xl border-t-[3px] border-l-[3px] border-emerald-400" />
                          <span className="absolute -top-0.5 -right-0.5 h-7 w-7 rounded-tr-xl border-t-[3px] border-r-[3px] border-emerald-400" />
                          <span className="absolute -bottom-0.5 -left-0.5 h-7 w-7 rounded-bl-xl border-b-[3px] border-l-[3px] border-emerald-400" />
                          <span className="absolute -bottom-0.5 -right-0.5 h-7 w-7 rounded-br-xl border-b-[3px] border-r-[3px] border-emerald-400" />
                          <div className="absolute inset-x-3 top-1/2 -translate-y-1/2 h-0.5 rounded-full bg-gradient-to-r from-transparent via-emerald-400 to-transparent shadow-[0_0_10px_rgba(52,211,153,0.9)] animate-pulse" />
                        </div>
                      </div>
                    )}

                    {(cameraState === 'idle' || cameraState === 'starting' || cameraState === 'error') && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center bg-slate-950/92 text-slate-200 gap-2">
                        {cameraState === 'starting' ? (
                          <>
                            <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
                            <span className="text-xs font-semibold">Starting camera...</span>
                          </>
                        ) : cameraState === 'error' ? (
                          <>
                            <CameraOff className="h-7 w-7 text-amber-400" />
                            <p className="text-xs font-medium text-slate-300 max-w-xs">
                              {cameraError}
                            </p>
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => {
                                setCameraActive(true);
                                void startCameraAndScanner();
                              }}
                              className="rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-extrabold gap-1.5"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              Retry
                            </Button>
                          </>
                        ) : (
                          <>
                            <CameraOff className="h-7 w-7 text-slate-500" />
                            <span className="text-xs font-semibold text-slate-400">Paused</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Camera Controls */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setCameraActive((prev) => !prev)}
                      className="rounded-xl text-xs font-bold gap-1.5 min-h-[34px]"
                    >
                      {cameraActive ? <CameraOff className="h-3.5 w-3.5" /> : <Camera className="h-3.5 w-3.5" />}
                      <span>{cameraActive ? 'Pause' : 'Start'}</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))
                      }
                      className="rounded-xl text-xs font-bold gap-1.5 min-h-[34px]"
                    >
                      <SwitchCamera className="h-3.5 w-3.5" />
                      <span>Flip</span>
                    </Button>
                    {torchSupported && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleToggleTorch()}
                        className="rounded-xl text-xs font-bold gap-1.5 min-h-[34px]"
                      >
                        {torchOn ? <FlashlightOff className="h-3.5 w-3.5" /> : <Flashlight className="h-3.5 w-3.5" />}
                        <span>{torchOn ? 'Flash Off' : 'Flash'}</span>
                      </Button>
                    )}
                  </div>
                </div>

                {/* USB / Manual Input + Result + Recent */}
                <div className="lg:col-span-6 space-y-3">
                  <form
                    onSubmit={handleManualCodeSubmit}
                    className="space-y-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3"
                  >
                    <label
                      htmlFor="teacher-usb-scan-input"
                      className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300"
                    >
                      <Keyboard className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>USB / Manual ID</span>
                    </label>
                    <div className="flex gap-2">
                      <Input
                        ref={usbInputRef}
                        id="teacher-usb-scan-input"
                        value={manualCode}
                        onChange={(e) => setManualCode(e.target.value)}
                        placeholder="TCH001..."
                        autoComplete="off"
                        className="rounded-xl font-mono font-bold text-sm border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 min-w-0"
                      />
                      <Button
                        type="submit"
                        className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs px-4 shrink-0 min-h-[38px]"
                      >
                        Mark
                      </Button>
                    </div>
                  </form>

                  {/* Scan Result Banner */}
                  {lastScanBanner ? (
                    <div
                      className={cn(
                        'rounded-xl border p-3.5 space-y-2 transition-all',
                        lastScanBanner.tone === 'success' &&
                          'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-100',
                        lastScanBanner.tone === 'info' &&
                          'bg-sky-50 dark:bg-sky-950/40 border-sky-300 dark:border-sky-800 text-sky-900 dark:text-sky-100',
                        lastScanBanner.tone === 'warning' &&
                          'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-100',
                        lastScanBanner.tone === 'error' &&
                          'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-100'
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0">
                          {lastScanBanner.tone === 'success' ? (
                            <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                          ) : lastScanBanner.tone === 'info' ? (
                            <Info className="h-5 w-5 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          )}
                          <div className="min-w-0">
                            <div className="text-sm font-black truncate">
                              {lastScanBanner.headline}
                            </div>
                            <p className="text-xs opacity-90">{lastScanBanner.detail}</p>
                          </div>
                        </div>

                        {lastScanBanner.canUndo && lastScanBanner.teacherId && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={undoingTeacherId === lastScanBanner.teacherId}
                            onClick={() =>
                              void handleUndoTeacherEntry(
                                lastScanBanner.teacherId!,
                                lastScanBanner.teacherName
                              )
                            }
                            className="rounded-lg text-xs font-bold gap-1 shrink-0 bg-white/80 dark:bg-slate-900/70 h-8 px-2.5"
                          >
                            {undoingTeacherId === lastScanBanner.teacherId ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Undo2 className="h-3.5 w-3.5" />
                            )}
                            <span>Undo</span>
                          </Button>
                        )}
                      </div>

                      {lastScanBanner.employeeCode && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-current/10 text-[11px] font-bold">
                          <span className="font-mono px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/60 tabular-nums">
                            {lastScanBanner.employeeCode}
                          </span>
                          {lastScanBanner.scanMethod && (
                            <span className="px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/60">
                              {METHOD_LABEL[lastScanBanner.scanMethod] || lastScanBanner.scanMethod}
                            </span>
                          )}
                          {lastScanBanner.checkInTime && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/60 tabular-nums">
                              <Clock className="h-3 w-3" />
                              {lastScanBanner.checkInTime}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/30 px-4 py-3.5 flex items-center justify-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
                      <QrCode className="h-4 w-4 text-emerald-500/80 shrink-0" />
                      <span>Scan a teacher QR card</span>
                    </div>
                  )}

                  {/* Recent Scans */}
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Recent Scans
                      </span>
                      <span className="text-[10px] font-bold text-slate-400 tabular-nums">
                        {recentScans.length}/5
                      </span>
                    </div>
                    {recentScans.length === 0 ? (
                      <p className="text-[11px] text-slate-400 dark:text-slate-500 py-0.5">
                        No scans yet
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800">
                        {recentScans.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-2 py-1.5 text-xs"
                          >
                            <div className="min-w-0 flex items-center gap-1.5">
                              <span
                                className={cn(
                                  'h-1.5 w-1.5 rounded-full shrink-0',
                                  item.status === 'duplicate' ? 'bg-sky-500' : 'bg-emerald-500'
                                )}
                              />
                              <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                                {item.teacherName}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span
                                className={cn(
                                  'rounded border px-1.5 py-0.5 text-[9px] font-bold',
                                  METHOD_BADGE_CLASS[item.method] || METHOD_BADGE_CLASS.manual
                                )}
                              >
                                {METHOD_LABEL[item.method] || item.method}
                              </span>
                              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                {item.time}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* ==================== TEACHER REGISTER ==================== */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
            <div className="p-3 sm:p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                  Register
                </h2>
                <span className="rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-mono font-bold text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                  {selectedDate}
                </span>
                {dailyFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setDailyFilter('all')}
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
                  >
                    <span className="capitalize">{dailyFilter}</span>
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
              <div className="w-full sm:w-64 shrink-0">
                <SearchBar
                  value={dailySearch}
                  onChange={setDailySearch}
                  placeholder="Search name, ID..."
                />
              </div>
            </div>

            {usersQuery.isLoading || attendanceQuery.isLoading ? (
              <div className="p-10 flex items-center justify-center gap-2.5 text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin text-emerald-600" />
                <span className="text-sm font-semibold">Loading...</span>
              </div>
            ) : filteredDailyTeachers.length === 0 ? (
              <EmptyState
                icon={Users}
                title="No teachers found"
                description="Clear search or filter to view staff."
              />
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden lg:block overflow-x-auto overscroll-x-contain">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-800/50 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 pl-4 pr-3">Teacher</th>
                        <th className="py-2.5 px-3">ID</th>
                        <th className="py-2.5 px-3">Designation</th>
                        <th className="py-2.5 px-3">Time</th>
                        <th className="py-2.5 px-3">Method</th>
                        <th className="py-2.5 pl-3 pr-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-sm">
                      {filteredDailyTeachers.map((teacher) => {
                        const entry = findTeacherDayEntry(selectedDayRecord, teacher.id);
                        const empCode = resolveCanonicalCardRegNo(teacher, 'TCH');
                        const isBusy = savingTeacherId === teacher.id;
                        const isUndoing = undoingTeacherId === teacher.id;
                        const photoSrc = sanitizeCardAssetUri(teacher.profilePic) || undefined;

                        return (
                          <tr
                            key={teacher.id}
                            className="hover:bg-slate-50/80 dark:hover:bg-slate-800/35 transition-colors"
                          >
                            <td className="py-2.5 pl-4 pr-3">
                              <div className="flex items-center gap-3 min-w-0">
                                <StudentAvatar
                                  name={teacher.name}
                                  src={photoSrc}
                                  className="h-9 w-9 rounded-full ring-2 ring-emerald-500/30 shrink-0 object-cover"
                                  fallbackClassName="bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 font-black text-xs"
                                />
                                <div className="min-w-0">
                                  <div className="font-bold text-slate-900 dark:text-white truncate">
                                    {teacher.name}
                                  </div>
                                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate tabular-nums">
                                    {formatPkPhone(teacher.whatsappPhone || teacher.phone) || teacher.phone || '—'}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => handleCopyEmpCode(empCode)}
                                title={`Copy ${empCode}`}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/80 dark:border-emerald-800/80 px-2 py-0.5 font-mono text-[11px] font-extrabold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors cursor-pointer tabular-nums"
                              >
                                <span>{empCode}</span>
                                {copiedEmpId === empCode ? (
                                  <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                  <Copy className="h-3 w-3 opacity-60" />
                                )}
                              </button>
                            </td>
                            <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 text-xs font-medium">
                              {teacher.designation?.trim() || 'Teacher'}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                              {entry?.checkInTime ? (
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="h-3 w-3 text-emerald-500" />
                                  {entry.checkInTime}
                                </span>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              {entry?.scanMethod ? (
                                <span
                                  className={cn(
                                    'inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold',
                                    METHOD_BADGE_CLASS[entry.scanMethod] || METHOD_BADGE_CLASS.manual
                                  )}
                                >
                                  {METHOD_LABEL[entry.scanMethod] || entry.scanMethod}
                                </span>
                              ) : (
                                <span className="text-xs text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-2.5 pl-3 pr-4">
                              <div className="flex items-center justify-end gap-1">
                                {(['present', 'late', 'leave', 'absent'] as TeacherAttendanceStatus[]).map(
                                  (status) => {
                                    const active = entry?.status === status;
                                    return (
                                      <button
                                        key={status}
                                        type="button"
                                        disabled={isBusy || isUndoing}
                                        title={STATUS_META[status].label}
                                        aria-label={`Mark ${teacher.name} ${STATUS_META[status].label}`}
                                        onClick={() => void handleManualStatusClick(teacher, status)}
                                        className={cn(
                                          'rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition-all disabled:opacity-50 cursor-pointer min-w-[36px]',
                                          active
                                            ? STATUS_META[status].activeClass
                                            : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:border-slate-400'
                                        )}
                                      >
                                        <span className="xl:hidden">{STATUS_META[status].short}</span>
                                        <span className="hidden xl:inline">{STATUS_META[status].label}</span>
                                      </button>
                                    );
                                  }
                                )}
                                {entry && (
                                  <button
                                    type="button"
                                    disabled={isUndoing || isBusy}
                                    onClick={() => void handleUndoTeacherEntry(teacher.id, teacher.name)}
                                    title="Undo"
                                    aria-label={`Undo attendance for ${teacher.name}`}
                                    className="ml-1 h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-300 dark:hover:border-rose-800 flex items-center justify-center transition-colors disabled:opacity-50 cursor-pointer"
                                  >
                                    {isUndoing ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Undo2 className="h-3.5 w-3.5" />
                                    )}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile & Tablet Cards (44px touch targets) */}
                <div className="lg:hidden divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredDailyTeachers.map((teacher) => {
                    const entry = findTeacherDayEntry(selectedDayRecord, teacher.id);
                    const empCode = resolveCanonicalCardRegNo(teacher, 'TCH');
                    const formattedPhone =
                      formatPkPhone(teacher.whatsappPhone || teacher.phone) || teacher.phone || '';
                    const isBusy = savingTeacherId === teacher.id;
                    const isUndoing = undoingTeacherId === teacher.id;
                    const photoSrc = sanitizeCardAssetUri(teacher.profilePic) || undefined;

                    return (
                      <div key={teacher.id} className="p-3.5 space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <StudentAvatar
                              name={teacher.name}
                              src={photoSrc}
                              className="h-10 w-10 rounded-full ring-2 ring-emerald-500/30 shrink-0 object-cover"
                              fallbackClassName="bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 font-black text-xs"
                            />
                            <div className="min-w-0">
                              <div className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                                {teacher.name}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                                <span className="truncate">{teacher.designation?.trim() || 'Teacher'}</span>
                                <button
                                  type="button"
                                  onClick={() => handleCopyEmpCode(empCode)}
                                  className="inline-flex items-center gap-1 rounded bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-300 tabular-nums"
                                >
                                  {empCode}
                                  {copiedEmpId === empCode ? (
                                    <Check className="h-2.5 w-2.5" />
                                  ) : (
                                    <Copy className="h-2.5 w-2.5 opacity-60" />
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {entry ? (
                              <span
                                className={cn(
                                  'rounded-full border px-2 py-0.5 text-[10px] font-bold',
                                  STATUS_META[entry.status].badgeClass
                                )}
                              >
                                {STATUS_META[entry.status].label}
                              </span>
                            ) : (
                              <span className="rounded-full border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                                Unmarked
                              </span>
                            )}
                            {entry && (
                              <button
                                type="button"
                                disabled={isUndoing || isBusy}
                                onClick={() => void handleUndoTeacherEntry(teacher.id, teacher.name)}
                                aria-label={`Undo attendance for ${teacher.name}`}
                                className="h-7 w-7 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-500 hover:text-rose-600 flex items-center justify-center"
                              >
                                {isUndoing ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Undo2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>

                        {(formattedPhone || entry?.checkInTime || entry?.scanMethod) && (
                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                            {formattedPhone && (
                              <span className="inline-flex items-center gap-1">
                                <Phone className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                                {formattedPhone}
                              </span>
                            )}
                            {entry?.checkInTime && (
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                                {entry.checkInTime}
                              </span>
                            )}
                            {entry?.scanMethod && (
                              <span
                                className={cn(
                                  'rounded border px-1.5 py-0.5 font-sans text-[10px] font-bold',
                                  METHOD_BADGE_CLASS[entry.scanMethod] || METHOD_BADGE_CLASS.manual
                                )}
                              >
                                {METHOD_LABEL[entry.scanMethod] || entry.scanMethod}
                              </span>
                            )}
                          </div>
                        )}

                        <div className="grid grid-cols-4 gap-1.5">
                          {(['present', 'late', 'leave', 'absent'] as TeacherAttendanceStatus[]).map(
                            (status) => {
                              const active = entry?.status === status;
                              return (
                                <button
                                  key={status}
                                  type="button"
                                  disabled={isBusy || isUndoing}
                                  onClick={() => void handleManualStatusClick(teacher, status)}
                                  className={cn(
                                    'min-h-[44px] rounded-xl border text-xs font-extrabold transition-all disabled:opacity-50 cursor-pointer',
                                    active
                                      ? STATUS_META[status].activeClass
                                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 active:scale-[0.98]'
                                  )}
                                >
                                  {STATUS_META[status].short}
                                </button>
                              );
                            }
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* ==================== TAB 2: MONTHLY SUMMARY & PAY SLIPS ==================== */}
      {activeTab === 'monthly' && (
        <div className="space-y-3.5 sm:space-y-4 min-w-0">
          {/* Compact Policy, Month & CSV Bar */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs p-2.5 sm:p-3 flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1 text-[11px] font-bold text-emerald-800 dark:text-emerald-300 whitespace-nowrap">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>1 Free Leave • Pay ÷ 30</span>
            </span>

            <div className="flex items-center gap-2 shrink-0">
              <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedMonth((prev) => shiftLocalYm(prev, -1))}
                  aria-label="Previous month"
                  className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 transition-colors cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-1.5 px-1.5 sm:px-2">
                  <Calendar className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <input
                    id="teacher-payroll-month"
                    type="month"
                    aria-label="Payroll month"
                    value={selectedMonth}
                    onChange={(e) => {
                      if (e.target.value) setSelectedMonth(e.target.value);
                    }}
                    className="bg-transparent text-xs sm:text-sm font-bold text-slate-900 dark:text-white tabular-nums focus:outline-none cursor-pointer max-w-[125px] sm:max-w-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedMonth((prev) => shiftLocalYm(prev, 1))}
                  aria-label="Next month"
                  className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700 transition-colors cursor-pointer"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>

              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleExportPayrollCsv}
                className="rounded-xl border-slate-300 dark:border-slate-700 font-bold text-xs gap-1.5 min-h-[36px] px-2.5 sm:px-3 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>CSV</span>
              </Button>
            </div>
          </div>

          {/* 4 Compact Payroll KPI Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
            <div className="rounded-xl sm:rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 sm:p-4 shadow-xs min-w-0">
              <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Wallet className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                <span>Gross</span>
              </div>
              <div className="mt-1 text-base sm:text-2xl font-black text-slate-900 dark:text-white tabular-nums truncate">
                {formatMoneyExact(monthlyTotals.totalGrossPay)}
              </div>
            </div>

            <div className="rounded-xl sm:rounded-2xl border border-sky-200/90 dark:border-sky-900/60 bg-sky-50/60 dark:bg-sky-950/25 p-3 sm:p-4 shadow-xs min-w-0">
              <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-sky-700 dark:text-sky-300 flex items-center gap-1.5">
                <TrendingUp className="h-3.5 w-3.5 shrink-0" />
                <span>Allowances</span>
              </div>
              <div className="mt-1 text-base sm:text-2xl font-black text-sky-800 dark:text-sky-200 tabular-nums truncate">
                {formatMoneyExact(monthlyTotals.totalBestAllowance)}
              </div>
            </div>

            <div className="rounded-xl sm:rounded-2xl border border-rose-200/90 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/25 p-3 sm:p-4 shadow-xs min-w-0">
              <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                <TrendingDown className="h-3.5 w-3.5 shrink-0" />
                <span>Deductions</span>
              </div>
              <div className="mt-1 text-base sm:text-2xl font-black text-rose-700 dark:text-rose-200 tabular-nums truncate">
                {formatMoneyExact(monthlyTotals.totalDeductions)}
              </div>
            </div>

            <div className="relative overflow-hidden rounded-xl sm:rounded-2xl border border-emerald-500/40 bg-gradient-to-br from-emerald-600 via-emerald-700 to-teal-800 text-white p-3 sm:p-4 shadow-md min-w-0">
              <div className="relative z-10">
                <div className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-emerald-100 flex items-center gap-1.5">
                  <Receipt className="h-3.5 w-3.5 shrink-0" />
                  <span>Net Payable</span>
                </div>
                <div className="mt-1 text-base sm:text-2xl font-black text-white tabular-nums truncate">
                  {formatMoneyExact(monthlyTotals.totalNetBalance)}
                </div>
              </div>
            </div>
          </div>

          {/* Payroll Table & Mobile Cards */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
            <div className="p-3 sm:p-4 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                {formatPayrollMonthLabel(selectedMonth)}
              </h2>
              <div className="w-full sm:w-64 shrink-0">
                <SearchBar
                  value={monthlySearch}
                  onChange={setMonthlySearch}
                  placeholder="Search name, ID..."
                />
              </div>
            </div>

            {usersQuery.isLoading || attendanceQuery.isLoading ? (
              <div className="p-10 flex items-center justify-center gap-2.5 text-slate-500">
                <Loader2 className="h-5 w-5 animate-spin text-emerald-600" />
                <span className="text-sm font-semibold">Loading...</span>
              </div>
            ) : filteredMonthlyRows.length === 0 ? (
              <EmptyState
                icon={FileText}
                title="No teachers found"
                description="Clear search to view staff."
              />
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden xl:block overflow-x-auto overscroll-x-contain">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-800/50 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 pl-4 pr-2">Teacher</th>
                        <th className="py-2.5 px-2">Days</th>
                        <th className="py-2.5 px-2 w-28">Gross</th>
                        <th className="py-2.5 px-2 w-28">Best Tch.</th>
                        <th className="py-2.5 px-2 w-28">Insurance</th>
                        <th className="py-2.5 px-2 text-right">Leave Deduct</th>
                        <th className="py-2.5 px-2 text-right">Balance</th>
                        <th className="py-2.5 pl-2 pr-4 text-right">Slip</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                      {filteredMonthlyRows.map(
                        ({
                          teacher,
                          summary,
                          paySlip,
                          grossPay,
                          bestTeacherAllowance,
                          insuranceDeduction,
                        }) => {
                          const empCode = resolveCanonicalCardRegNo(teacher, 'TCH');
                          const photoSrc = sanitizeCardAssetUri(teacher.profilePic) || undefined;
                          return (
                            <tr
                              key={teacher.id}
                              className="hover:bg-slate-50/80 dark:hover:bg-slate-800/35 transition-colors"
                            >
                              <td className="py-2.5 pl-4 pr-2">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <StudentAvatar
                                    name={teacher.name}
                                    src={photoSrc}
                                    className="h-9 w-9 rounded-full ring-2 ring-emerald-500/30 shrink-0 object-cover"
                                    fallbackClassName="bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 font-black text-xs"
                                  />
                                  <div className="min-w-0">
                                    <div className="font-bold text-sm text-slate-900 dark:text-white truncate">
                                      {teacher.name}
                                    </div>
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                      <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                                        {empCode}
                                      </span>{' '}
                                      • {teacher.designation?.trim() || 'Teacher'}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-2.5 px-2 whitespace-nowrap">
                                <div className="inline-flex items-center gap-1 tabular-nums font-bold text-[10px]">
                                  <span className="rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/70 px-1.5 py-0.5">
                                    P {summary.presentDays}
                                  </span>
                                  <span className="rounded bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200/70 dark:border-amber-800/70 px-1.5 py-0.5">
                                    L {summary.lateDays}
                                  </span>
                                  <span className="rounded bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200/70 dark:border-sky-800/70 px-1.5 py-0.5">
                                    LV {summary.leaveDays}
                                  </span>
                                  <span className="rounded bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200/70 dark:border-rose-800/70 px-1.5 py-0.5">
                                    A {summary.absentDays}
                                  </span>
                                </div>
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="relative">
                                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400">
                                    Rs
                                  </span>
                                  <Input
                                    type="number"
                                    min={0}
                                    step={100}
                                    value={grossPay}
                                    onChange={(e) =>
                                      updateTeacherAdjustment(teacher.id, 'grossPay', e.target.value)
                                    }
                                    aria-label={`Gross Pay for ${teacher.name}`}
                                    className="h-8 rounded-lg font-mono text-xs font-bold pl-6 pr-2 tabular-nums"
                                  />
                                </div>
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="relative">
                                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400">
                                    Rs
                                  </span>
                                  <Input
                                    type="number"
                                    min={0}
                                    step={100}
                                    value={bestTeacherAllowance}
                                    onChange={(e) =>
                                      updateTeacherAdjustment(
                                        teacher.id,
                                        'bestTeacherAllowance',
                                        e.target.value
                                      )
                                    }
                                    aria-label={`Best Teacher Allowance for ${teacher.name}`}
                                    className="h-8 rounded-lg font-mono text-xs font-bold pl-6 pr-2 tabular-nums"
                                  />
                                </div>
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="relative">
                                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-400">
                                    Rs
                                  </span>
                                  <Input
                                    type="number"
                                    min={0}
                                    step={100}
                                    value={insuranceDeduction}
                                    onChange={(e) =>
                                      updateTeacherAdjustment(
                                        teacher.id,
                                        'insuranceDeduction',
                                        e.target.value
                                      )
                                    }
                                    aria-label={`Insurance Deduction for ${teacher.name}`}
                                    className="h-8 rounded-lg font-mono text-xs font-bold pl-6 pr-2 tabular-nums"
                                  />
                                </div>
                              </td>
                              <td className="py-2.5 px-2 text-right font-mono font-bold tabular-nums whitespace-nowrap">
                                <span
                                  className={
                                    paySlip.leaveDeduction > 0
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-slate-400'
                                  }
                                >
                                  {paySlip.leaveDeduction > 0
                                    ? `−${formatMoneyExact(paySlip.leaveDeduction)}`
                                    : 'Rs 0'}
                                </span>
                                {summary.totalLeaves > FREE_LEAVES_PER_MONTH && (
                                  <span className="ml-1.5 rounded bg-rose-50 dark:bg-rose-950/60 px-1 py-0.5 text-[9px] text-rose-600 dark:text-rose-300">
                                    {paySlip.chargeableLeaves}d
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-2 text-right whitespace-nowrap">
                                <span className="inline-flex items-center rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1 font-mono text-sm font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                                  {formatMoneyExact(paySlip.netBalance)}
                                </span>
                              </td>
                              <td className="py-2.5 pl-2 pr-4">
                                <div className="flex items-center justify-end gap-1.5">
                                  <Button
                                    type="button"
                                    size="sm"
                                    onClick={() => setActivePaySlip(paySlip)}
                                    className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-1.5 h-8"
                                  >
                                    <Receipt className="h-3.5 w-3.5" />
                                    <span>Pay Slip</span>
                                  </Button>
                                  <button
                                    type="button"
                                    onClick={() => handleQuickWhatsAppSlip(paySlip)}
                                    title="Share on WhatsApp"
                                    aria-label={`Share ${teacher.name}'s pay slip on WhatsApp`}
                                    className="h-8 w-8 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-[#128C7E]/10 hover:bg-[#128C7E] text-[#128C7E] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                                  >
                                    <MessageCircle className="h-4 w-4" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        }
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Mobile & Tablet Cards */}
                <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-3 p-3 sm:p-4">
                  {filteredMonthlyRows.map(
                    ({
                      teacher,
                      summary,
                      paySlip,
                      grossPay,
                      bestTeacherAllowance,
                      insuranceDeduction,
                    }) => {
                      const empCode = resolveCanonicalCardRegNo(teacher, 'TCH');
                      const photoSrc = sanitizeCardAssetUri(teacher.profilePic) || undefined;
                      return (
                        <article
                          key={teacher.id}
                          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-800/30 p-3.5 space-y-2.5 min-w-0"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <StudentAvatar
                                name={teacher.name}
                                src={photoSrc}
                                className="h-9 w-9 rounded-full ring-2 ring-emerald-500/30 shrink-0 object-cover"
                                fallbackClassName="bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 font-black text-xs"
                              />
                              <div className="min-w-0">
                                <h3 className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                                  {teacher.name}
                                </h3>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                  <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                                    {empCode}
                                  </span>{' '}
                                  • {teacher.designation?.trim() || 'Teacher'}
                                </p>
                              </div>
                            </div>
                            {summary.totalLeaves > FREE_LEAVES_PER_MONTH && (
                              <span className="shrink-0 rounded-full bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-2 py-0.5 text-[10px] font-bold text-rose-700 dark:text-rose-300 tabular-nums">
                                −{paySlip.chargeableLeaves}d
                              </span>
                            )}
                          </div>

                          <div className="grid grid-cols-4 gap-1.5 text-center text-[10px] font-bold tabular-nums">
                            <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 py-1 border border-emerald-200/60 dark:border-emerald-900/60">
                              P {summary.presentDays}
                            </div>
                            <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 py-1 border border-amber-200/60 dark:border-amber-900/60">
                              L {summary.lateDays}
                            </div>
                            <div className="rounded-lg bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 py-1 border border-sky-200/60 dark:border-sky-900/60">
                              LV {summary.leaveDays}
                            </div>
                            <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 py-1 border border-rose-200/60 dark:border-rose-900/60">
                              A {summary.absentDays}
                            </div>
                          </div>

                          <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                            <div className="min-w-0">
                              <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-0.5 truncate">
                                Gross
                              </label>
                              <div className="relative">
                                <span className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-[9px] font-bold text-slate-400">
                                  Rs
                                </span>
                                <Input
                                  type="number"
                                  min={0}
                                  step={100}
                                  value={grossPay}
                                  onChange={(e) =>
                                    updateTeacherAdjustment(teacher.id, 'grossPay', e.target.value)
                                  }
                                  className="h-9 rounded-lg font-mono text-xs font-bold pl-5 pr-1 tabular-nums"
                                />
                              </div>
                            </div>
                            <div className="min-w-0">
                              <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-0.5 truncate">
                                Best Tch.
                              </label>
                              <div className="relative">
                                <span className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-[9px] font-bold text-slate-400">
                                  Rs
                                </span>
                                <Input
                                  type="number"
                                  min={0}
                                  step={100}
                                  value={bestTeacherAllowance}
                                  onChange={(e) =>
                                    updateTeacherAdjustment(
                                      teacher.id,
                                      'bestTeacherAllowance',
                                      e.target.value
                                    )
                                  }
                                  className="h-9 rounded-lg font-mono text-xs font-bold pl-5 pr-1 tabular-nums"
                                />
                              </div>
                            </div>
                            <div className="min-w-0">
                              <label className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-0.5 truncate">
                                Insurance
                              </label>
                              <div className="relative">
                                <span className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-[9px] font-bold text-slate-400">
                                  Rs
                                </span>
                                <Input
                                  type="number"
                                  min={0}
                                  step={100}
                                  value={insuranceDeduction}
                                  onChange={(e) =>
                                    updateTeacherAdjustment(
                                      teacher.id,
                                      'insuranceDeduction',
                                      e.target.value
                                    )
                                  }
                                  className="h-9 rounded-lg font-mono text-xs font-bold pl-5 pr-1 tabular-nums"
                                />
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-700/80">
                            <div className="min-w-0">
                              <div className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 tabular-nums truncate">
                                Leave Deduct:{' '}
                                <span
                                  className={
                                    paySlip.leaveDeduction > 0
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : 'text-slate-600 dark:text-slate-300'
                                  }
                                >
                                  {paySlip.leaveDeduction > 0
                                    ? `−${formatMoneyExact(paySlip.leaveDeduction)}`
                                    : 'Rs 0'}
                                </span>
                              </div>
                              <div className="text-base font-black text-emerald-700 dark:text-emerald-300 font-mono tabular-nums truncate">
                                {formatMoneyExact(paySlip.netBalance)}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => setActivePaySlip(paySlip)}
                                className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-1.5 min-h-[38px]"
                              >
                                <Receipt className="h-3.5 w-3.5" />
                                <span>Pay Slip</span>
                              </Button>
                              <button
                                type="button"
                                onClick={() => handleQuickWhatsAppSlip(paySlip)}
                                title="Share on WhatsApp"
                                aria-label={`Share ${teacher.name}'s pay slip on WhatsApp`}
                                className="h-[38px] w-[38px] rounded-xl border border-emerald-300 dark:border-emerald-800 bg-[#128C7E]/10 hover:bg-[#128C7E] text-[#128C7E] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                              >
                                <MessageCircle className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    }
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* A4 Teacher Pay Slip Modal */}
      <TeacherPaySlipModal
        isOpen={Boolean(activePaySlip)}
        onClose={() => setActivePaySlip(null)}
        slip={activePaySlip}
        schoolName={schoolName}
        schoolLogoUrl={schoolLogoUrl}
        printedByName={authUser?.name}
        printedByRole={authUser?.role}
      />

      {/* Morning Window Closed Dialog */}
      <AttendanceClosedDialog
        isOpen={isClosedDialogOpen}
        onClose={() => setIsClosedDialogOpen(false)}
        windowState={windowState}
      />
    </div>
  );
}

export default TeacherAttendancePage;
