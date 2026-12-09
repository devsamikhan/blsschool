// src/lib/usePolling.ts
// Yeh hook har X seconds mein automatically data reload karta hai
// Isse teacher aur student ke beech real-time sync hoti hai

import { useEffect, useRef } from 'react';

/**
 * @param callback  - async function jo data load karti hai
 * @param interval  - kitne milliseconds mein reload (default: 5000 = 5 sec)
 * @param enabled   - polling on/off karo (default: true)
 */
export function usePolling(
  callback: () => Promise<void> | void,
  interval: number = 5000,
  enabled: boolean = true
) {
  const callbackRef = useRef(callback);
  const inFlightRef = useRef(false);
  const lastRunAtRef = useRef(0);
  const staleWhileHiddenRef = useRef(false);

  // Latest callback save karo (stale closure se bachne ke liye)
  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    if (!enabled) return;

    const invoke = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        staleWhileHiddenRef.current = true;
        return;
      }
      if (inFlightRef.current) return;

      inFlightRef.current = true;
      lastRunAtRef.current = Date.now();
      staleWhileHiddenRef.current = false;

      try {
        const result = callbackRef.current();
        if (result && typeof (result as Promise<void>).then === 'function') {
          Promise.resolve(result)
            .catch(() => {
              /* caller handles polling errors; prevent stuck inFlightRef */
            })
            .finally(() => {
              inFlightRef.current = false;
            });
        } else {
          inFlightRef.current = false;
        }
      } catch (err) {
        inFlightRef.current = false;
        throw err;
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
        return;
      }
      if (staleWhileHiddenRef.current || Date.now() - lastRunAtRef.current >= interval) {
        invoke();
      }
    };

    // Turant pehli baar load karo
    invoke();

    // Phir har X seconds mein
    const timer = setInterval(invoke, interval);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [interval, enabled]);
}