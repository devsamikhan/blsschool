import { useState, useEffect } from 'react';
import { HardDrive, Cloud, CloudOff, RefreshCw } from 'lucide-react';
import {
  connectionMonitor,
  formatLastSyncedLabel,
  type RealtimeStatusSnapshot,
} from '../../lib/realtime/connectionMonitor';
import { cn } from '../../lib/utils';

export function SyncStatus({ className }: { className?: string }) {
  const [rtStatus, setRtStatus] = useState<RealtimeStatusSnapshot>(() =>
    connectionMonitor.getSnapshot()
  );

  useEffect(() => {
    return connectionMonitor.subscribe(setRtStatus);
  }, []);

  const isLive = rtStatus.state === 'LIVE';
  const isBusy = rtStatus.state === 'SYNCING' || rtStatus.state === 'RECONNECTING';
  const lastSync = formatLastSyncedLabel(rtStatus.lastSyncedAt);

  return (
    <div className={cn('flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0 max-w-full', className)}>
      <div
        title="Local device cache active"
        className="flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-slate-700 dark:text-slate-300 min-w-0 max-w-full"
      >
        <HardDrive className="h-3 w-3 text-indigo-500 dark:text-indigo-400 shrink-0" />
        <span className="hidden sm:inline truncate">Cache</span>
      </div>

      <div
        title={
          isLive
            ? `Live • Last synced: ${lastSync}`
            : isBusy
              ? `${rtStatus.state === 'SYNCING' ? 'Syncing' : 'Reconnecting'} • Last synced: ${lastSync}`
              : `Working offline from local cache${rtStatus.pendingOutboxCount > 0 ? ` • ${rtStatus.pendingOutboxCount} queued` : ''}`
        }
        className={cn(
          'flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-full border text-[10px] font-semibold transition-colors min-w-0 max-w-full',
          isLive
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-800'
            : isBusy
              ? 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/10 dark:text-sky-400 dark:border-sky-800'
              : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-800'
        )}
      >
        {isLive ? (
          <>
            <Cloud className="h-3 w-3 text-emerald-500 shrink-0" />
            <span className="truncate">Live</span>
          </>
        ) : isBusy ? (
          <>
            <RefreshCw className="h-3 w-3 text-sky-500 animate-spin shrink-0" />
            <span className="truncate">
              {rtStatus.state === 'SYNCING' ? 'Syncing' : 'Reconnecting'}
            </span>
          </>
        ) : (
          <>
            <CloudOff className="h-3 w-3 text-amber-500 shrink-0" />
            <span className="truncate">Offline</span>
          </>
        )}
      </div>
    </div>
  );
}
