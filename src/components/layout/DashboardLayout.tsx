import { useState, useEffect, useCallback } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { useLanguage } from '../../contexts/LanguageContext/LanguageContext';
import { motion, AnimatePresence } from 'framer-motion';
import { CommandPalette } from '../ui/CommandPalette';
import { RoleIllustrationBanner, inferModuleTopicFromPath } from '../ui/RoleIllustration';

export function DashboardLayout() {
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const { user } = useAuth();
  const { dir, language } = useLanguage();
  const location = useLocation();

  const toggleCommandPalette = useCallback(() => {
    setIsCommandPaletteOpen((prev) => !prev);
  }, []);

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

  return (
    <div className="flex h-[100dvh] bg-slate-50 dark:bg-slate-950 overflow-hidden transition-colors duration-300" dir={dir} lang={language}>
      <Sidebar isOpen={isSidebarOpen} setIsOpen={setIsSidebarOpen} />
      
      <div className="flex flex-col flex-1 w-full min-w-0 min-h-0 relative">
        <Header 
          toggleSidebar={() => setIsSidebarOpen((prev) => !prev)} 
          onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        />
        
        <main className="flex-1 min-w-0 overflow-y-auto scroll-touch p-4 md:p-6 lg:p-8 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] md:pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] lg:pb-[calc(2rem+env(safe-area-inset-bottom,0px))] bg-slate-50 dark:bg-slate-950 transition-colors">
          {user && (
            <RoleIllustrationBanner
              compact
              illustrationKey={user.role || 'admin'}
              topic={inferModuleTopicFromPath(location.pathname)}
              title={`${user.name} • ${(user.role || 'admin').charAt(0).toUpperCase() + (user.role || 'admin').slice(1)} Workspace`}
              subtitle={`BLS Esakhel LMS • ID: ${user.schoolId}`}
              className="mb-5"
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

      <CommandPalette 
        isOpen={isCommandPaletteOpen} 
        onClose={() => setIsCommandPaletteOpen(false)} 
      />
    </div>
  );
}
