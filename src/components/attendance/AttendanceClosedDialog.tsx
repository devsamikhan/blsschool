import React, { useEffect, useState } from 'react';
import { Clock, FileText, Lock } from 'lucide-react';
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
  onViewReport?: () => void;
  reportPath?: string;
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
  onViewReport,
  reportPath,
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
  const hasReportAction = Boolean(onViewReport || reportPath);

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title={notice.title}
      subtitle="Automatic Daily Lock"
      maxWidth="sm"
      footer={
        hasReportAction ? (
          <div className="flex flex-col sm:flex-row gap-2 w-full">
            {onViewReport ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onClose();
                  onViewReport();
                }}
                className="flex-1 h-11 min-h-[44px] rounded-xl border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 font-semibold gap-1.5"
              >
                <FileText className="h-4 w-4 shrink-0" />
                <span>View Daily A4 Report</span>
              </Button>
            ) : (
              <Button
                asChild
                variant="outline"
                className="flex-1 h-11 min-h-[44px] rounded-xl border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 font-semibold gap-1.5"
              >
                <a href={reportPath} onClick={onClose}>
                  <FileText className="h-4 w-4 shrink-0" />
                  <span>View Daily A4 Report</span>
                </a>
              </Button>
            )}
            <Button
              type="button"
              onClick={onClose}
              className="flex-1 sm:flex-initial sm:min-w-[110px] h-11 min-h-[44px] rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 font-semibold shadow-sm"
            >
              Got It
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            onClick={onClose}
            className="w-full h-11 min-h-[44px] rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 font-semibold shadow-sm"
          >
            Got It
          </Button>
        )
      }
    >
      <div className="flex flex-col items-center text-center space-y-4 py-1 min-w-0">
        <div
          className="h-14 w-14 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200/80 dark:border-rose-800/70 flex items-center justify-center"
          aria-hidden="true"
        >
          <Lock className="h-6 w-6 text-rose-600 dark:text-rose-400" />
        </div>

        <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-300/80 dark:border-amber-700/70 text-amber-900 dark:text-amber-200 font-bold text-sm tracking-tight tabular-nums">
          <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
          <span>{notice.hoursLabel}</span>
        </div>

        <div className="space-y-2 max-w-xs min-w-0">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200 leading-relaxed">
            Attendance is open from{' '}
            <span className="font-bold text-slate-950 dark:text-white tabular-nums">
              {effectiveState.startLabel}
            </span>{' '}
            to{' '}
            <span className="font-bold text-slate-950 dark:text-white tabular-nums">
              {effectiveState.endLabel}
            </span>
            .
          </p>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/70 rounded-xl px-3 py-2 leading-relaxed">
            {notice.romanUrdu}
          </p>
        </div>

        <div className="w-full min-w-0 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-slate-800/50 px-3.5 py-2.5 flex flex-col gap-1.5 text-xs">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-slate-500 dark:text-slate-400 font-medium shrink-0">
              Current Time
            </span>
            <span className="font-bold text-slate-900 dark:text-white tabular-nums">
              {formatCurrentLocalTime(now)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 min-w-0">
            <span className="text-slate-500 dark:text-slate-400 font-medium shrink-0">
              Status
            </span>
            <span
              className={
                isBeforeOpen
                  ? 'font-semibold text-amber-700 dark:text-amber-300 text-right min-w-0 break-words'
                  : 'font-semibold text-rose-700 dark:text-rose-300 text-right min-w-0 break-words'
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
