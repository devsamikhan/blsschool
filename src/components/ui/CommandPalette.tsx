import React, { useState, useEffect, useMemo, useRef } from 'react';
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
  X,
  LucideIcon,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { cn } from '../../lib/utils';

interface CommandItem {
  name: string;
  href: string;
  category: string;
  icon: LucideIcon;
}

export const CommandPalette: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const navigate = useNavigate();
  const { user } = useAuth();
  const listRef = useRef<HTMLDivElement>(null);

  const allItems: CommandItem[] = useMemo(
    () => [
      // Admin
      { name: 'Admin Dashboard', href: '/admin/dashboard', category: 'Admin', icon: LayoutDashboard },
      { name: 'User Management', href: '/admin/users', category: 'Admin', icon: Users },
      { name: 'Class Allocation', href: '/admin/classes', category: 'Admin', icon: BookOpen },
      { name: 'Teacher Assignment', href: '/admin/teacher-assignment', category: 'Admin', icon: UserPlus },
      { name: 'Bulk Import/Export', href: '/admin/bulk', category: 'Admin', icon: Upload },
      { name: 'Inventory Registry', href: '/admin/inventory', category: 'Admin', icon: Package },
      { name: 'School & DB Settings', href: '/admin/settings', category: 'Admin', icon: Settings },

      // Teacher (Attendance & Class Diary)
      { name: 'Teacher Dashboard', href: '/teacher/dashboard', category: 'Teacher', icon: LayoutDashboard },
      { name: 'Mark Attendance', href: '/teacher/attendance', category: 'Teacher', icon: Calendar },
      { name: 'Class Diary', href: '/teacher/diary', category: 'Teacher', icon: BookOpen },

      // Principal
      { name: 'Principal Overview', href: '/principal/dashboard', category: 'Principal', icon: LayoutDashboard },
      { name: 'Attendance Monitor', href: '/principal/attendance', category: 'Principal', icon: Calendar },
      { name: 'Academic Classes', href: '/principal/classes', category: 'Principal', icon: BookOpen },
      { name: 'Faculty List', href: '/principal/teachers', category: 'Principal', icon: Users },
      { name: 'Students', href: '/principal/students', category: 'Principal', icon: GraduationCap },
      { name: 'Announcements', href: '/principal/announcements', category: 'Principal', icon: Megaphone },
      { name: 'Academic Diaries', href: '/principal/diaries', category: 'Principal', icon: BookOpen },
      { name: 'School Reports', href: '/principal/reports', category: 'Principal', icon: PieChart },
      { name: 'Exam Performance', href: '/principal/exam-results', category: 'Principal', icon: FileCheck },
      { name: 'News Feed', href: '/principal/news-manage', category: 'Principal', icon: Newspaper },

      // Accountant
      { name: 'Financial Dashboard', href: '/accountant/dashboard', category: 'Accountant', icon: LayoutDashboard },
      { name: 'Fee Voucher Collection', href: '/accountant/fees', category: 'Accountant', icon: CreditCard },
      { name: 'Expense Registry', href: '/accountant/expenses', category: 'Accountant', icon: DollarSign },
      { name: 'Revenue Reports', href: '/accountant/reports', category: 'Accountant', icon: PieChart },

      // Parent
      { name: 'Parent Dashboard', href: '/parent/dashboard', category: 'Parent', icon: LayoutDashboard },
      { name: 'Children Status', href: '/parent/children', category: 'Parent', icon: GraduationCap },
      { name: 'Class Diary & Progress', href: '/parent/diary', category: 'Parent', icon: BookOpen },
      { name: 'Profile Settings', href: '/settings', category: 'General', icon: Settings },
    ],
    []
  );

  const userRole = user?.role || 'admin';

  const roleFiltered = useMemo(
    () =>
      allItems.filter(
        (item) => item.category.toLowerCase() === userRole.toLowerCase() || item.category === 'General'
      ),
    [allItems, userRole]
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
        navigate(searchResults[selectedIndex].href);
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, navigate, searchResults, selectedIndex]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, isOpen]);

  if (!isOpen) return null;

  const handleSelect = (href: string) => {
    navigate(href);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      className="fixed inset-0 z-[95] flex items-start justify-center pt-16 sm:pt-20 px-3 sm:px-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden text-slate-100"
      >
        {/* Search Header */}
        <div className="p-3.5 sm:p-4 border-b border-slate-800 flex items-center gap-3 bg-slate-900/90">
          <Search className="w-5 h-5 text-emerald-400 shrink-0" />
          <input
            type="text"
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
          className="max-h-[min(24rem,55dvh)] overflow-y-auto p-2 divide-y divide-slate-800/40 scroll-touch"
        >
          {searchResults.length > 0 ? (
            searchResults.map((item, idx) => {
              const Icon = item.icon;
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={item.href}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-active={isSelected ? 'true' : 'false'}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => handleSelect(item.href)}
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
                      <p className="text-xs text-slate-400 truncate">{item.href}</p>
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
        <div className="px-4 py-2.5 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2 text-xs text-slate-400 font-mono">
          <span className="truncate">BLS School Navigation Palette</span>
          <span className="shrink-0">
            Role: <strong className="text-emerald-400 capitalize">{userRole}</strong>
          </span>
        </div>
      </div>
    </div>
  );
};
