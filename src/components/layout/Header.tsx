import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTheme } from 'next-themes';
import {
  ArrowUpCircle,
  Building2,
  CloudOff,
  LogOut,
  Menu,
  Moon,
  Search,
  Sun,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { cn } from '../../lib/utils';
import { NotificationCenter } from './NotificationCenter';
import { isSupabaseConfigured } from '../../lib/supabase/client';
import { reactiveStore } from '../../lib/reactiveStore';
import {
  connectionMonitor,
  formatLastSyncedLabel,
  type RealtimeStatusSnapshot,
} from '../../lib/realtime';
import { SUPERADMIN_TENANT_ID } from '../../lib/saas/tenantManager';
import { sanitizeUrl } from '@/lib/api';
import {
  checkForAppUpdate,
  CURRENT_APP_VERSION,
  detectRuntimePlatform,
} from '@/lib/updater/updateService';
import { formatRoleLabel } from '@/lib/pdf/pythonPrintClient';

interface HeaderProps {
  toggleSidebar: () => void;
  onOpenCommandPalette?: () => void;
}

const ROUTE_TITLES: Record<string, string> = {
  dashboard: 'Dashboard',
  users: 'Users',
  classes: 'Classes',
  'teacher-assignment': 'Assignments',
  'student-cards': 'Student Cards',
  'teacher-cards': 'Teacher Cards',
  'qr-attendance': 'QR Attendance',
  'teacher-attendance': 'Staff Attendance',
  attendance: 'Attendance',
  bulk: 'Bulk Ops',
  'accounting-erp': 'ERP & Inventory',
  erp: 'ERP & Inventory',
  fees: 'Fees',
  expenses: 'Expenses',
  reports: 'Reports',
  'student-ledger': 'Student Ledger',
  diaries: 'Diaries',
  diary: 'Class Diary',
  approvals: 'Approvals',
  teachers: 'Teachers',
  students: 'Students',
  'exam-results': 'Results',
  announcements: 'Announcements',
  'news-manage': 'News Feed',
  tenants: 'Campuses',
  plans: 'Plans',
  releases: 'Releases',
  children: 'Children',
  settings: 'Settings',
};

function resolvePageTitle(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean);
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i];
    if (ROUTE_TITLES[seg]) return ROUTE_TITLES[seg];
  }
  return 'Dashboard';
}

export function Header({ toggleSidebar, onOpenCommandPalette }: HeaderProps) {
  const { user, activeTenant, impersonatedTenantId, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [rtStatus, setRtStatus] = useState<RealtimeStatusSnapshot>(() =>
    connectionMonitor.getSnapshot()
  );
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [avatarError, setAvatarError] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const [customLogoError, setCustomLogoError] = useState(false);

  const customLogoSrc = activeTenant?.logoUrl ? sanitizeUrl(activeTenant.logoUrl) : '';

  useEffect(() => {
    setAvatarError(false);
  }, [user?.profilePic]);

  useEffect(() => {
    setLogoError(false);
    setCustomLogoError(false);
  }, [activeTenant?.id, activeTenant?.logoUrl]);

  useEffect(() => {
    return connectionMonitor.subscribe(setRtStatus);
  }, []);

  useEffect(() => {
    let active = true;
    checkForAppUpdate()
      .then((res) => {
        if (active) setUpdateAvailable(res.isUpdateAvailable);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const handleOpenUpdater = () => {
    window.dispatchEvent(new CustomEvent('bls-open-updater'));
    window.dispatchEvent(new CustomEvent('bls-open-update-modal'));
  };

  const handleManualSync = async () => {
    if (isSyncing) return;
    if (!isSupabaseConfigured()) {
      toast.error('Cloud sync not configured.');
      return;
    }
    setIsSyncing(true);
    try {
      await reactiveStore.initSupabaseCloudSync(true);
      const snap = connectionMonitor.getSnapshot();
      if (snap.lastError) {
        toast.error(`Sync issue: ${snap.lastError}`);
      } else if (snap.state === 'OFFLINE') {
        toast.warning('Offline — changes stay queued locally.');
      } else {
        toast.success('Synced.');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Cloud sync failed.');
    } finally {
      setIsSyncing(false);
    }
  };

  const isSuperAdminImpersonating = Boolean(
    user?.role === 'superadmin' &&
      impersonatedTenantId &&
      impersonatedTenantId !== SUPERADMIN_TENANT_ID
  );
  const effectiveRole = isSuperAdminImpersonating ? 'admin' : user?.role;
  const schoolTitle = activeTenant?.schoolName || 'BLS Esakhel';
  const pageTitle = resolvePageTitle(location.pathname);
  const runtimePlatform = detectRuntimePlatform();
  const currentTheme = resolvedTheme || theme || 'light';
  const isApplePlatform =
    typeof navigator !== 'undefined' &&
    /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
  const homePath = effectiveRole ? `/${effectiveRole}/dashboard` : '/';
  const settingsPath = effectiveRole === 'admin' ? '/admin/settings' : '/settings';
  const effectiveSyncState = isSyncing ? 'SYNCING' : rtStatus.state;
  const syncLabel =
    effectiveSyncState === 'LIVE'
      ? 'Live'
      : effectiveSyncState === 'SYNCING'
        ? 'Syncing'
        : effectiveSyncState === 'RECONNECTING'
          ? 'Reconnecting'
          : 'Offline';
  const syncTooltip = [
    syncLabel,
    rtStatus.lastSyncedAt ? `Last sync: ${formatLastSyncedLabel(rtStatus.lastSyncedAt)}` : 'Not synced yet',
    rtStatus.pendingOutboxCount > 0 ? `${rtStatus.pendingOutboxCount} pending` : null,
    rtStatus.lastError ? `Error: ${rtStatus.lastError}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const roleLabel = isSuperAdminImpersonating
    ? 'SuperAdmin'
    : formatRoleLabel(user?.role || 'admin');
  const avatarSrc = user?.profilePic ? sanitizeUrl(user.profilePic) : '';
  const resolvedLogoSrc =
    customLogoSrc && !customLogoError
      ? customLogoSrc
      : !logoError
        ? '/assets/logo.png'
        : '';

  const iconBtnClass =
    'relative h-11 w-11 sm:h-9 sm:w-9 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/[0.07] transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70';

  return (
    <header className="sticky top-0 z-30 h-16 pt-safe pl-safe pr-safe print:hidden border-b border-slate-200/80 dark:border-white/[0.07] bg-white/95 dark:bg-slate-950/95 backdrop-blur-md select-none">
      <div className="h-16 px-2.5 sm:px-5 lg:px-7 w-full flex items-center justify-between gap-2 sm:gap-4 max-w-full min-w-0">
        {/* Left: Brand on mobile/tablet (<lg), Clean Page Context on desktop (lg+) */}
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {user?.role === 'student' && (
            <button
              type="button"
              data-compact="true"
              onClick={toggleSidebar}
              className={cn(iconBtnClass, 'lg:hidden')}
              aria-label="Toggle navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
          )}

          {/* Mobile/Tablet compact icon-only school crest (hidden on lg+ to avoid duplicating Sidebar crest) */}
          <button
            type="button"
            data-compact="true"
            onClick={() => navigate(homePath)}
            title={schoolTitle}
            aria-label={`${schoolTitle} — Go to dashboard`}
            className="lg:hidden flex items-center justify-center min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] rounded-lg shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
          >
            <span className="flex h-9 w-9 rounded-lg bg-white border border-slate-200 dark:border-slate-700 shadow-sm items-center justify-center p-[2px] shrink-0 overflow-hidden">
              {resolvedLogoSrc ? (
                <img
                  src={resolvedLogoSrc}
                  alt={schoolTitle}
                  className="h-full w-full object-contain"
                  onError={() => {
                    if (customLogoSrc && !customLogoError) {
                      setCustomLogoError(true);
                    } else {
                      setLogoError(true);
                    }
                  }}
                />
              ) : (
                <Building2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
              )}
            </span>
          </button>

          {/* Concise current page title (all viewports; zero desktop logo or slogan filler) */}
          <h2 className="text-sm lg:text-[15px] font-semibold tracking-tight text-slate-900 dark:text-white truncate min-w-0">
            {pageTitle}
          </h2>
        </div>

        {/* Right: Unified 36px control baseline */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {/* Desktop Command Search */}
          <button
            type="button"
            data-compact="true"
            onClick={onOpenCommandPalette}
            aria-haspopup="dialog"
            aria-keyshortcuts="Control+K Meta+K"
            aria-label="Search"
            className="hidden md:flex w-[190px] lg:w-[220px] xl:w-[260px] h-9 items-center justify-between gap-2 bg-slate-100/80 hover:bg-slate-100 dark:bg-white/[0.05] dark:hover:bg-white/[0.09] border border-slate-200/80 dark:border-white/[0.08] text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg px-2.5 text-xs transition-colors min-w-0 me-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              <span className="font-medium truncate">Search...</span>
            </span>
            <kbd className="inline-flex items-center font-mono text-[10px] font-semibold bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 px-1.5 py-0.5 rounded border border-slate-200 dark:border-white/10 shrink-0">
              {isApplePlatform ? '⌘K' : 'Ctrl K'}
            </kbd>
          </button>

          {/* Mobile Search Icon */}
          <button
            type="button"
            data-compact="true"
            onClick={onOpenCommandPalette}
            aria-haspopup="dialog"
            aria-keyshortcuts="Control+K Meta+K"
            className={cn(iconBtnClass, 'md:hidden')}
            title="Search"
            aria-label="Search"
          >
            <Search className="h-[18px] w-[18px]" aria-hidden="true" />
          </button>

          {/* Honest Real-Time Status Pill */}
          <button
            type="button"
            data-compact="true"
            disabled={isSyncing}
            onClick={() => void handleManualSync()}
            title={`${syncTooltip} — click to sync`}
            aria-label={`${syncTooltip} — sync now`}
            className={cn(
              'h-11 min-w-[44px] sm:h-9 sm:min-w-[36px] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:h-11 px-2 sm:px-2.5 rounded-lg border text-[11px] font-medium inline-flex items-center justify-center gap-1.5 shrink-0 transition-colors disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70',
              effectiveSyncState === 'LIVE'
                ? 'bg-emerald-50/70 text-emerald-700 border-emerald-200/70 hover:bg-emerald-100/70 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/20 dark:hover:bg-emerald-500/15'
                : effectiveSyncState === 'SYNCING'
                  ? 'bg-sky-50/80 text-sky-700 border-sky-200/80 dark:bg-sky-500/10 dark:text-sky-300 dark:border-sky-500/20'
                  : effectiveSyncState === 'RECONNECTING'
                    ? 'bg-amber-50/80 text-amber-700 border-amber-200/80 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/20'
                    : 'bg-rose-50/80 text-rose-700 border-rose-200/80 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/20'
            )}
          >
            {effectiveSyncState === 'OFFLINE' ? (
              <CloudOff className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400 shrink-0" aria-hidden="true" />
            ) : (
              <span
                className={cn(
                  'h-2 w-2 rounded-full shrink-0',
                  effectiveSyncState === 'LIVE'
                    ? 'bg-emerald-500'
                    : effectiveSyncState === 'SYNCING'
                      ? 'bg-sky-500 animate-pulse'
                      : 'bg-amber-500 animate-pulse'
                )}
                aria-hidden="true"
              />
            )}
            <span className="hidden sm:inline">{syncLabel}</span>
            {rtStatus.pendingOutboxCount > 0 && (
              <span className="inline-flex items-center justify-center rounded-full bg-amber-500 text-white text-[9px] font-bold min-w-[16px] h-4 px-1 tabular-nums">
                {rtStatus.pendingOutboxCount}
              </span>
            )}
          </button>

          {/* Updates */}
          <button
            type="button"
            data-compact="true"
            onClick={handleOpenUpdater}
            className={cn(iconBtnClass, 'hidden sm:flex')}
            title={
              updateAvailable
                ? `Update available (v${CURRENT_APP_VERSION})`
                : `v${CURRENT_APP_VERSION} • ${runtimePlatform}`
            }
            aria-label="Check updates"
          >
            <ArrowUpCircle className="h-[18px] w-[18px]" />
            {updateAvailable && (
              <span
                className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-950"
                aria-hidden="true"
              />
            )}
          </button>

          {/* Theme Toggle */}
          <button
            type="button"
            data-compact="true"
            onClick={() => setTheme(currentTheme === 'dark' ? 'light' : 'dark')}
            className={cn(iconBtnClass, 'hidden sm:flex')}
            title={currentTheme === 'dark' ? 'Light mode' : 'Dark mode'}
            aria-label={currentTheme === 'dark' ? 'Light mode' : 'Dark mode'}
          >
            {currentTheme === 'dark' ? (
              <Sun className="h-[18px] w-[18px] text-amber-400" />
            ) : (
              <Moon className="h-[18px] w-[18px]" />
            )}
          </button>

          {/* Notifications */}
          <div className="shrink-0">
            <NotificationCenter />
          </div>

          <div className="hidden sm:block h-5 w-px bg-slate-200 dark:bg-white/10 mx-1 shrink-0" />

          {/* Clean Profile Trigger (Name + subtle Role + circular avatar) */}
          <button
            type="button"
            data-compact="true"
            onClick={() => navigate(settingsPath)}
            title={`${user?.name || 'User'} • ${roleLabel}`}
            aria-label="Account settings"
            className="flex items-center gap-2.5 h-11 sm:h-9 px-1 sm:px-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors shrink-0 min-w-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
          >
            <div className="hidden xl:flex flex-col items-end leading-none max-w-[140px] min-w-0">
              <span className="text-[12.5px] font-semibold text-slate-900 dark:text-white truncate w-full text-right">
                {user?.name || 'Admin'}
              </span>
              <span className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400 mt-1 truncate">
                {roleLabel}
              </span>
            </div>
            <span className="flex h-8 w-8 rounded-full bg-slate-900 dark:bg-emerald-600 text-white font-bold text-xs items-center justify-center ring-1 ring-slate-200 dark:ring-white/15 shrink-0 overflow-hidden">
              {avatarSrc && !avatarError ? (
                <img
                  src={avatarSrc}
                  alt={user?.name || 'Avatar'}
                  onError={() => setAvatarError(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                user?.name?.charAt(0)?.toUpperCase() || 'A'
              )}
            </span>
          </button>

          {/* Logout */}
          <button
            type="button"
            data-compact="true"
            onClick={handleLogout}
            className={cn(
              iconBtnClass,
              'hidden sm:flex hover:text-rose-600 hover:bg-rose-50 dark:hover:text-rose-400 dark:hover:bg-rose-500/10'
            )}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut className="h-[17px] w-[17px]" />
          </button>
        </div>
      </div>
    </header>
  );
}
