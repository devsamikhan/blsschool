import { useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useTheme } from 'next-themes';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { useLanguage } from '../../contexts/LanguageContext/LanguageContext';
import { hasModuleEnabled, SUPERADMIN_TENANT_ID } from '@/lib/saas/tenantManager';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import { CURRENT_APP_VERSION } from '../../lib/updater/updateService';
import { formatRoleLabel } from '@/lib/pdf/pythonPrintClient';
import { cn } from '../../lib/utils';
import type { SaaSModuleKey, UserPermissionKey } from '@/types';
import {
  LayoutDashboard,
  Users,
  BookOpen,
  UserPlus,
  Settings,
  Calendar,
  IdCard,
  BadgeCheck,
  ScanLine,
  QrCode,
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
  LogOut,
  Moon,
  Sun,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  ArrowLeft,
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
  moduleKeys?: SaaSModuleKey[];
  permission?: UserPermissionKey;
  section?: string;
}

export function Sidebar({ isOpen, setIsOpen }: SidebarProps) {
  const { user, activeTenant, impersonatedTenantId, exitImpersonation, logout } = useAuth();
  const { dir } = useLanguage();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const navigate = useNavigate();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const [isExitingImpersonation, setIsExitingImpersonation] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, setIsOpen]);

  if (!user) return null;

  const isSuperAdminImpersonating = Boolean(
    user.role === 'superadmin' &&
      impersonatedTenantId &&
      impersonatedTenantId !== SUPERADMIN_TENANT_ID
  );
  const role = isSuperAdminImpersonating ? 'admin' : user.role;
  const isRtl = dir === 'rtl';
  const currentTheme = resolvedTheme || theme || 'light';

  const handleMobileLogout = () => {
    setIsOpen(false);
    logout();
    navigate('/login');
  };

  const handleExitImpersonation = async () => {
    setIsExitingImpersonation(true);
    try {
      await exitImpersonation();
      setIsOpen(false);
      navigate('/superadmin/tenants');
    } finally {
      setIsExitingImpersonation(false);
    }
  };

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
      { name: 'Student ID Cards', href: '/admin/student-cards', icon: IdCard, moduleKey: 'pro_print' },
      { name: 'QR Attendance', href: '/admin/qr-attendance', icon: QrCode, moduleKey: 'attendance' },
      { name: 'Teacher Assignment', href: '/admin/teacher-assignment', icon: UserPlus },
      { name: 'Bulk Operations', href: '/admin/bulk', icon: Upload },
      { name: 'Accounting & Inventory', href: '/admin/accounting-erp', icon: BookOpen, moduleKeys: ['fees', 'inventory'] },
      { name: 'School & DB Settings', href: '/admin/settings', icon: Settings },
    ],
    teacher: [
      { name: 'Dashboard', href: '/teacher/dashboard', icon: LayoutDashboard },
      { name: 'Attendance', href: '/teacher/attendance', icon: Calendar, moduleKey: 'attendance' },
      { name: 'Class Diary', href: '/teacher/diary', icon: BookOpen, moduleKey: 'diaries' },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    principal: [
      { name: 'Dashboard', href: '/principal/dashboard', icon: LayoutDashboard, section: 'Daily Operations' },
      { name: 'Attendance', href: '/principal/attendance', icon: Calendar, moduleKey: 'attendance', section: 'Daily Operations' },
      { name: 'Teacher Attendance', href: '/principal/teacher-attendance', icon: ScanLine, moduleKey: 'attendance', section: 'Daily Operations' },
      { name: 'Academic Diaries', href: '/principal/diaries', icon: BookOpen, moduleKey: 'diaries', section: 'Daily Operations' },
      { name: 'Approvals', href: '/principal/approvals', icon: ShieldCheck, permission: 'approvals.review', section: 'Daily Operations' },
      { name: 'Classes', href: '/principal/classes', icon: BookOpen, section: 'Academics' },
      { name: 'Teachers', href: '/principal/teachers', icon: Users, section: 'Academics' },
      { name: 'Students', href: '/principal/students', icon: GraduationCap, section: 'Academics' },
      { name: 'Student ID Cards', href: '/principal/student-cards', icon: IdCard, moduleKey: 'pro_print', section: 'Academics' },
      { name: 'Teacher ID Cards', href: '/principal/teacher-cards', icon: BadgeCheck, moduleKey: 'pro_print', section: 'Academics' },
      { name: 'Exam Results', href: '/principal/exam-results', icon: FileCheck, section: 'Academics' },
      { name: 'Reports', href: '/principal/reports', icon: PieChart, section: 'Reporting & Comms' },
      { name: 'Announcements', href: '/principal/announcements', icon: Megaphone, section: 'Reporting & Comms' },
      { name: 'News Feed', href: '/principal/news-manage', icon: Newspaper, section: 'Reporting & Comms' },
      { name: 'Settings', href: '/settings', icon: Settings, section: 'Reporting & Comms' },
    ],
    vice_principal: [
      { name: 'Dashboard', href: '/vice_principal/dashboard', icon: LayoutDashboard },
      { name: 'Teacher Attendance', href: '/vice_principal/teacher-attendance', icon: ScanLine, moduleKey: 'attendance' },
      { name: 'Student Attendance', href: '/vice_principal/attendance', icon: Calendar, moduleKey: 'attendance' },
      { name: 'Fee Collection', href: '/vice_principal/fees', icon: CreditCard, moduleKey: 'fees' },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    accountant: [
      { name: 'Dashboard', href: '/accountant/dashboard', icon: LayoutDashboard },
      { name: 'Fee Collection', href: '/accountant/fees', icon: CreditCard, moduleKey: 'fees' },
      { name: 'Expense Registry', href: '/accountant/expenses', icon: DollarSign, moduleKey: 'fees' },
      { name: 'Accounting & Inventory', href: '/accountant/erp', icon: BookOpen, moduleKeys: ['fees', 'inventory'] },
      { name: 'Financial Reports', href: '/accountant/reports', icon: PieChart, moduleKey: 'fees' },
      { name: 'Teacher Attendance', href: '/accountant/teacher-attendance', icon: ScanLine, moduleKey: 'attendance' },
      { name: 'Teacher ID Cards', href: '/accountant/teacher-cards', icon: BadgeCheck, moduleKey: 'pro_print' },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    parent: [
      { name: 'Dashboard', href: '/parent/dashboard', icon: LayoutDashboard },
      { name: 'Children Status', href: '/parent/children', icon: GraduationCap },
      { name: 'Fees & Dues', href: '/parent/fees', icon: CreditCard, moduleKey: 'fees' },
      { name: 'Class Diary', href: '/parent/diary', icon: BookOpen, moduleKey: 'diaries' },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
  };

  const currentNav = (navigation[role] || []).filter((item) => {
    if (item.permission && !hasUserPermission(user, item.permission)) {
      return false;
    }
    if (role === 'superadmin') return true;
    if (item.moduleKeys?.length) {
      return item.moduleKeys.some((key) => hasModuleEnabled(key, activeTenant));
    }
    if (!item.moduleKey) return true;
    return hasModuleEnabled(item.moduleKey, activeTenant);
  });

  const schoolName = activeTenant?.schoolName || 'BLS Esakhel';
  const schoolCode = activeTenant?.schoolCode;
  const CollapseIcon = isRtl
    ? isCollapsed
      ? ChevronLeft
      : ChevronRight
    : isCollapsed
      ? ChevronRight
      : ChevronLeft;

  return (
    <>
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/60 touch-none lg:hidden transition-opacity print:hidden"
          onClick={() => setIsOpen(false)}
          aria-hidden="true"
        />
      )}
      <aside
        aria-label="Sidebar Navigation"
        className={cn(
          'fixed inset-y-0 z-50 w-72 max-w-[85vw] transform transition-all duration-300 ease-in-out lg:static lg:translate-x-0 shrink-0 pt-safe pb-safe print:hidden',
          isCollapsed ? 'lg:w-20' : 'lg:w-72',
          isRtl
            ? cn('right-0 border-l border-slate-900 pr-safe', isOpen ? 'translate-x-0' : 'translate-x-full')
            : cn('left-0 border-r border-slate-900 pl-safe', isOpen ? 'translate-x-0' : '-translate-x-full'),
          'bg-slate-950 overflow-hidden'
        )}
      >
        <div className="relative h-full flex flex-col z-10">
          <div className={cn('p-4 sm:p-6 pb-3 sm:pb-4', isCollapsed && 'lg:px-3')}>
            <div className={cn('flex items-center justify-between gap-2 mb-4', isCollapsed && 'lg:flex-col lg:gap-3')}>
              <div className="flex items-center gap-3 min-w-0 cursor-default">
                <div className="p-2 bg-emerald-500 rounded-xl shadow-sm shrink-0 flex items-center justify-center">
                  {!logoError ? (
                    <img
                      src="/assets/logo.png"
                      alt="BLS"
                      onError={() => setLogoError(true)}
                      className="h-6 w-6 object-contain"
                    />
                  ) : (
                    <Building2 className="h-6 w-6 text-white" aria-hidden="true" />
                  )}
                </div>
                <div className={cn('min-w-0', isCollapsed && 'lg:hidden')}>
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
                className="lg:hidden h-11 w-11 min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
              >
                <X className="h-5 w-5" />
              </button>
              <button
                type="button"
                data-compact="true"
                onClick={() => setIsCollapsed((prev) => !prev)}
                aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                className="hidden lg:inline-flex h-9 w-9 rounded-xl items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
              >
                <CollapseIcon className="h-4 w-4" />
              </button>
            </div>
          </div>

          <nav className={cn('flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-4 py-2 space-y-1 scroll-touch', isCollapsed && 'lg:px-2.5')}>
            {currentNav.map((item, idx) => {
              const prevSection = idx > 0 ? currentNav[idx - 1]?.section : undefined;
              const showSectionHeader = Boolean(item.section && item.section !== prevSection);
              return (
                <div key={item.href}>
                  {showSectionHeader && (
                    <div
                      className={cn(
                        'pt-3 pb-1 first:pt-1',
                        idx > 0 && 'mt-2 border-t border-slate-800/80'
                      )}
                    >
                      <p
                        className={cn(
                          'px-3.5 text-[10px] font-bold uppercase tracking-wider text-slate-400',
                          isCollapsed && 'lg:hidden'
                        )}
                      >
                        {item.section}
                      </p>
                    </div>
                  )}
                  <NavLink
                    to={item.href}
                    title={item.name}
                    onClick={() => setIsOpen(false)}
                    className={({ isActive }) =>
                      cn(
                        'flex items-center gap-3 px-3.5 min-h-[44px] py-2.5 rounded-xl transition-all duration-200 group relative focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500',
                        isCollapsed && 'lg:justify-center lg:px-0',
                        isActive
                          ? 'bg-white/10 text-white font-semibold'
                          : 'text-slate-300 hover:bg-white/10 hover:text-white font-medium'
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        <item.icon className={cn(
                          'h-[18px] w-[18px] shrink-0 transition-colors',
                          isActive ? 'text-white' : 'text-slate-300 group-hover:text-white'
                        )} />
                        <span className={cn('text-[13px] font-semibold tracking-normal truncate', isCollapsed && 'lg:hidden')}>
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
                </div>
              );
            })}
          </nav>

          {isSuperAdminImpersonating && (
            <div className={cn('px-4 py-2 border-t border-slate-900', isCollapsed && 'lg:px-2')}>
              <button
                type="button"
                disabled={isExitingImpersonation}
                onClick={() => void handleExitImpersonation()}
                title="Back to SuperAdmin"
                className={cn(
                  'w-full min-h-[44px] px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors disabled:opacity-60',
                  isCollapsed && 'lg:px-0'
                )}
              >
                <ArrowLeft className="h-4 w-4 shrink-0" />
                <span className={cn('truncate', isCollapsed && 'lg:hidden')}>
                  {isExitingImpersonation ? 'Returning...' : 'Back to SuperAdmin'}
                </span>
              </button>
            </div>
          )}

          {/* Mobile (<640px) Theme & Logout Controls */}
          <div className="sm:hidden px-4 py-2.5 border-t border-slate-900 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setTheme(currentTheme === 'dark' ? 'light' : 'dark')}
              className="min-h-[44px] px-3 rounded-xl bg-white/5 hover:bg-white/10 text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
            >
              {currentTheme === 'dark' ? (
                <Sun className="h-4 w-4 text-amber-400 shrink-0" />
              ) : (
                <Moon className="h-4 w-4 text-indigo-300 shrink-0" />
              )}
              <span className="truncate">{currentTheme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={handleMobileLogout}
              className="min-h-[44px] px-3 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
            >
              <LogOut className="h-4 w-4 shrink-0" />
              <span className="truncate">Sign Out</span>
            </button>
          </div>

          <div className={cn('p-4 mt-auto border-t border-slate-900', isCollapsed && 'lg:px-2')}>
            <div className={cn('flex items-center justify-between px-2 py-1', isCollapsed && 'lg:flex-col lg:gap-1 lg:px-0')}>
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                <span className={cn('text-xs font-semibold text-slate-300 uppercase tracking-wider truncate', isCollapsed && 'lg:hidden')}>
                  {formatRoleLabel(user.role)}
                </span>
              </div>
              <span className="text-[10px] font-mono text-slate-300 shrink-0">v{CURRENT_APP_VERSION}</span>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
