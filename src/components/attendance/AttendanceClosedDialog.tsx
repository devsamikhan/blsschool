import React, { useEffect, useState } from 'react';
import { Clock, Lock } from 'lucide-react';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import {
  AttendanceWindowState,
  getAttendanceClosedNotice,
  getAttendanceWindowState,
} from '@/lib/attendance/qrAttendanceEngine';

export interface AttendanceClosedDialogProps {
  isOpen: boolean;
  onClose: () => void;
  windowState?: AttendanceWindowState;
}

function formatCurrentLocalTime(date: Date): string {
  return date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function AttendanceClosedDialog({
  isOpen,
  onClose,
  windowState,
}: AttendanceClosedDialogProps) {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (!isOpen) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  const effectiveState = windowState ?? getAttendanceWindowState(now);
  const notice = getAttendanceClosedNotice(effectiveState);
  const isBeforeOpen = effectiveState.phase === 'before_open';

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title={notice.title}
      subtitle="Automatic Daily Attendance Lock"
      maxWidth="sm"
      footer={
        <Button
          type="button"
          onClick={onClose}
          className="w-full h-11 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 font-semibold shadow-sm"
        >
          OK, Got It
        </Button>
      }
    >
      <div className="flex flex-col items-center text-center space-y-4 py-1">
        <div
          className="h-14 w-14 rounded-2xl bg-gradient-to-br from-amber-100 to-rose-100 dark:from-amber-950/60 dark:to-rose-950/60 border border-amber-200/80 dark:border-rose-800/70 flex items-center justify-center shadow-inner"
          aria-hidden="true"
        >
          <Lock className="h-7 w-7 text-rose-600 dark:text-rose-400" />
        </div>

        <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-300/80 dark:border-amber-700/70 text-amber-900 dark:text-amber-200 font-bold text-sm tracking-tight tabular-nums">
          <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <span>{notice.hoursLabel}</span>
        </div>

        <div className="space-y-2 max-w-xs">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-100 leading-relaxed">
            Attendance is only open from{' '}
            <span className="font-bold text-slate-950 dark:text-white">
              {effectiveState.startLabel}
            </span>{' '}
            to{' '}
            <span className="font-bold text-slate-950 dark:text-white">
              {effectiveState.endLabel}
            </span>
            . Outside these hours, marking attendance is automatically locked.
          </p>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/70 rounded-xl px-3 py-2 leading-relaxed">
            {notice.romanUrdu}
          </p>
        </div>

        <div className="w-full rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/50 px-3.5 py-2.5 flex flex-col gap-1 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400 font-medium">
              Current Time
            </span>
            <span className="font-bold text-slate-900 dark:text-white tabular-nums">
              {formatCurrentLocalTime(now)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
            <span className="text-slate-500 dark:text-slate-400 font-medium">
              Status
            </span>
            <span
              className={
                isBeforeOpen
                  ? 'font-semibold text-amber-700 dark:text-amber-300 text-right'
                  : 'font-semibold text-rose-700 dark:text-rose-300 text-right'
              }
            >
              {notice.statusLabel}
            </span>
          </div>
        </div>
      </div>
    </AppModal>
  );
}

export default AttendanceClosedDialog;
