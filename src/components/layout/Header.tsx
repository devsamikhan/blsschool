import { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import {
  LogOut,
  Menu,
  Moon,
  Sun,
  Search,
  ShieldCheck,
  Cloud,
  CloudOff,
  ArrowUpCircle,
  Building2,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTheme } from 'next-themes';
import { cn } from '../../lib/utils';
import { NotificationCenter } from './NotificationCenter';
import { isSupabaseConfigured } from '../../lib/supabase/client';
import { reactiveStore } from '../../lib/reactiveStore';
import { SUPERADMIN_TENANT_ID } from '../../lib/saas/tenantManager';
import {
  checkForAppUpdate,
  detectRuntimePlatform,
  CURRENT_APP_VERSION,
} from '@/lib/updater/updateService';
import { toast } from 'sonner';
import { formatRoleLabel } from '@/lib/pdf/pythonPrintClient';

interface HeaderProps {
  toggleSidebar: () => void;
  onOpenCommandPalette?: () => void;
}

const roleBadgeColors: Record<string, string> = {
  superadmin: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/50 dark:text-violet-300 dark:border-violet-800',
  admin: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
  teacher: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
  student: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
  principal: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  vice_principal: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
  accountant: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
  parent: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

export function Header({ toggleSidebar, onOpenCommandPalette }: HeaderProps) {
  const { user, activeTenant, impersonatedTenantId, logout } = useAuth();
  const navigate = useNavigate();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [avatarError, setAvatarError] = useState(false);
  const [logoError, setLogoError] = useState(false);

  useEffect(() => {
    setAvatarError(false);
  }, [user?.profilePic]);

  useEffect(() => {
    setLogoError(false);
  }, [activeTenant?.id]);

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

  const isSuperAdminImpersonating = Boolean(
    user?.role === 'superadmin' &&
      impersonatedTenantId &&
      impersonatedTenantId !== SUPERADMIN_TENANT_ID
  );
  const effectiveRole = isSuperAdminImpersonating ? 'admin' : user?.role;
  const badgeClass = roleBadgeColors[effectiveRole || 'admin'] || roleBadgeColors.admin;
  const schoolTitle = activeTenant?.schoolName || 'BLS Esakhel';
  const runtimePlatform = detectRuntimePlatform();
  const currentTheme = resolvedTheme || theme || 'light';
  const isApplePlatform =
    typeof navigator !== 'undefined' &&
    /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
  const homePath = effectiveRole ? `/${effectiveRole}/dashboard` : '/';
  const settingsPath = effectiveRole === 'admin' ? '/admin/settings' : '/settings';

  return (
    <header className="sticky top-0 z-30 min-h-[4rem] pt-safe pl-safe pr-safe print:hidden border-b border-slate-200/80 dark:border-slate-800/80 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md transition-all select-none">
      <div className="min-h-[4rem] px-2 sm:px-5 lg:px-6 w-full flex items-center justify-between gap-1.5 sm:gap-3 lg:gap-4 max-w-full min-w-0 overflow-hidden">

        {/* Left Section: Mobile Menu (student-only) & School Identity */}
        <div className="flex items-center gap-1.5 sm:gap-3 min-w-0 flex-1 lg:max-w-[260px] xl:max-w-[310px]">
          {user?.role === 'student' && (
            <button
              type="button"
              data-compact="true"
              onClick={toggleSidebar}
              className="lg:hidden h-11 w-11 sm:h-9 sm:w-9 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              aria-label="Toggle Navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
          )}

          <button
            type="button"
            data-compact="true"
            className="flex items-center gap-2 sm:gap-2.5 cursor-pointer group min-w-0 w-full overflow-hidden min-h-[44px] text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            onClick={() => navigate(homePath)}
            aria-label="Go to dashboard home"
          >
            {/* Crisp Circular School Emblem Badge */}
            <div className="flex h-9 w-9 sm:h-10 sm:w-10 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm items-center justify-center p-1 group-hover:border-indigo-500/60 transition-all shrink-0 overflow-hidden">
              {!logoError ? (
                <img
                  src="/assets/logo.png"
                  alt={schoolTitle}
                  className="h-full w-full object-contain"
                  onError={() => setLogoError(true)}
                />
              ) : (
                <div
                  className="h-full w-full rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-extrabold text-xs"
                  aria-hidden="true"
                >
                  <Building2 className="h-4 w-4" />
                </div>
              )}
            </div>

            <div className="flex flex-col leading-tight min-w-0">
              <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
                <span className="font-extrabold text-slate-900 dark:text-white text-xs sm:text-sm tracking-tight truncate" title={schoolTitle}>
                  {schoolTitle}
                </span>
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              </div>
              <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 tracking-wider uppercase mt-0.5 truncate hidden sm:block">
                {activeTenant?.schoolCode ? `${activeTenant.schoolCode} • 21st Century Skills` : '21st Century Skills'}
              </span>
            </div>
          </button>
        </div>

        {/* Center Section: Responsive Command Palette Search Bar */}
        <div className="hidden md:flex items-center justify-center flex-1 min-w-0 md:max-w-[230px] lg:max-w-[300px] xl:max-w-sm 2xl:max-w-md mx-1 xl:mx-2 overflow-hidden">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-haspopup="dialog"
            aria-keyshortcuts="Control+K Meta+K"
            aria-label="Search students, pages, or commands"
            className="w-full h-11 min-h-[44px] flex items-center justify-between gap-2 bg-slate-50 hover:bg-slate-100/80 dark:bg-slate-900/90 dark:hover:bg-slate-900 border border-slate-200/90 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-xl px-3 text-xs transition-all shadow-sm group min-w-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-500 transition-colors shrink-0" aria-hidden="true" />
              <span className="font-medium text-xs truncate">Search students, pages...</span>
            </div>
            <kbd className="inline-flex items-center font-mono text-[10px] font-bold bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 shadow-sm shrink-0">
              {isApplePlatform ? '⌘K' : 'Ctrl K'}
            </kbd>
          </button>
        </div>

        {/* Right Section: Search, Cloud Sync Status, Updates, System Actions & User Profile */}
        <div className="flex items-center gap-1 sm:gap-1.5 md:gap-2 shrink-0">

          {/* Mobile Command Palette Search Trigger */}
          <button
            type="button"
            data-compact="true"
            onClick={onOpenCommandPalette}
            aria-haspopup="dialog"
            aria-keyshortcuts="Control+K Meta+K"
            className="md:hidden min-h-[44px] min-w-[44px] h-11 px-2.5 min-[380px]:px-3 rounded-xl inline-flex items-center justify-center gap-1.5 bg-slate-50 hover:bg-slate-100 dark:bg-slate-900 dark:hover:bg-slate-800 border border-slate-200/90 dark:border-slate-800 text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            title="Search records & pages"
            aria-label="Search records and pages"
          >
            <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="hidden min-[380px]:inline text-xs font-semibold">Search</span>
          </button>

          {/* Live Supabase Cloud Status Pill (compact icon+dot on <xl, full pill on xl+) */}
          <button
            type="button"
            data-compact="true"
            onClick={async () => {
              if (!isSupabaseConfigured()) {
                toast.error('Supabase URL/Key not configured in .env.');
                return;
              }
              await reactiveStore.initSupabaseCloudSync(true);
              toast.success('Synced live with Supabase Cloud Database!');
            }}
            className={cn(
              'relative flex h-11 min-w-[44px] sm:h-9 sm:min-w-[36px] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:h-11 px-2.5 xl:px-3 rounded-xl border text-[10px] font-bold uppercase tracking-wider items-center justify-center gap-1.5 shrink-0 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
              isOnline && isSupabaseConfigured()
                ? 'bg-emerald-50/80 text-emerald-700 border-emerald-200/80 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-800/60'
                : 'bg-amber-50/80 text-amber-700 border-amber-200/80 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800/60'
            )}
            title={
              isOnline && isSupabaseConfigured()
                ? 'Connected to Supabase Online Database — Click to Sync Now'
                : 'Offline Mode (Changes queued for Supabase sync)'
            }
            aria-label={isOnline && isSupabaseConfigured() ? 'Supabase Online — Sync Now' : 'Offline Mode'}
          >
            {isOnline && isSupabaseConfigured() ? (
              <Cloud className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <CloudOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            )}
            <span
              className={cn(
                'xl:hidden w-1.5 h-1.5 rounded-full shrink-0',
                isOnline && isSupabaseConfigured() ? 'bg-emerald-500' : 'bg-amber-500'
              )}
              aria-hidden="true"
            />
            <span className="hidden xl:inline">{isOnline && isSupabaseConfigured() ? 'Supabase Online' : 'Offline'}</span>
          </button>

          {/* OTA App Update Check Button (desktop/tablet) */}
          <button
            type="button"
            data-compact="true"
            onClick={handleOpenUpdater}
            className="hidden sm:flex relative h-11 w-11 sm:h-9 sm:w-9 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 rounded-xl items-center justify-center text-slate-600 hover:text-indigo-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-emerald-400 dark:hover:bg-slate-800 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            title={
              updateAvailable
                ? `Update available! (Current: v${CURRENT_APP_VERSION} • ${runtimePlatform})`
                : `Check App Updates (v${CURRENT_APP_VERSION} • ${runtimePlatform})`
            }
            aria-label="Check for App Updates"
          >
            <ArrowUpCircle className="h-4 w-4" />
            {updateAvailable && (
              <span
                className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-slate-950"
                aria-hidden="true"
              />
            )}
          </button>

          {/* Theme Switcher (sm+; mobile uses Sidebar quick toggle) */}
          <button
            type="button"
            data-compact="true"
            onClick={() => setTheme(currentTheme === 'dark' ? 'light' : 'dark')}
            className="hidden sm:flex h-11 w-11 sm:h-9 sm:w-9 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 rounded-xl items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            title={currentTheme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            aria-label={currentTheme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          >
            {currentTheme === 'dark' ? (
              <Sun className="h-4 w-4 text-amber-400 transition-transform hover:rotate-45" />
            ) : (
              <Moon className="h-4 w-4 transition-transform hover:-rotate-12" />
            )}
          </button>

          {/* Notifications Center */}
          <div className="shrink-0">
            <NotificationCenter />
          </div>

          {/* Subtle Vertical Divider */}
          <div className="h-6 w-[1px] bg-slate-200 dark:bg-slate-800 mx-0.5 sm:mx-1 hidden sm:block shrink-0" />

          {/* User Profile Section with zero edge-clipping */}
          <div className="flex items-center gap-1.5 sm:gap-2 pl-0 sm:pl-1 shrink-0 min-w-0">
            <div className="hidden xl:flex flex-col items-end leading-tight max-w-[140px] 2xl:max-w-[180px] min-w-0">
              <span className="text-xs font-bold text-slate-900 dark:text-white truncate block w-full text-right" title={user?.name || 'User'}>
                {user?.name || 'Institutional Admin'}
              </span>
              <span className={cn('text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded-md border mt-0.5 tracking-wider inline-block', badgeClass)}>
                {isSuperAdminImpersonating ? 'SuperAdmin • Admin' : formatRoleLabel(user?.role || 'admin')}
              </span>
            </div>

            {/* Clickable Avatar Button -> Profile / Settings */}
            <button
              type="button"
              data-compact="true"
              onClick={() => navigate(settingsPath)}
              className="flex h-11 w-11 sm:h-9 sm:w-9 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 rounded-xl bg-gradient-to-tr from-indigo-600 to-blue-600 text-white font-extrabold text-xs items-center justify-center shadow-sm ring-1 ring-white dark:ring-slate-900 shrink-0 overflow-hidden hover:ring-indigo-400 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              title={`${user?.name || 'User'} (${formatRoleLabel(user?.role)}) — Open Settings`}
              aria-label="Open profile and account settings"
            >
              {user?.profilePic && !avatarError ? (
                <img
                  src={user.profilePic}
                  alt={user?.name || 'User Avatar'}
                  onError={() => setAvatarError(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                user?.name?.charAt(0)?.toUpperCase() || 'A'
              )}
            </button>

            {/* Clean Logout Trigger (sm+; mobile uses Sidebar quick logout to prevent accidental tap next to Bell) */}
            <button
              type="button"
              data-compact="true"
              onClick={handleLogout}
              className="hidden sm:flex h-11 w-11 sm:h-9 sm:w-9 [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11 rounded-xl items-center justify-center text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:text-slate-400 dark:hover:text-rose-400 dark:hover:bg-rose-950/40 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
              title="Logout"
              aria-label="Logout"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>

        </div>
      </div>
    </header>
  );
}
