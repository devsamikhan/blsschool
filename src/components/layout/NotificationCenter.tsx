import { useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Bell, X, AlertTriangle, CheckCircle, MessageSquare, Check, CheckCheck, LucideIcon } from 'lucide-react';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { useLanguage } from '../../contexts/LanguageContext/LanguageContext';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { EVENTS, useEventListener } from '../../lib/events';
import { cn } from '../../lib/utils';
import {
  getAllAdmissions,
  getAllFeeRecords,
  getParentNotificationsByStudent,
  markParentNotificationRead,
} from '../../lib/api';

interface Notification {
  id: string;
  rawParentNotifId?: string;
  serverRead?: boolean;
  studentId?: string;
  category?: 'fee' | 'diary' | 'absent' | 'results' | 'attendance';
  type: 'inquiry' | 'fee' | 'system';
  title: string;
  message: string;
  time: string;
  createdAtMs?: number;
  icon: LucideIcon;
  color: string;
}

function loadStoredReadIds(storageKey: string): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((x) => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

export function NotificationCenter() {
  const navigate = useNavigate();
  const { t, dir } = useLanguage();
  const { user } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [filterMode, setFilterMode] = useState<'all' | 'unread'>('all');
  const [visibleLimit, setVisibleLimit] = useState(25);

  const storageKey = `bls_read_notifications_${user?.id || 'guest'}`;
  const [readIds, setReadIds] = useState<Set<string>>(() => loadStoredReadIds(storageKey));

  useEffect(() => {
    setReadIds(loadStoredReadIds(storageKey));
  }, [storageKey]);

  const persistReadIds = useCallback(
    (next: Set<string>) => {
      if (typeof window === 'undefined') return;
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(Array.from(next).slice(-100)));
      } catch {
        // Ignore storage quota errors
      }
    },
    [storageKey]
  );

  const supportsAlerts = Boolean(
    user && ['admin', 'principal', 'vice_principal', 'accountant', 'parent'].includes(user.role)
  );

  const fetchNotifications = useCallback(async () => {
    if (!user || !supportsAlerts) {
      setNotifications([]);
      return;
    }

    try {
      const isAdmin = user.role === 'admin' || user.role === 'principal';
      const isVicePrincipal = user.role === 'vice_principal';
      const isAccountant = user.role === 'accountant';
      const isParent = user.role === 'parent';

      const [admissions, fees, parentNotifs] = await Promise.all([
        isAdmin ? getAllAdmissions() : Promise.resolve([]),
        isAdmin || isAccountant || isVicePrincipal ? getAllFeeRecords() : Promise.resolve([]),
        isParent && user.studentIds?.length
          ? Promise.all(user.studentIds.map((sid) => getParentNotificationsByStudent(sid))).then((r) => r.flat())
          : Promise.resolve([]),
      ]);

      const alerts: Notification[] = [];

      // 1. New Admissions Alerts (no hard truncation)
      admissions
        .filter((a) => a.status === 'pending')
        .forEach((a) => {
          alerts.push({
            id: `adm-${a.id}`,
            type: 'inquiry',
            title: t('new_inquiry'),
            message: `${a.studentName} applied for ${a.gradeAppliedFor}`,
            time: 'Pending',
            createdAtMs: a.createdAt ? Date.parse(a.createdAt) || 0 : 0,
            icon: MessageSquare,
            color: 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/60',
          });
        });

      // 2. Overdue Fee Alerts (no hard truncation)
      fees
        .filter((f) => f.status === 'overdue' || (f.balance > 0 && f.dueDate && new Date(f.dueDate) < new Date()))
        .forEach((f) => {
          alerts.push({
            id: `fee-${f.id}`,
            type: 'fee',
            title: t('overdue_fee_alert'),
            message: `${f.studentName} - Rs ${f.balance.toLocaleString()}`,
            time: 'Overdue',
            createdAtMs: f.dueDate ? Date.parse(f.dueDate) || 0 : 0,
            icon: AlertTriangle,
            color: 'text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60',
          });
        });

      // 3. Parent Portal Alerts (full read + unread history sorted newest first)
      const sortedParentNotifs = [...parentNotifs].sort((a, b) => {
        const ta = a.createdAt ? Date.parse(a.createdAt) || 0 : 0;
        const tb = b.createdAt ? Date.parse(b.createdAt) || 0 : 0;
        return tb - ta;
      });
      sortedParentNotifs.forEach((n) => {
          const category: Notification['category'] =
            n.type === 'result'
              ? 'results'
              : n.type === 'general'
                ? 'attendance'
                : n.type === 'fee'
                  ? 'fee'
                  : n.type === 'homework'
                    ? 'diary'
                    : 'absent';
          const createdMs = n.createdAt ? Date.parse(n.createdAt) || 0 : 0;
          alerts.push({
            id: `pnotif-${n.id}`,
            rawParentNotifId: n.id,
            serverRead: Boolean(n.isRead),
            studentId: n.studentId,
            category,
            type: n.type === 'fee' ? 'fee' : 'system',
            title: n.title,
            message: n.message,
            time: n.createdAt ? new Date(n.createdAt).toLocaleDateString() : '—',
            createdAtMs: createdMs,
            icon: Bell,
            color:
              n.type === 'absent'
                ? 'text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60'
                : 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/60',
          });
        });

      setNotifications(alerts);
    } catch (error) {
      console.error('Notification Engine Failure', error);
    }
  }, [supportsAlerts, t, user]);

  useEffect(() => {
    if (!supportsAlerts) {
      setNotifications([]);
      return;
    }
    fetchNotifications();
    const interval = setInterval(fetchNotifications, 60000);
    return () => clearInterval(interval);
  }, [fetchNotifications, supportsAlerts]);

  useEventListener(EVENTS.PARENT_NOTIFICATION_CHANGE, fetchNotifications);
  useEventListener(EVENTS.ANNOUNCEMENT_CHANGE, fetchNotifications);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  const isNotificationRead = useCallback(
    (n: Notification) => Boolean(n.serverRead || readIds.has(n.id)),
    [readIds]
  );

  const unreadCount = useMemo(
    () => notifications.filter((n) => !isNotificationRead(n)).length,
    [notifications, isNotificationRead]
  );

  const filteredNotifications = useMemo(
    () =>
      filterMode === 'unread'
        ? notifications.filter((n) => !isNotificationRead(n))
        : notifications,
    [notifications, filterMode, isNotificationRead]
  );

  const displayedNotifications = useMemo(
    () => filteredNotifications.slice(0, visibleLimit),
    [filteredNotifications, visibleLimit]
  );

  const handleMarkAsRead = useCallback(
    async (notif: Notification) => {
      setReadIds((prev) => {
        if (prev.has(notif.id)) return prev;
        const next = new Set(prev);
        next.add(notif.id);
        persistReadIds(next);
        return next;
      });
      if (notif.rawParentNotifId) {
        try {
          await markParentNotificationRead(notif.rawParentNotifId);
        } catch (err) {
          console.error('Failed to mark parent notification as read', err);
        }
      }
    },
    [persistReadIds]
  );

  const handleMarkAllRead = useCallback(async () => {
    const unread = notifications.filter((n) => !isNotificationRead(n));
    if (unread.length === 0) return;

    setReadIds((prev) => {
      const next = new Set(prev);
      notifications.forEach((n) => next.add(n.id));
      persistReadIds(next);
      return next;
    });

    const parentIds = unread
      .map((n) => n.rawParentNotifId)
      .filter((id): id is string => Boolean(id));

    if (parentIds.length > 0) {
      await Promise.allSettled(parentIds.map((id) => markParentNotificationRead(id)));
    }
  }, [notifications, persistReadIds, isNotificationRead]);

  const handleNavigateNotification = (n: Notification) => {
    void handleMarkAsRead(n);
    setIsOpen(false);
    if (user?.role === 'parent') {
      const popup =
        n.category === 'fee'
          ? 'fees'
          : n.category === 'diary'
            ? 'diary'
            : n.category === 'results'
              ? 'results'
              : n.category === 'attendance'
                ? 'attendance'
                : 'absent';
      navigate(
        `/parent/dashboard?studentId=${encodeURIComponent(n.studentId || '')}&popup=${popup}`
      );
      return;
    }
    if (n.type === 'inquiry') {
      navigate(user?.role === 'admin' ? '/admin/users' : '/principal/students');
      return;
    }
    if (n.type === 'fee') {
      if (user?.role === 'admin') {
        navigate('/admin/accounting-erp?tab=fees');
      } else if (user?.role === 'accountant') {
        navigate('/accountant/fees');
      } else if (user?.role === 'vice_principal') {
        navigate('/vice_principal/fees');
      } else {
        navigate('/principal/reports');
      }
    }
  };

  const portalContent = isOpen ? (
    <>
      <div
        className="fixed inset-0 z-[90] bg-slate-950/30 backdrop-blur-[1px]"
        onClick={() => setIsOpen(false)}
        aria-hidden="true"
      />
      <Card
        role="dialog"
        aria-modal="true"
        aria-label={t('notifications') || 'Notifications'}
        className={cn(
          'fixed left-[max(0.75rem,env(safe-area-inset-left,0px))] right-[max(0.75rem,env(safe-area-inset-right,0px))] top-[calc(4.25rem+env(safe-area-inset-top,0px))] z-[90] sm:w-96 p-0 overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col min-h-0 max-h-[calc(100dvh-5.5rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] animate-in fade-in slide-in-from-top-2 duration-200',
          dir === 'rtl'
            ? 'sm:left-5 lg:left-6 sm:right-auto origin-top-left'
            : 'sm:right-5 lg:right-6 sm:left-auto origin-top-right'
        )}
      >
        <div className="bg-slate-900 dark:bg-slate-950 text-white px-4 sm:px-5 py-3.5 sm:py-4 flex justify-between items-center gap-3 border-b border-slate-800 shrink-0">
          <div className="min-w-0">
            <h3 className="font-bold text-base tracking-tight leading-none truncate">
              {t('notifications')}
            </h3>
            <p className="text-[11px] font-semibold text-slate-300 mt-1 tabular-nums">
              {unreadCount} unread
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {unreadCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-compact="true"
                onClick={() => void handleMarkAllRead()}
                className="min-h-[40px] sm:min-h-[36px] px-2.5 text-[11px] font-semibold text-emerald-300 hover:text-white hover:bg-white/10 rounded-xl gap-1.5"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                <span>Mark all read</span>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-compact="true"
              onClick={() => setIsOpen(false)}
              aria-label="Close notifications"
              className="h-10 w-10 text-slate-300 hover:text-white hover:bg-white/10 rounded-xl"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Read / Unread / Full History Filter Tabs */}
        <div className="px-4 py-2 bg-slate-50 dark:bg-slate-900/90 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setFilterMode('all');
              setVisibleLimit(25);
            }}
            className={cn(
              'flex-1 min-h-[40px] sm:min-h-[36px] px-3 rounded-lg text-xs font-semibold tabular-nums transition-colors',
              filterMode === 'all'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            )}
          >
            All ({notifications.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setFilterMode('unread');
              setVisibleLimit(25);
            }}
            className={cn(
              'flex-1 min-h-[40px] sm:min-h-[36px] px-3 rounded-lg text-xs font-semibold tabular-nums transition-colors',
              filterMode === 'unread'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            )}
          >
            Unread ({unreadCount})
          </button>
        </div>

        <div className="overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900 scroll-touch flex-1 min-h-0">
          {filteredNotifications.length === 0 ? (
            <div className="p-8 sm:p-10 text-center text-slate-500 dark:text-slate-400">
              <div className="w-11 h-11 rounded-2xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center mx-auto mb-3">
                <CheckCircle className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              </div>
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                {filterMode === 'unread' && notifications.length > 0
                  ? 'All caught up'
                  : t('no_notifications')}
              </p>
            </div>
          ) : (
            <>
            {displayedNotifications.map((n) => {
              const isRead = isNotificationRead(n);
              return (
                <div
                  key={n.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleNavigateNotification(n)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleNavigateNotification(n);
                    }
                  }}
                  className={cn(
                    'p-4 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500',
                    isRead ? 'bg-slate-50/70 dark:bg-slate-900/60' : 'bg-white dark:bg-slate-900'
                  )}
                >
                  <div className="flex items-start gap-3.5">
                    <div
                      className={cn(
                        'h-10 w-10 rounded-xl flex items-center justify-center shrink-0 transition-transform group-hover:scale-105',
                        n.color
                      )}
                    >
                      <n.icon className="h-5 w-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2 mb-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {!isRead && (
                            <span
                              className="h-2 w-2 rounded-full bg-indigo-600 dark:bg-indigo-400 shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <p
                            className={cn(
                              'text-sm truncate tracking-tight',
                              isRead
                                ? 'font-semibold text-slate-600 dark:text-slate-300'
                                : 'font-bold text-slate-900 dark:text-white'
                            )}
                          >
                            {n.title}
                          </p>
                        </div>
                        <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide whitespace-nowrap shrink-0">
                          {n.time}
                        </span>
                      </div>
                      <p
                        className={cn(
                          'text-xs line-clamp-2 font-medium leading-relaxed',
                          isRead
                            ? 'text-slate-500 dark:text-slate-400'
                            : 'text-slate-600 dark:text-slate-300'
                        )}
                      >
                        {n.message}
                      </p>
                    </div>
                    {!isRead && (
                      <button
                        type="button"
                        data-compact="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleMarkAsRead(n);
                        }}
                        title="Mark as read"
                        aria-label={`Mark ${n.title} as read`}
                        className="h-10 w-10 min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:text-slate-400 dark:hover:text-emerald-400 dark:hover:bg-emerald-950/50 transition-colors shrink-0"
                      >
                        <Check className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {filteredNotifications.length > displayedNotifications.length && (
              <div className="p-3 text-center bg-slate-50/70 dark:bg-slate-900/70">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setVisibleLimit((prev) => prev + 50)}
                  className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl text-xs font-semibold tabular-nums"
                >
                  Show More ({filteredNotifications.length - displayedNotifications.length} remaining)
                </Button>
              </div>
            )}
            </>
          )}
        </div>
      </Card>
    </>
  ) : null;

  if (!supportsAlerts && notifications.length === 0) {
    return null;
  }

  return (
    <div className="relative">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-compact="true"
        aria-label={t('notifications') || 'Notifications'}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        className="relative h-11 w-11 sm:h-9 sm:w-9 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800 transition-colors shrink-0"
        onClick={() => setIsOpen((prev) => !prev)}
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute top-1.5 right-1 sm:right-1.5 flex h-4 min-w-[1rem] px-0.5 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-4 min-w-[1rem] px-1 bg-rose-600 text-[10px] text-white font-bold items-center justify-center tabular-nums">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          </span>
        )}
      </Button>

      {portalContent &&
        (typeof document !== 'undefined' ? createPortal(portalContent, document.body) : portalContent)}
    </div>
  );
}
