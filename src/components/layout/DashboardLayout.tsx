import { useState, useEffect, useCallback } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { MobileBottomNav } from './MobileBottomNav';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { useLanguage } from '../../contexts/LanguageContext/LanguageContext';
import { motion, AnimatePresence } from 'framer-motion';
import { CommandPalette } from '../ui/CommandPalette';
import { RoleIllustrationBanner, inferModuleTopicFromPath } from '../ui/RoleIllustration';
import { AlertTriangle, ArrowLeft, ShieldAlert, X } from 'lucide-react';

export function DashboardLayout() {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [graceBannerDismissed, setGraceBannerDismissed] = useState(false);
  const [isExitingImpersonation, setIsExitingImpersonation] = useState(false);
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

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        toggleCommandPalette();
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

  const showImpersonationBanner = Boolean(impersonatedTenantId && user?.role === 'superadmin');
  const showGraceBanner = Boolean(activeTenant?.status === 'grace_period' && !graceBannerDismissed);
  const schoolName = activeTenant?.schoolName || 'BLS Esakhel';

  return (
    <div className="flex h-[100dvh] bg-slate-50 dark:bg-slate-950 overflow-hidden transition-colors duration-300" dir={dir} lang={language}>
      <Sidebar isOpen={isSidebarOpen} setIsOpen={setIsSidebarOpen} />

      <div className="flex flex-col flex-1 w-full min-w-0 min-h-0 relative">
        <Header
          toggleSidebar={() => setIsSidebarOpen((prev) => !prev)}
          onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        />

        {showImpersonationBanner && (
          <div
            role="status"
            className="sticky top-0 z-20 shrink-0 pl-safe pr-safe bg-gradient-to-r from-amber-500/15 via-indigo-500/10 to-amber-500/15 dark:from-amber-950/80 dark:via-indigo-950/70 dark:to-amber-950/80 border-b border-amber-300/80 dark:border-amber-700/70 backdrop-blur-md"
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
                className="inline-flex items-center justify-center gap-1.5 min-h-[36px] sm:min-h-[38px] px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-sm transition-colors shrink-0 disabled:opacity-60"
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
            className="shrink-0 pl-safe pr-safe bg-amber-50 dark:bg-amber-950/50 border-b border-amber-200 dark:border-amber-800/70"
          >
            <div className="px-3 sm:px-5 lg:px-6 py-2 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0 text-xs text-amber-900 dark:text-amber-200">
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <p className="font-medium leading-snug">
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
                data-compact="true"
                onClick={() => setGraceBannerDismissed(true)}
                aria-label="Dismiss grace period warning"
                className="h-8 w-8 rounded-lg flex items-center justify-center text-amber-700 hover:text-amber-950 hover:bg-amber-200/60 dark:text-amber-300 dark:hover:text-white dark:hover:bg-amber-900/60 transition-colors shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        <main className="flex-1 min-w-0 overflow-y-auto scroll-touch px-3.5 pt-3.5 sm:px-4 sm:pt-4 md:px-6 md:pt-6 lg:px-8 lg:pt-8 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] lg:pb-8 bg-slate-50 dark:bg-slate-950 transition-colors">
          {user && (
            <RoleIllustrationBanner
              compact
              illustrationKey={user.role || 'admin'}
              topic={inferModuleTopicFromPath(location.pathname)}
              title={`${user.name} • ${(user.role || 'admin').charAt(0).toUpperCase() + (user.role || 'admin').slice(1)} Workspace`}
              subtitle={`${schoolName} LMS • ID: ${user.schoolId}`}
              className="mb-4 sm:mb-5"
            />
          )}
          <AnimatePresence mode="wait">
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
            >
              <Outlet />
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      <MobileBottomNav onOpenSidebar={() => setIsSidebarOpen(true)} />

      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
      />
    </div>
  );
}
