import { useState, useEffect } from 'react';
import { HardDrive, Cloud, CloudOff } from 'lucide-react';
import { isSupabaseConfigured } from '../../lib/supabase/client';
import { cn } from '../../lib/utils';

export function SyncStatus({ className }: { className?: string }) {
  const [isOnline, setIsOnline] = useState(
    () => (typeof navigator !== 'undefined' ? navigator.onLine : true)
  );
  const supabaseReady = isSupabaseConfigured();

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const isCloudLive = supabaseReady && isOnline;

  return (
    <div className={cn('flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0 max-w-full', className)}>
      {/* Local Device Storage Indicator */}
      <div
        title="Local device cache active"
        className="flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-slate-700 dark:text-slate-300 min-w-0 max-w-full"
      >
        <HardDrive className="h-3 w-3 text-indigo-500 dark:text-indigo-400 shrink-0" />
        <span className="hidden sm:inline truncate">Cache</span>
      </div>

      {/* Live Supabase Online Cloud Indicator */}
      <div
        title={isCloudLive ? 'Supabase cloud connected' : 'Working offline from local cache'}
        className={cn(
          'flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-full border text-[10px] font-semibold transition-colors min-w-0 max-w-full',
          isCloudLive
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-800'
            : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-800'
        )}
      >
        {isCloudLive ? (
          <>
            <Cloud className="h-3 w-3 text-emerald-500 shrink-0" />
            <span className="truncate">Online</span>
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
