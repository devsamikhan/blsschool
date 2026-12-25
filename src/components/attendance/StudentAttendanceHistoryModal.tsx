import React, { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Loader2, Phone, UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import type { AttendanceRecord, StudentAttendance, User } from '@/types';
import { AppModal } from '@/components/common/AppModal';
import { getAllAttendance } from '@/lib/api';
import { isTeacherAttendanceRecord } from '@/lib/attendance/teacherAttendanceEngine';
import { getCardInitials } from '@/lib/pdf/idCardSpec';
import { formatPkPhone } from '@/lib/phoneUtils';
import { resolveStudentFatherName } from '@/lib/studentIdentity';
import { cn } from '@/lib/utils';

export interface StudentAttendanceHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  student: User | null;
  classNameLabel?: string;
  attendanceRecords?: AttendanceRecord[];
}

type StatusFilter = 'all' | 'present' | 'absent' | 'late' | 'leave';

interface HistoryEntry {
  key: string;
  date: string;
  dayName: string;
  monthKey: string;
  status: StudentAttendance['status'];
  checkInTime: string;
  scanMethod: string;
  className: string;
}

function formatDayName(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((ymd || '').trim());
  if (!m) return '—';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { weekday: 'short' });
}

function formatDisplayDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((ymd || '').trim());
  if (!m) return ymd || '—';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatMonthLabel(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec((ym || '').trim());
  if (!m) return ym;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, 1);
  if (Number.isNaN(d.getTime())) return ym;
  return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function formatMethodLabel(method?: StudentAttendance['scanMethod']): string {
  switch (method) {
    case 'qr':
      return 'QR';
    case 'usb':
      return 'USB';
    case 'manual':
      return 'Manual';
    default:
      return 'Manual';
  }
}

function getStatusPillMeta(status: StudentAttendance['status']): {
  code: string;
  label: string;
  className: string;
} {
  switch (status) {
    case 'present':
      return {
        code: 'P',
        label: 'Present',
        className:
          'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70',
      };
    case 'absent':
      return {
        code: 'A',
        label: 'Absent',
        className:
          'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70',
      };
    case 'late':
      return {
        code: 'L',
        label: 'Late',
        className:
          'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70',
      };
    case 'leave':
      return {
        code: 'LV',
        label: 'Leave',
        className:
          'bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800/70',
      };
  }
}

const FILTER_PILLS: { id: StatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'present', label: 'Present' },
  { id: 'absent', label: 'Absent' },
  { id: 'late', label: 'Late' },
  { id: 'leave', label: 'Leave' },
];

export function StudentAttendanceHistoryModal({
  isOpen,
  onClose,
  student,
  classNameLabel,
  attendanceRecords,
}: StudentAttendanceHistoryModalProps) {
  const [fetchedRecords, setFetchedRecords] = useState<AttendanceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [monthFilter, setMonthFilter] = useState<string>('all');

  useEffect(() => {
    if (!isOpen || !student) return;
    setStatusFilter('all');
    setMonthFilter('all');
  }, [isOpen, student?.id]);

  useEffect(() => {
    if (!isOpen || !student || attendanceRecords !== undefined) return;
    let active = true;
    setLoading(true);
    getAllAttendance()
      .then((rows) => {
        if (!active) return;
        setFetchedRecords(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (!active) return;
        setFetchedRecords([]);
        toast.error('Could not load student attendance history.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, student, attendanceRecords]);

  const sourceRecords = attendanceRecords !== undefined ? attendanceRecords : fetchedRecords;

  const allEntries = useMemo<HistoryEntry[]>(() => {
    if (!student) return [];
    const byDate = new Map<string, { entry: HistoryEntry; timestamp: number }>();

    for (const rec of sourceRecords) {
      if (!rec || isTeacherAttendanceRecord(rec)) continue;
      const found = (rec.records || []).find((r) => r.studentId === student.id);
      if (!found) continue;

      const date = (rec.date || '').trim();
      if (!date) continue;
      const monthKey = date.length >= 7 ? date.slice(0, 7) : 'unknown';
      const ts = new Date(rec.approvedAt || rec.submittedAt || rec.createdAt || 0).getTime() || 0;
      const existing = byDate.get(date);
      if (existing && existing.timestamp > ts) continue;

      byDate.set(date, {
        timestamp: ts,
        entry: {
          key: `${rec.id || date}-${student.id}`,
          date,
          dayName: formatDayName(date),
          monthKey,
          status: found.status,
          checkInTime: (found.checkInTime || '').trim() || '—',
          scanMethod: formatMethodLabel(found.scanMethod),
          className: (rec.className || classNameLabel || '—').trim(),
        },
      });
    }

    return Array.from(byDate.values())
      .map((item) => item.entry)
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [sourceRecords, student, classNameLabel]);

  const availableMonths = useMemo(() => {
    const months = new Set<string>();
    for (const entry of allEntries) {
      if (/^\d{4}-\d{2}$/.test(entry.monthKey)) {
        months.add(entry.monthKey);
      }
    }
    return Array.from(months).sort((a, b) => b.localeCompare(a));
  }, [allEntries]);

  const monthEntries = useMemo(() => {
    if (monthFilter === 'all') return allEntries;
    return allEntries.filter((e) => e.monthKey === monthFilter);
  }, [allEntries, monthFilter]);

  const kpis = useMemo(() => {
    let present = 0;
    let absent = 0;
    let late = 0;
    let leave = 0;
    for (const e of monthEntries) {
      if (e.status === 'present') present += 1;
      else if (e.status === 'absent') absent += 1;
      else if (e.status === 'late') late += 1;
      else if (e.status === 'leave') leave += 1;
    }
    const total = monthEntries.length;
    const pct = total > 0 ? Math.round(((present + late) / total) * 100) : 0;
    return { total, present, absent, late, leave, pct };
  }, [monthEntries]);

  const filteredEntries = useMemo(() => {
    if (statusFilter === 'all') return monthEntries;
    return monthEntries.filter((e) => e.status === statusFilter);
  }, [monthEntries, statusFilter]);

  if (!student) return null;

  const regNo = (student.regNo || student.schoolId || '—').trim();
  const fatherName = resolveStudentFatherName({ student, fallback: '—' });
  const contact = formatPkPhone(student.whatsappPhone || student.phone) || '—';
  const initials = getCardInitials(student.name) || 'ST';
  const resolvedClass = (classNameLabel || student.classId || '—').trim();

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title="Attendance History"
      subtitle={student.name}
      maxWidth="2xl"
    >
      <div className="space-y-4 min-w-0">
        {/* Student Header */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-800/50 p-3.5 min-w-0">
          <div className="h-12 w-12 rounded-2xl bg-indigo-600 text-white font-bold text-sm flex items-center justify-center overflow-hidden shrink-0 shadow-sm">
            {student.profilePic ? (
              <img
                src={student.profilePic}
                alt={student.name}
                className="h-full w-full object-cover"
              />
            ) : (
              <span>{initials}</span>
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h4 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate min-w-0">
                {student.name}
              </h4>
              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-indigo-100 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/70 tabular-nums shrink-0">
                {regNo}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300 min-w-0">
              <span className="break-words">
                <span className="font-semibold text-slate-500 dark:text-slate-400">Class:</span>{' '}
                {resolvedClass}
              </span>
              <span className="break-words">
                <span className="font-semibold text-slate-500 dark:text-slate-400">Father:</span>{' '}
                {fatherName}
              </span>
              <span className="inline-flex items-center gap-1 tabular-nums">
                <Phone className="h-3 w-3 text-slate-400 shrink-0" />
                {contact}
              </span>
            </div>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 min-w-0">
          <div className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2 py-2 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Days
            </div>
            <div className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white tabular-nums">
              {kpis.total}
            </div>
          </div>
          <div className="min-w-0 rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 px-2 py-2 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
              Present
            </div>
            <div className="text-base sm:text-lg font-extrabold text-emerald-700 dark:text-emerald-300 tabular-nums">
              {kpis.present}
            </div>
          </div>
          <div className="min-w-0 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 px-2 py-2 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-rose-700 dark:text-rose-400">
              Absent
            </div>
            <div className="text-base sm:text-lg font-extrabold text-rose-700 dark:text-rose-300 tabular-nums">
              {kpis.absent}
            </div>
          </div>
          <div className="min-w-0 rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/30 px-2 py-2 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              Late
            </div>
            <div className="text-base sm:text-lg font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
              {kpis.late}
            </div>
          </div>
          <div className="min-w-0 rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 px-2 py-2 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              Leave
            </div>
            <div className="text-base sm:text-lg font-extrabold text-blue-700 dark:text-blue-300 tabular-nums">
              {kpis.leave}
            </div>
          </div>
          <div className="min-w-0 rounded-xl border border-slate-900 dark:border-slate-200 bg-slate-900 dark:bg-white px-2 py-2 text-center">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-300 dark:text-slate-600">
              Rate
            </div>
            <div className="text-base sm:text-lg font-extrabold text-white dark:text-slate-950 tabular-nums">
              {kpis.pct}%
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0" role="group" aria-label="Filter by status">
            {FILTER_PILLS.map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setStatusFilter(pill.id)}
                  className={cn(
                    'min-h-[40px] sm:min-h-[34px] px-3.5 rounded-full text-xs font-semibold transition-colors border',
                    active
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-950 dark:border-white'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-800'
                  )}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto min-w-0">
            <CalendarDays className="h-4 w-4 text-slate-400 shrink-0" />
            <select
              aria-label="Filter by month"
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="h-11 sm:h-9 w-full sm:w-auto min-w-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">All Months</option>
              {availableMonths.map((ym) => (
                <option key={ym} value={ym}>
                  {formatMonthLabel(ym)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* All-time chronological table */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900 min-w-0">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs font-medium text-slate-500 dark:text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading history...
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 py-12 px-4 text-center">
              <UserCheck className="h-6 w-6 text-slate-400" />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                No attendance records
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {allEntries.length === 0
                  ? 'No days recorded for this student yet.'
                  : 'Adjust the status or month filter.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[45vh] overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-2.5 px-3 font-bold">Date</th>
                    <th className="py-2.5 px-3 font-bold">Day</th>
                    <th className="py-2.5 px-3 font-bold text-center">Status</th>
                    <th className="py-2.5 px-3 font-bold">Check-In</th>
                    <th className="py-2.5 px-3 font-bold">Method</th>
                    <th className="py-2.5 px-3 font-bold">Class</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredEntries.map((entry) => {
                    const pill = getStatusPillMeta(entry.status);
                    return (
                      <tr
                        key={entry.key}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-white whitespace-nowrap tabular-nums">
                          {formatDisplayDate(entry.date)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {entry.dayName}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <span
                            title={pill.label}
                            className={cn(
                              'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border',
                              pill.className
                            )}
                          >
                            <span>{pill.code}</span>
                            <span className="hidden sm:inline font-semibold">{pill.label}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 dark:text-slate-200 whitespace-nowrap tabular-nums">
                          {entry.checkInTime}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                            {entry.scanMethod}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {entry.className}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </AppModal>
  );
}

export default StudentAttendanceHistoryModal;
