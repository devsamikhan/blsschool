import React, { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { LogOut, Menu, Moon, Sun, Search, ShieldCheck, Cloud, CloudOff } from 'lucide-react';
import { Button } from '../ui/button';
import { useNavigate } from 'react-router-dom';
import { useTheme } from 'next-themes';
import { cn } from '../../lib/utils';
import { NotificationCenter } from './NotificationCenter';
import { isSupabaseConfigured } from '../../lib/supabase/client';
import { reactiveStore } from '../../lib/reactiveStore';
import { toast } from 'sonner';

interface HeaderProps {
  toggleSidebar: () => void;
  onOpenCommandPalette?: () => void;
}

const roleBadgeColors: Record<string, string> = {
  admin: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
  teacher: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
  student: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
  principal: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  accountant: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
  parent: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

export function Header({ toggleSidebar, onOpenCommandPalette }: HeaderProps) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { theme, setTheme } = useTheme();
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));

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

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const badgeClass = roleBadgeColors[user?.role || 'admin'] || roleBadgeColors.admin;

  return (
    <header className="sticky top-0 z-30 h-16 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/95 dark:bg-slate-950/95 backdrop-blur-md px-3 sm:px-5 lg:px-6 transition-all select-none">
      <div className="h-full w-full flex items-center justify-between gap-2 sm:gap-4 max-w-full min-w-0">
        
        {/* Left Section: Mobile Menu & School Identity */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={toggleSidebar}
            className="lg:hidden h-10 w-10 flex items-center justify-center rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            aria-label="Toggle Navigation"
          >
            <Menu className="h-5 w-5" />
          </button>

          <button
            type="button"
            className="flex items-center gap-2.5 cursor-pointer group min-w-0 text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            onClick={() => navigate('/')}
            aria-label="Go to dashboard home"
          >
            {/* Crisp Circular School Emblem Badge */}
            <div className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-center p-1 group-hover:border-indigo-500/60 transition-all shrink-0">
              <img 
                src="/assets/logo.png" 
                alt="BLS Esakhel" 
                className="h-full w-full object-contain"
                onError={(e) => {
                  (e.target as HTMLElement).style.display = 'none';
                }} 
              />
            </div>

            <div className="flex flex-col leading-tight min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-extrabold text-slate-900 dark:text-white text-xs sm:text-sm tracking-tight truncate">
                  BLS Esakhel
                </span>
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              </div>
              <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 tracking-wider uppercase mt-0.5 whitespace-nowrap hidden sm:inline-block">
                21st Century Skills
              </span>
            </div>
          </button>
        </div>

        {/* Center Section: Responsive Command Palette Search Bar */}
        <div className="hidden md:flex items-center justify-center flex-1 min-w-0 max-w-xs lg:max-w-sm mx-2">
          <button
            type="button"
            onClick={onOpenCommandPalette}
            className="w-full h-10 flex items-center justify-between gap-2 bg-slate-50 hover:bg-slate-100/80 dark:bg-slate-900/90 dark:hover:bg-slate-900 border border-slate-200/90 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-xl px-3 text-xs transition-all shadow-sm group min-w-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-500 transition-colors shrink-0" />
              <span className="font-medium text-xs truncate">Search records, actions...</span>
            </div>
            <kbd className="inline-flex items-center font-mono text-[10px] font-bold bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 shadow-sm shrink-0">
              Ctrl K
            </kbd>
          </button>
        </div>

        {/* Right Section: Cloud Sync Status, System Actions & User Profile */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          
          {/* Live Supabase Cloud Status Pill */}
          <button
            type="button"
            onClick={async () => {
              if (!isSupabaseConfigured()) {
                toast.error('Supabase URL/Key not configured in .env.');
                return;
              }
              await reactiveStore.initSupabaseCloudSync();
              toast.success('Synced live with Supabase Cloud Database!');
            }}
            className={cn(
              'hidden sm:flex h-9 px-2.5 rounded-xl border text-[10px] font-bold uppercase tracking-wider items-center gap-1.5 shrink-0 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
              isOnline && isSupabaseConfigured()
                ? 'bg-emerald-50/80 text-emerald-700 border-emerald-200/80 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-800/60'
                : 'bg-amber-50/80 text-amber-700 border-amber-200/80 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800/60'
            )}
            title={
              isOnline && isSupabaseConfigured()
                ? 'Connected to Supabase Online Database — Click to Sync Now'
                : 'Offline Mode (Changes queued for Supabase sync)'
            }
          >
            {isOnline && isSupabaseConfigured() ? (
              <Cloud className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <CloudOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            )}
            <span>{isOnline && isSupabaseConfigured() ? 'Supabase Online' : 'Offline'}</span>
          </button>

          {/* Theme Switcher */}
          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="h-10 w-10 rounded-xl flex items-center justify-center text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-slate-800 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            aria-label={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          >
            {theme === 'dark' ? (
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
          <div className="flex items-center gap-2 pl-0.5 sm:pl-1 shrink-0 min-w-0">
            <div className="hidden lg:flex flex-col items-end leading-tight max-w-[130px] xl:max-w-[160px] min-w-0">
              <span className="text-xs font-bold text-slate-900 dark:text-white truncate block w-full text-right" title={user?.name || 'User'}>
                {user?.name || 'Institutional Admin'}
              </span>
              <span className={cn("text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded-md border mt-0.5 tracking-wider inline-block", badgeClass)}>
                {user?.role || 'admin'}
              </span>
            </div>

            {/* Avatar Badge with Initial */}
            <div 
              className="h-9 w-9 rounded-xl bg-gradient-to-tr from-indigo-600 to-blue-600 text-white font-extrabold text-xs flex items-center justify-center shadow-sm ring-1 ring-white dark:ring-slate-900 shrink-0"
              title={`${user?.name || 'User'} (${user?.role?.toUpperCase()})`}
            >
              {user?.name?.charAt(0)?.toUpperCase() || 'A'}
            </div>

            {/* Clean Logout Trigger */}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={handleLogout}
              className="h-10 w-10 rounded-xl text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:text-slate-400 dark:hover:text-rose-400 dark:hover:bg-rose-950/40 transition-colors shrink-0"
              title="Logout"
              aria-label="Logout"
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </div>

        </div>
      </div>
    </header>
  );
}
