import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  LayoutDashboard,
  Users,
  BookOpen,
  UserPlus,
  Upload,
  Package,
  Settings,
  Calendar,
  CreditCard,
  DollarSign,
  PieChart,
  FileCheck,
  GraduationCap,
  Megaphone,
  Newspaper,
  Building2,
  Layers,
  Rocket,
  ArrowUpCircle,
  X,
  LucideIcon,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { hasModuleEnabled } from '@/lib/saas/tenantManager';
import { cn } from '../../lib/utils';
import type { SaaSModuleKey } from '@/types';

interface CommandItem {
  id: string;
  name: string;
  href?: string;
  subtitle?: string;
  category: string;
  icon: LucideIcon;
  moduleKey?: SaaSModuleKey;
  action?: () => void;
}

export const CommandPalette: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const navigate = useNavigate();
  const { user } = useAuth();
  const listRef = useRef<HTMLDivElement>(null);

  const allItems: CommandItem[] = useMemo(
    () => [
      // SuperAdmin
      { id: 'sa-dash', name: 'SuperAdmin Overview', href: '/superadmin/dashboard', category: 'SuperAdmin', icon: LayoutDashboard },
      { id: 'sa-tenants', name: 'Schools & Tenants', href: '/superadmin/tenants', category: 'SuperAdmin', icon: Building2 },
      { id: 'sa-plans', name: 'Plans & Billing', href: '/superadmin/plans', category: 'SuperAdmin', icon: Layers },
      { id: 'sa-releases', name: 'OTA Releases', href: '/superadmin/releases', category: 'SuperAdmin', icon: Rocket },

      // Admin
      { id: 'adm-dash', name: 'Admin Dashboard', href: '/admin/dashboard', category: 'Admin', icon: LayoutDashboard },
      { id: 'adm-users', name: 'User Management', href: '/admin/users', category: 'Admin', icon: Users },
      { id: 'adm-classes', name: 'Class Allocation', href: '/admin/classes', category: 'Admin', icon: BookOpen },
      { id: 'adm-assign', name: 'Teacher Assignment', href: '/admin/teacher-assignment', category: 'Admin', icon: UserPlus },
      { id: 'adm-bulk', name: 'Bulk Import/Export', href: '/admin/bulk', category: 'Admin', icon: Upload },
      { id: 'adm-inv', name: 'Inventory Registry', href: '/admin/inventory', category: 'Admin', icon: Package, moduleKey: 'inventory' },
      { id: 'adm-set', name: 'School & DB Settings', href: '/admin/settings', category: 'Admin', icon: Settings },

      // Teacher (Attendance & Class Diary)
      { id: 'tch-dash', name: 'Teacher Dashboard', href: '/teacher/dashboard', category: 'Teacher', icon: LayoutDashboard },
      { id: 'tch-att', name: 'Mark Attendance', href: '/teacher/attendance', category: 'Teacher', icon: Calendar, moduleKey: 'attendance' },
      { id: 'tch-diary', name: 'Class Diary', href: '/teacher/diary', category: 'Teacher', icon: BookOpen, moduleKey: 'diaries' },

      // Principal
      { id: 'pri-dash', name: 'Principal Overview', href: '/principal/dashboard', category: 'Principal', icon: LayoutDashboard },
      { id: 'pri-att', name: 'Attendance Monitor', href: '/principal/attendance', category: 'Principal', icon: Calendar, moduleKey: 'attendance' },
      { id: 'pri-cls', name: 'Academic Classes', href: '/principal/classes', category: 'Principal', icon: BookOpen },
      { id: 'pri-tch', name: 'Faculty List', href: '/principal/teachers', category: 'Principal', icon: Users },
      { id: 'pri-stu', name: 'Students', href: '/principal/students', category: 'Principal', icon: GraduationCap },
      { id: 'pri-ann', name: 'Announcements', href: '/principal/announcements', category: 'Principal', icon: Megaphone },
      { id: 'pri-dia', name: 'Academic Diaries', href: '/principal/diaries', category: 'Principal', icon: BookOpen, moduleKey: 'diaries' },
      { id: 'pri-rep', name: 'School Reports', href: '/principal/reports', category: 'Principal', icon: PieChart },
      { id: 'pri-exm', name: 'Exam Performance', href: '/principal/exam-results', category: 'Principal', icon: FileCheck },
      { id: 'pri-nws', name: 'News Feed', href: '/principal/news-manage', category: 'Principal', icon: Newspaper },

      // Accountant
      { id: 'acc-dash', name: 'Financial Dashboard', href: '/accountant/dashboard', category: 'Accountant', icon: LayoutDashboard },
      { id: 'acc-fees', name: 'Fee Voucher Collection', href: '/accountant/fees', category: 'Accountant', icon: CreditCard, moduleKey: 'fees' },
      { id: 'acc-exp', name: 'Expense Registry', href: '/accountant/expenses', category: 'Accountant', icon: DollarSign },
      { id: 'acc-rep', name: 'Revenue Reports', href: '/accountant/reports', category: 'Accountant', icon: PieChart },

      // Parent
      { id: 'par-dash', name: 'Parent Dashboard', href: '/parent/dashboard', category: 'Parent', icon: LayoutDashboard },
      { id: 'par-chd', name: 'Children Status', href: '/parent/children', category: 'Parent', icon: GraduationCap },
      { id: 'par-dia', name: 'Class Diary & Progress', href: '/parent/diary', category: 'Parent', icon: BookOpen, moduleKey: 'diaries' },

      // General Actions & Settings
      { id: 'gen-set', name: 'Profile Settings', href: '/settings', category: 'General', icon: Settings },
      {
        id: 'gen-upd',
        name: 'Check App Updates',
        subtitle: 'Open Cross-Platform OTA Update Center',
        category: 'General',
        icon: ArrowUpCircle,
        action: () => {
          window.dispatchEvent(new CustomEvent('bls-open-updater'));
          window.dispatchEvent(new CustomEvent('bls-open-update-modal'));
        },
      },
    ],
    []
  );

  const userRole = user?.role || 'admin';

  const roleFiltered = useMemo(
    () =>
      allItems.filter((item) => {
        const matchesRole =
          item.category.toLowerCase() === userRole.toLowerCase() || item.category === 'General';
        if (!matchesRole) return false;
        if (userRole !== 'superadmin' && item.moduleKey && !hasModuleEnabled(item.moduleKey)) {
          return false;
        }
        return true;
      }),
    [allItems, userRole]
  );

  const handleSelect = useCallback(
    (item: CommandItem) => {
      if (item.action) {
        item.action();
      } else if (item.href) {
        navigate(item.href);
      }
      onClose();
    },
    [navigate, onClose]
  );

  const searchResults = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return roleFiltered;
    return roleFiltered.filter(
      (item) =>
        item.name.toLowerCase().includes(trimmed) || item.category.toLowerCase().includes(trimmed)
    );
  }, [query, roleFiltered]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [isOpen]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (searchResults.length > 0 ? (prev + 1) % searchResults.length : 0));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          searchResults.length > 0 ? (prev - 1 + searchResults.length) % searchResults.length : 0
        );
        return;
      }
      if (e.key === 'Enter' && searchResults[selectedIndex]) {
        e.preventDefault();
        handleSelect(searchResults[selectedIndex]);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, handleSelect, searchResults, selectedIndex]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, isOpen]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="fixed inset-0 z-[95] flex items-start justify-center pt-[calc(0.75rem+env(safe-area-inset-top,0px))] sm:pt-[calc(4.25rem+env(safe-area-inset-top,0px))] pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] px-3 sm:px-4 pl-safe pr-safe bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[calc(100dvh-1.5rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] sm:max-h-[min(34rem,calc(100dvh-5.5rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)))] min-h-0 flex flex-col bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden text-slate-100"
      >
        {/* Search Header */}
        <div className="p-3 sm:p-4 border-b border-slate-800 flex items-center gap-2.5 sm:gap-3 bg-slate-900/90 shrink-0">
          <Search className="w-5 h-5 text-emerald-400 shrink-0" />
          <input
            type="text"
            data-compact="true"
            placeholder="Type a command or search page..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            aria-label="Search commands and pages"
            className="flex-1 min-w-0 bg-transparent text-slate-100 placeholder-slate-400 text-sm sm:text-base focus:outline-none"
          />
          <span className="hidden sm:inline-block text-xs bg-slate-800 text-slate-300 px-2 py-1 rounded font-mono border border-slate-700 shrink-0">
            ESC
          </span>
          <button
            type="button"
            data-compact="true"
            onClick={onClose}
            aria-label="Close command palette"
            className="h-10 w-10 rounded-xl flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Results List */}
        <div
          ref={listRef}
          role="listbox"
          aria-label="Matching pages"
          className="flex-1 min-h-0 overflow-y-auto p-2 divide-y divide-slate-800/40 scroll-touch"
        >
          {searchResults.length > 0 ? (
            searchResults.map((item, idx) => {
              const Icon = item.icon;
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-active={isSelected ? 'true' : 'false'}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => handleSelect(item)}
                  className={cn(
                    'w-full text-left flex items-center justify-between gap-3 p-3 min-h-[44px] rounded-xl cursor-pointer transition-colors group focus:outline-none',
                    isSelected ? 'bg-slate-800 text-white' : 'hover:bg-slate-800/70'
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={cn(
                        'p-2 rounded-lg transition-colors shrink-0',
                        isSelected
                          ? 'bg-emerald-500/20 text-emerald-400'
                          : 'bg-slate-800 text-slate-400 group-hover:bg-emerald-500/20 group-hover:text-emerald-400'
                      )}
                    >
                      <Icon className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-sm font-medium text-slate-100 truncate">{item.name}</h4>
                      <p className="text-xs text-slate-400 truncate">{item.subtitle || item.href}</p>
                    </div>
                  </div>

                  <span
                    className={cn(
                      'text-[11px] font-medium px-2.5 py-1 rounded-full transition-colors shrink-0',
                      isSelected
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-slate-800 text-slate-300 group-hover:bg-emerald-500/20 group-hover:text-emerald-300'
                    )}
                  >
                    {item.category}
                  </span>
                </button>
              );
            })
          ) : (
            <div className="p-8 text-center text-slate-400 text-sm">
              No matching pages or commands found for "{query}".
            </div>
          )}
        </div>

        {/* Footer info */}
        <div className="px-4 py-2.5 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2 text-xs text-slate-400 font-mono shrink-0">
          <span className="truncate">BLS School Navigation Palette</span>
          <span className="shrink-0">
            Role: <strong className="text-emerald-400 capitalize">{userRole}</strong>
          </span>
        </div>
      </div>
    </div>
  );
};
