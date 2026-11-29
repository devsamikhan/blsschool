import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { WifiOff, X } from 'lucide-react';

export function OfflineStatus() {
  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      setDismissed(false);
    };
    const handleOffline = () => {
      setIsOffline(true);
      setDismissed(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return (
    <AnimatePresence>
      {isOffline && !dismissed && (
        <motion.div
          role="status"
          aria-live="polite"
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
          className="fixed top-20 left-1/2 -translate-x-1/2 z-[85] w-[calc(100%-1.5rem)] max-w-md"
        >
          <div className="bg-slate-900 text-white border border-rose-500/70 rounded-2xl px-4 py-3 shadow-2xl flex items-center gap-3">
            <div className="bg-rose-500/20 text-rose-300 p-2 rounded-xl shrink-0">
              <WifiOff className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="flex-1 min-w-0 space-y-0.5">
              <p className="font-bold text-xs leading-none uppercase tracking-wider text-rose-200">
                Offline Mode
              </p>
              <p className="text-xs font-medium text-slate-200 leading-snug">
                Connection lost. Changes are saved locally and queued for auto-sync.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              aria-label="Dismiss offline notice"
              className="h-10 w-10 rounded-xl flex items-center justify-center text-slate-300 hover:text-white hover:bg-white/10 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
