import { useEffect } from 'react';

export const EVENTS = {
  HOMEWORK_CHANGE: 'homework-storage-change',
  SUBMISSION_CHANGE: 'submission-storage-change',
  USER_CHANGE: 'user-storage-change',
  CLASS_CHANGE: 'class-storage-change',
  ANNOUNCEMENT_CHANGE: 'announcement-storage-change',
  FEE_CHANGE: 'fee-storage-change',
  ATTENDANCE_CHANGE: 'attendance-storage-change',
  ADMISSION_CHANGE: 'admission-storage-change',
  INQUIRY_CHANGE: 'inquiry-storage-change',
  NEWS_CHANGE: 'news-storage-change',
  EXPENSE_CHANGE: 'expense-storage-change',
  INVENTORY_CHANGE: 'inventory-storage-change',
  DAILY_CLOSING_CHANGE: 'daily-closing-storage-change',
  ACTIVITY_LOG_CHANGE: 'activity-log-storage-change',
  PARENT_NOTIFICATION_CHANGE: 'parent-notification-change',
  EXAM_RESULT_CHANGE: 'exam-results-change',
  AGENT_EVENT: 'bls-agent-event',
};

// BroadcastChannel singleton for cross-tab real-time communication
let channel: BroadcastChannel | null = null;
let channelInitialized = false;

function getEventsChannel(): BroadcastChannel | null {
  if (channelInitialized) return channel;
  channelInitialized = true;
  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    try {
      channel = new BroadcastChannel('bls_lms_events');
    } catch {
      channel = null;
    }
  }
  return channel;
}

const pendingBatchedEvents = new Set<string>();
let batchFlushScheduled = false;

export function flushBatchedResourceEvents() {
  batchFlushScheduled = false;
  if (pendingBatchedEvents.size === 0) return;
  const eventsToFire = Array.from(pendingBatchedEvents);
  pendingBatchedEvents.clear();
  for (const eventName of eventsToFire) {
    dispatchCustomEvent(eventName);
  }
}

export function dispatchBatchedResourceEvent(eventNames: string | string[]) {
  if (typeof window === 'undefined') return;
  if (Array.isArray(eventNames)) {
    for (const name of eventNames) {
      if (name) pendingBatchedEvents.add(name);
    }
  } else if (eventNames) {
    pendingBatchedEvents.add(eventNames);
  }
  if (!batchFlushScheduled && pendingBatchedEvents.size > 0) {
    batchFlushScheduled = true;
    const schedule = typeof queueMicrotask === 'function'
      ? queueMicrotask
      : (cb: () => void) => Promise.resolve().then(cb);
    schedule(flushBatchedResourceEvents);
  }
}

export function dispatchCustomEvent(eventName: string) {
  if (typeof window === 'undefined') return;
  // Fire in current tab
  window.dispatchEvent(new Event(eventName));
  // Fire in all other open tabs too
  try {
    getEventsChannel()?.postMessage({ eventName });
  } catch {
    /* ignore closed/unsupported BroadcastChannel */
  }
}

export function useEventListener(eventName: string, callback: () => void) {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Listen in current tab
    window.addEventListener(eventName, callback);

    // Listen from other tabs via BroadcastChannel
    const activeChannel = getEventsChannel();
    const handleBroadcast = (e: MessageEvent) => {
      if (e.data?.eventName === eventName) {
        callback();
      }
    };
    activeChannel?.addEventListener('message', handleBroadcast);

    return () => {
      window.removeEventListener(eventName, callback);
      activeChannel?.removeEventListener('message', handleBroadcast);
    };
  }, [eventName, callback]);
}