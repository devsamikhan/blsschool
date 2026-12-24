import { useState, useEffect, useCallback, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { MobileBottomNav } from './MobileBottomNav';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { useLanguage } from '../../contexts/LanguageContext/LanguageContext';
import { getEffectiveTenantStatus, SUPERADMIN_TENANT_ID } from '../../lib/saas/tenantManager';
import { cn } from '../../lib/utils';
import { motion } from 'framer-motion';
import { CommandPalette } from '../ui/CommandPalette';
import { GlobalUserProfileHost } from '../common/GlobalUserProfileHost';
import { AlertTriangle, ArrowLeft, ShieldAlert, X } from 'lucide-react';

export function DashboardLayout() {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [graceBannerDismissed, setGraceBannerDismissed] = useState(false);
  const [isExitingImpersonation, setIsExitingImpersonation] = useState(false);
  const mainRef = useRef<HTMLElement | null>(null);
  const { user, activeTenant, impersonatedTenantId, exitImpersonation } = useAuth();
  const { dir, language } = useLanguage();
  const location = useLocation();
  const navigate = useNavigate();

  const toggleCommandPalette = useCallback(() => {
    setIsCommandPaletteOpen((prev) => !prev);
  }, []);

  useEffect(() => {
    setGraceBannerDismissed(false);
  }, [activeTenant?.id]);

  // Reset the <main> scroll container instantly whenever the route changes
  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }
  }, [location.pathname]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleCommandPalette();
        return;
      }
      if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          target &&
          (tag === 'INPUT' ||
            tag === 'TEXTAREA' ||
            tag === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
          return;
        }
        e.preventDefault();
        setIsCommandPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleCommandPalette]);

  const handleExitImpersonation = async () => {
    setIsExitingImpersonation(true);
    try {
      await exitImpersonation();
      navigate('/superadmin/tenants');
    } finally {
      setIsExitingImpersonation(false);
    }
  };

  const showImpersonationBanner = Boolean(
    impersonatedTenantId &&
      impersonatedTenantId !== SUPERADMIN_TENANT_ID &&
      user?.role === 'superadmin'
  );
  const showGraceBanner = Boolean(
    activeTenant &&
      activeTenant.id !== SUPERADMIN_TENANT_ID &&
      getEffectiveTenantStatus(activeTenant) === 'grace_period' &&
      !graceBannerDismissed
  );
  const schoolName = activeTenant?.schoolName || 'BLS Esakhel';

  return (
    <div className="flex h-[100dvh] print:h-auto bg-slate-50 dark:bg-slate-950 overflow-hidden print:overflow-visible transition-colors duration-300" dir={dir} lang={language}>
      <Sidebar isOpen={isSidebarOpen} setIsOpen={setIsSidebarOpen} />

      <div className="flex flex-col flex-1 w-full min-w-0 min-h-0 print:h-auto print:overflow-visible relative">
        <Header
          toggleSidebar={() => setIsSidebarOpen((prev) => !prev)}
          onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        />

        {showImpersonationBanner && (
          <div
            role="status"
            className="sticky top-0 z-20 shrink-0 pl-safe pr-safe print:hidden bg-gradient-to-r from-amber-500/15 via-indigo-500/10 to-amber-500/15 dark:from-amber-950/90 dark:via-indigo-950/85 dark:to-amber-950/90 border-b border-amber-300/80 dark:border-amber-700/70 backdrop-blur-sm"
          >
            <div className="px-3 sm:px-5 lg:px-6 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 text-xs font-semibold text-amber-950 dark:text-amber-200">
                <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="truncate">
                  SuperAdmin Viewing Mode: <strong className="font-extrabold">{schoolName}</strong>
                  {activeTenant?.schoolCode ? ` (${activeTenant.schoolCode})` : ''}
                </span>
              </div>
              <button
                type="button"
                disabled={isExitingImpersonation}
                onClick={() => void handleExitImpersonation()}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm transition-colors shrink-0 disabled:opacity-60"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>{isExitingImpersonation ? 'Returning...' : 'Back to SuperAdmin'}</span>
              </button>
            </div>
          </div>
        )}

        {showGraceBanner && (
          <div
            role="alert"
            className="shrink-0 pl-safe pr-safe print:hidden bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800/70"
          >
            <div className="px-3 sm:px-5 lg:px-6 py-2 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0 text-amber-900 dark:text-amber-200">
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <p className="text-[11px] sm:text-xs font-medium leading-snug line-clamp-2 sm:line-clamp-none">
                  <strong className="font-bold">Subscription Renewal Grace Period:</strong>{' '}
                  {schoolName} is currently in grace period
                  {activeTenant?.graceEndsAt
                    ? ` (ends ${new Date(activeTenant.graceEndsAt).toLocaleDateString()})`
                    : ''}
                  . Please renew your plan to avoid campus suspension.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGraceBannerDismissed(true)}
                aria-label="Dismiss grace period warning"
                className="h-11 w-11 min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-amber-700 hover:text-amber-950 hover:bg-amber-200/60 dark:text-amber-300 dark:hover:text-white dark:hover:bg-amber-900/60 transition-colors shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        <main
          ref={mainRef}
          className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-y-contain print:h-auto print:overflow-visible scroll-touch pl-safe pr-safe bg-slate-50 dark:bg-slate-950"
        >
          <div
            className={cn(
              'mx-auto w-full max-w-[1440px] px-3 pt-3 sm:px-5 sm:pt-5 lg:px-6 lg:pt-6 print:p-0',
              user?.role !== 'student'
                ? 'pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:pb-8'
                : 'pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] lg:pb-8'
            )}
          >
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.14, ease: 'easeOut' }}
              className="min-w-0 w-full"
            >
              <Outlet />
            </motion.div>
          </div>
        </main>
      </div>

      <MobileBottomNav onOpenSidebar={() => setIsSidebarOpen(true)} />

      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
      />

      <GlobalUserProfileHost />
    </div>
  );
}
