import { useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { useLanguage } from '../../contexts/LanguageContext/LanguageContext';
import { hasModuleEnabled } from '@/lib/saas/tenantManager';
import { cn } from '../../lib/utils';
import type { SaaSModuleKey } from '@/types';
import {
  LayoutDashboard,
  Users,
  BookOpen,
  UserPlus,
  Settings,
  Calendar,
  Megaphone,
  CreditCard,
  DollarSign,
  PieChart,
  GraduationCap,
  Upload,
  FileCheck,
  Newspaper,
  Building2,
  Layers,
  Rocket,
  X,
  LucideIcon,
} from 'lucide-react';

interface SidebarProps {
  isOpen: boolean;
  setIsOpen: (isOpen: boolean) => void;
}

interface NavItem {
  name: string;
  href: string;
  icon: LucideIcon;
  moduleKey?: SaaSModuleKey;
}

export function Sidebar({ isOpen, setIsOpen }: SidebarProps) {
  const { user, activeTenant } = useAuth();
  const { dir } = useLanguage();

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, setIsOpen]);

  if (!user) return null;

  const role = user.role;
  const isRtl = dir === 'rtl';

  const navigation: Record<string, NavItem[]> = {
    superadmin: [
      { name: 'Overview', href: '/superadmin/dashboard', icon: LayoutDashboard },
      { name: 'Schools & Tenants', href: '/superadmin/tenants', icon: Building2 },
      { name: 'Plans & Billing', href: '/superadmin/plans', icon: Layers },
      { name: 'OTA Releases', href: '/superadmin/releases', icon: Rocket },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    admin: [
      { name: 'Dashboard', href: '/admin/dashboard', icon: LayoutDashboard },
      { name: 'Manage Users', href: '/admin/users', icon: Users },
      { name: 'Manage Classes', href: '/admin/classes', icon: BookOpen },
      { name: 'Teacher Assignment', href: '/admin/teacher-assignment', icon: UserPlus },
      { name: 'Bulk Operations', href: '/admin/bulk', icon: Upload },
      { name: 'Accounting & Inventory', href: '/admin/accounting-erp', icon: BookOpen, moduleKey: 'fees' },
      { name: 'School & DB Settings', href: '/admin/settings', icon: Settings },
    ],
    teacher: [
      { name: 'Dashboard', href: '/teacher/dashboard', icon: LayoutDashboard },
      { name: 'Attendance', href: '/teacher/attendance', icon: Calendar, moduleKey: 'attendance' },
      { name: 'Class Diary', href: '/teacher/diary', icon: BookOpen, moduleKey: 'diaries' },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    principal: [
      { name: 'Dashboard', href: '/principal/dashboard', icon: LayoutDashboard },
      { name: 'Attendance', href: '/principal/attendance', icon: Calendar, moduleKey: 'attendance' },
      { name: 'Classes', href: '/principal/classes', icon: BookOpen },
      { name: 'Teachers', href: '/principal/teachers', icon: Users },
      { name: 'Students', href: '/principal/students', icon: GraduationCap },
      { name: 'Announcements', href: '/principal/announcements', icon: Megaphone },
      { name: 'Reports', href: '/principal/reports', icon: PieChart },
      { name: 'Exam Results', href: '/principal/exam-results', icon: FileCheck },
      { name: 'Academic Diaries', href: '/principal/diaries', icon: BookOpen, moduleKey: 'diaries' },
      { name: 'News Feed', href: '/principal/news-manage', icon: Newspaper },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    accountant: [
      { name: 'Dashboard', href: '/accountant/dashboard', icon: LayoutDashboard },
      { name: 'Accounting & Inventory', href: '/accountant/erp', icon: BookOpen, moduleKey: 'fees' },
      { name: 'Fee Collection', href: '/accountant/fees', icon: CreditCard, moduleKey: 'fees' },
      { name: 'Expense Registry', href: '/accountant/expenses', icon: DollarSign },
      { name: 'Financial Reports', href: '/accountant/reports', icon: PieChart },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    parent: [
      { name: 'Dashboard', href: '/parent/dashboard', icon: LayoutDashboard },
      { name: 'Children Status', href: '/parent/children', icon: GraduationCap },
      { name: 'Class Diary', href: '/parent/diary', icon: BookOpen, moduleKey: 'diaries' },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
  };

  const currentNav = (navigation[role] || []).filter((item) => {
    if (role === 'superadmin' || !item.moduleKey) return true;
    return hasModuleEnabled(item.moduleKey);
  });

  const schoolName = activeTenant?.schoolName || 'BLS Esakhel';
  const schoolCode = activeTenant?.schoolCode;

  return (
    <>
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/60 backdrop-blur-sm lg:hidden transition-opacity print:hidden"
          onClick={() => setIsOpen(false)}
          aria-hidden="true"
        />
      )}
      <aside
        aria-label="Sidebar Navigation"
        className={cn(
          'fixed inset-y-0 z-50 w-72 max-w-[85vw] transform transition-transform duration-300 ease-in-out lg:static lg:translate-x-0 shrink-0 pt-safe pb-safe print:hidden',
          isRtl
            ? cn('right-0 border-l border-slate-900 pr-safe', isOpen ? 'translate-x-0' : 'translate-x-full')
            : cn('left-0 border-r border-slate-900 pl-safe', isOpen ? 'translate-x-0' : '-translate-x-full'),
          'bg-slate-950 overflow-hidden'
        )}
      >
        <div className="relative h-full flex flex-col z-10">
          <div className="p-4 sm:p-6 pb-3 sm:pb-4">
            <div className="flex items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-3 min-w-0 cursor-default">
                <div className="p-2 bg-emerald-500 rounded-xl shadow-sm shrink-0">
                  <img src="/assets/logo.png" alt="BLS" className="h-6 w-6 object-contain" />
                </div>
                <div className="min-w-0">
                  <p className="text-white font-extrabold text-sm sm:text-base tracking-tight leading-snug uppercase truncate" title={schoolName}>
                    {schoolName}
                  </p>
                  <p className="text-emerald-400 text-[10px] font-semibold tracking-wider mt-0.5 truncate">
                    {schoolCode ? `${schoolCode} • School LMS` : 'School Management'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                data-compact="true"
                onClick={() => setIsOpen(false)}
                aria-label="Close navigation menu"
                className="lg:hidden h-10 w-10 min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          <nav className="flex-1 overflow-y-auto px-4 py-2 space-y-1 scroll-touch">
            {currentNav.map((item) => (
              <NavLink
                key={item.href}
                to={item.href}
                onClick={() => setIsOpen(false)}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-3 px-3.5 min-h-[44px] py-2.5 rounded-xl transition-all duration-200 group relative focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500',
                    isActive
                      ? 'bg-white/10 text-white font-semibold'
                      : 'text-slate-400 hover:bg-white/5 hover:text-white font-medium'
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <item.icon className={cn(
                      'h-[18px] w-[18px] shrink-0 transition-colors',
                      isActive ? 'text-white' : 'text-slate-400 group-hover:text-slate-200'
                    )} />
                    <span className="text-xs tracking-wider uppercase truncate">
                      {item.name}
                    </span>
                    {isActive && (
                      <div
                        className={cn(
                          'absolute w-1 h-5 bg-emerald-500',
                          isRtl ? 'right-0 rounded-l-full' : 'left-0 rounded-r-full'
                        )}
                      />
                    )}
                  </>
                )}
              </NavLink>
            ))}
          </nav>

          <div className="p-4 mt-auto border-t border-slate-900">
            <div className="flex items-center justify-between px-2 py-1">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider truncate">{user.role}</span>
              </div>
              <span className="text-[10px] font-mono text-slate-400 shrink-0">v2.1</span>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
