import { useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useTheme } from 'next-themes';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { useLanguage } from '../../contexts/LanguageContext/LanguageContext';
import { hasModuleEnabled, SUPERADMIN_TENANT_ID } from '@/lib/saas/tenantManager';
import { hasUserPermission } from '@/lib/security/rbacEngine';
import { sanitizeUrl } from '@/lib/api';
import { CURRENT_APP_VERSION } from '../../lib/updater/updateService';
import { formatRoleLabel } from '@/lib/pdf/pythonPrintClient';
import { cn } from '../../lib/utils';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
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

const SIDEBAR_COLLAPSE_KEY = 'bls_sidebar_collapsed';

function readInitialCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

export function Sidebar({ isOpen, setIsOpen }: SidebarProps) {
  const { user, activeTenant, impersonatedTenantId, exitImpersonation, logout } = useAuth();
  const { dir } = useLanguage();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const navigate = useNavigate();
  const [isCollapsed, setIsCollapsed] = useState<boolean>(readInitialCollapsed);
  const [logoError, setLogoError] = useState(false);
  const [customLogoError, setCustomLogoError] = useState(false);
  const [isExitingImpersonation, setIsExitingImpersonation] = useState(false);

  const customLogoSrc = activeTenant?.logoUrl ? sanitizeUrl(activeTenant.logoUrl) : '';

  useEffect(() => {
    setCustomLogoError(false);
    setLogoError(false);
  }, [activeTenant?.id, activeTenant?.logoUrl]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSE_KEY, isCollapsed ? '1' : '0');
    } catch {
      // Ignore storage errors (private mode / restricted quota)
    }
  }, [isCollapsed]);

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
      { name: 'Overview', href: '/superadmin/dashboard', icon: LayoutDashboard, section: 'Platform' },
      { name: 'Schools & Tenants', href: '/superadmin/tenants', icon: Building2, section: 'Platform' },
      { name: 'Plans & Billing', href: '/superadmin/plans', icon: Layers, section: 'Platform' },
      { name: 'OTA Releases', href: '/superadmin/releases', icon: Rocket, section: 'System' },
      { name: 'Settings', href: '/settings', icon: Settings, section: 'System' },
    ],
    admin: [
      { name: 'Dashboard', href: '/admin/dashboard', icon: LayoutDashboard },
      { name: 'Manage Users', href: '/admin/users', icon: Users, section: 'Directory' },
      { name: 'Manage Classes', href: '/admin/classes', icon: BookOpen, section: 'Directory' },
      { name: 'Teacher Assignment', href: '/admin/teacher-assignment', icon: UserPlus, section: 'Directory' },
      { name: 'Student ID Cards', href: '/admin/student-cards', icon: IdCard, moduleKey: 'pro_print', section: 'Campus' },
      { name: 'QR Attendance', href: '/admin/qr-attendance', icon: QrCode, moduleKey: 'attendance', section: 'Campus' },
      { name: 'Bulk Operations', href: '/admin/bulk', icon: Upload, section: 'Campus' },
      { name: 'Fee Collection', href: '/admin/fees', icon: CreditCard, moduleKey: 'fees', section: 'System' },
      { name: 'Accounting & Inventory', href: '/admin/accounting-erp', icon: BookOpen, moduleKeys: ['fees', 'inventory'], section: 'System' },
      { name: 'School & DB Settings', href: '/admin/settings', icon: Settings, section: 'System' },
    ],
    teacher: [
      { name: 'Dashboard', href: '/teacher/dashboard', icon: LayoutDashboard },
      { name: 'Attendance', href: '/teacher/attendance', icon: Calendar, moduleKey: 'attendance', section: 'Classroom' },
      { name: 'Class Diary', href: '/teacher/diary', icon: BookOpen, moduleKey: 'diaries', section: 'Classroom' },
      { name: 'Settings', href: '/settings', icon: Settings, section: 'System' },
    ],
    principal: [
      { name: 'Dashboard', href: '/principal/dashboard', icon: LayoutDashboard, section: 'Operations' },
      { name: 'Attendance', href: '/principal/attendance', icon: Calendar, moduleKey: 'attendance', section: 'Operations' },
      { name: 'Teacher Attendance', href: '/principal/teacher-attendance', icon: ScanLine, moduleKey: 'attendance', section: 'Operations' },
      { name: 'Academic Diaries', href: '/principal/diaries', icon: BookOpen, moduleKey: 'diaries', section: 'Operations' },
      { name: 'Approvals', href: '/principal/approvals', icon: ShieldCheck, permission: 'approvals.review', section: 'Operations' },
      { name: 'Classes', href: '/principal/classes', icon: BookOpen, section: 'Academics' },
      { name: 'Teachers', href: '/principal/teachers', icon: Users, section: 'Academics' },
      { name: 'Students', href: '/principal/students', icon: GraduationCap, section: 'Academics' },
      { name: 'Student ID Cards', href: '/principal/student-cards', icon: IdCard, moduleKey: 'pro_print', section: 'Academics' },
      { name: 'Teacher ID Cards', href: '/principal/teacher-cards', icon: BadgeCheck, moduleKey: 'pro_print', section: 'Academics' },
      { name: 'Exam Results', href: '/principal/exam-results', icon: FileCheck, section: 'Academics' },
      { name: 'Reports', href: '/principal/reports', icon: PieChart, section: 'Reports & Comms' },
      { name: 'Announcements', href: '/principal/announcements', icon: Megaphone, section: 'Reports & Comms' },
      { name: 'News Feed', href: '/principal/news-manage', icon: Newspaper, section: 'Reports & Comms' },
      { name: 'Settings', href: '/settings', icon: Settings, section: 'Reports & Comms' },
    ],
    vice_principal: [
      { name: 'Dashboard', href: '/vice_principal/dashboard', icon: LayoutDashboard },
      { name: 'Teacher Attendance', href: '/vice_principal/teacher-attendance', icon: ScanLine, moduleKey: 'attendance', section: 'Operations' },
      { name: 'Student Attendance', href: '/vice_principal/attendance', icon: Calendar, moduleKey: 'attendance', section: 'Operations' },
      { name: 'Fee Collection', href: '/vice_principal/fees', icon: CreditCard, moduleKey: 'fees', section: 'Finance' },
      { name: 'Settings', href: '/settings', icon: Settings, section: 'System' },
    ],
    accountant: [
      { name: 'Dashboard', href: '/accountant/dashboard', icon: LayoutDashboard },
      { name: 'Fee Collection', href: '/accountant/fees', icon: CreditCard, moduleKey: 'fees', section: 'Finance' },
      { name: 'Expense Registry', href: '/accountant/expenses', icon: DollarSign, moduleKey: 'fees', section: 'Finance' },
      { name: 'Accounting & Inventory', href: '/accountant/erp', icon: BookOpen, moduleKeys: ['fees', 'inventory'], section: 'Finance' },
      { name: 'Financial Reports', href: '/accountant/reports', icon: PieChart, moduleKey: 'fees', section: 'Finance' },
      { name: 'Teacher Attendance', href: '/accountant/teacher-attendance', icon: ScanLine, moduleKey: 'attendance', section: 'Staff' },
      { name: 'Teacher ID Cards', href: '/accountant/teacher-cards', icon: BadgeCheck, moduleKey: 'pro_print', section: 'Staff' },
      { name: 'Settings', href: '/settings', icon: Settings, section: 'System' },
    ],
    parent: [
      { name: 'Dashboard', href: '/parent/dashboard', icon: LayoutDashboard },
      { name: 'Children Status', href: '/parent/children', icon: GraduationCap, section: 'Family' },
      { name: 'Fees & Dues', href: '/parent/fees', icon: CreditCard, moduleKey: 'fees', section: 'Family' },
      { name: 'Class Diary', href: '/parent/diary', icon: BookOpen, moduleKey: 'diaries', section: 'Family' },
      { name: 'Settings', href: '/settings', icon: Settings, section: 'System' },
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
  const schoolSubtitle = activeTenant?.schoolCode?.trim() || 'Campus Portal';

  const resolvedLogoSrc =
    customLogoSrc && !customLogoError
      ? customLogoSrc
      : !logoError
        ? '/assets/logo.png'
        : '';

  const labelTransitionClass = cn(
    'min-w-0 whitespace-nowrap overflow-hidden transition-[opacity,transform] duration-200 ease-out',
    isCollapsed ? 'lg:opacity-0 lg:-translate-x-2 lg:pointer-events-none' : 'lg:opacity-100 lg:translate-x-0'
  );

  return (
    <TooltipProvider delayDuration={80}>
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/65 backdrop-blur-[2px] touch-none lg:hidden transition-opacity duration-200 print:hidden"
          onClick={() => setIsOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Outer wrapper lets the floating collapse seam button sit unclipped ABOVE Header (z-30) and BELOW modals (z-50) */}
      <div className="relative shrink-0 print:hidden lg:z-40">
        <aside
          aria-label="Sidebar Navigation"
          style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
          className={cn(
            'fixed inset-y-0 z-50 flex flex-col bg-[#0B1120] text-slate-200 pt-safe pb-safe overflow-hidden',
            'w-[268px] max-w-[85vw]',
            'transform transition-transform duration-300',
            'lg:static lg:h-full lg:translate-x-0 lg:max-w-none lg:transition-[width] lg:duration-300 lg:will-change-[width]',
            isCollapsed ? 'lg:w-[72px]' : 'lg:w-[240px] xl:w-[264px]',
            isRtl
              ? cn(
                  'right-0 border-l border-white/[0.07] pr-safe',
                  isOpen ? 'translate-x-0' : 'translate-x-full'
                )
              : cn(
                  'left-0 border-r border-white/[0.07] pl-safe',
                  isOpen ? 'translate-x-0' : '-translate-x-full'
                )
          )}
        >
          {/* Subtle top ambient sheen */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-emerald-500/[0.05] via-emerald-500/[0.015] to-transparent"
          />

          <div className="relative h-full flex flex-col z-10 min-w-0">
            {/* Fixed 64px Header aligns pixel-for-pixel with main Header border; logo stays locked at X=36px */}
            <div className="h-16 px-4 flex items-center justify-between gap-2 border-b border-white/[0.07] shrink-0">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                {/* Pure white emblem box matches BLS crest background seamlessly */}
                <div className="h-10 w-10 rounded-xl bg-white ring-1 ring-white/25 shadow-[0_2px_10px_rgba(0,0,0,0.35)] shrink-0 flex items-center justify-center overflow-hidden p-[3px]">
                  {resolvedLogoSrc ? (
                    <img
                      src={resolvedLogoSrc}
                      alt={schoolName}
                      onError={() => {
                        if (customLogoSrc && !customLogoError) {
                          setCustomLogoError(true);
                        } else {
                          setLogoError(true);
                        }
                      }}
                      className="h-full w-full object-contain select-none"
                    />
                  ) : (
                    <Building2 className="h-5 w-5 text-emerald-700" aria-hidden="true" />
                  )}
                </div>

                <div className={cn('min-w-0 flex-1', labelTransitionClass)}>
                  <p
                    className="text-white font-extrabold text-[14px] tracking-tight leading-tight uppercase truncate"
                    title={schoolName}
                  >
                    {schoolName}
                  </p>
                  <p
                    className="text-emerald-400/90 text-[10.5px] font-semibold tracking-[0.06em] mt-0.5 uppercase truncate"
                    title={schoolSubtitle}
                  >
                    {schoolSubtitle}
                  </p>
                </div>
              </div>

              <button
                type="button"
                data-compact="true"
                onClick={() => setIsOpen(false)}
                aria-label="Close navigation menu"
                className="lg:hidden h-10 w-10 min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Navigation List: fixed 48px icon slot keeps every icon aligned with logo center (36px) */}
            <nav className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain px-3 py-3 space-y-0.5 scroll-touch">
              {currentNav.map((item, idx) => {
                const prevSection = idx > 0 ? currentNav[idx - 1]?.section : undefined;
                const showSectionHeader = Boolean(item.section && item.section !== prevSection);
                const Icon = item.icon;

                const linkElement = (
                  <NavLink
                    to={item.href}
                    onClick={() => setIsOpen(false)}
                    aria-label={isCollapsed ? item.name : undefined}
                    className={({ isActive }) =>
                      cn(
                        'relative flex items-center h-10 min-h-[44px] lg:min-h-[40px] w-full rounded-xl overflow-hidden group transition-[background-color,color,box-shadow] duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80',
                        isActive
                          ? 'bg-gradient-to-r from-emerald-500/[0.15] via-emerald-500/[0.06] to-white/[0.03] text-white ring-1 ring-inset ring-emerald-400/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                          : 'text-slate-300/90 hover:bg-white/[0.06] hover:text-white'
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {/* Inset vertical accent bar (never clips the rounded pill edge) */}
                        <span
                          aria-hidden="true"
                          className={cn(
                            'pointer-events-none absolute top-1/2 -translate-y-1/2 w-[3px] h-[18px] rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)] transition-opacity duration-200',
                            isRtl ? 'right-[4px]' : 'left-[4px]',
                            isActive
                              ? isCollapsed
                                ? 'lg:opacity-0 opacity-100'
                                : 'opacity-100'
                              : 'opacity-0'
                          )}
                        />

                        {/* Fixed 48px icon column: 12px nav padding + 24px = 36px exact center */}
                        <span className="w-12 h-full shrink-0 flex items-center justify-center">
                          <Icon
                            className={cn(
                              'h-[18px] w-[18px] transition-colors duration-150',
                              isActive
                                ? 'text-emerald-300'
                                : 'text-slate-400 group-hover:text-slate-100'
                            )}
                          />
                        </span>

                        <span
                          className={cn(
                            'text-[13px] tracking-[-0.005em] truncate pe-3',
                            isActive ? 'font-semibold text-white' : 'font-medium',
                            labelTransitionClass
                          )}
                        >
                          {item.name}
                        </span>
                      </>
                    )}
                  </NavLink>
                );

                return (
                  <div key={item.href}>
                    {showSectionHeader && (
                      <div
                        className={cn(
                          'relative h-7 flex items-end pb-1.5',
                          idx > 0 && 'mt-2'
                        )}
                      >
                        <span
                          className={cn(
                            'px-3.5 text-[10px] font-semibold uppercase tracking-[0.09em] text-slate-500 whitespace-nowrap overflow-hidden transition-opacity duration-200',
                            isCollapsed ? 'lg:opacity-0' : 'lg:opacity-100'
                          )}
                        >
                          {item.section}
                        </span>
                        {/* Collapsed hairline divider fades in smoothly without vertical shift */}
                        <span
                          aria-hidden="true"
                          className={cn(
                            'pointer-events-none hidden lg:block absolute left-1/2 -translate-x-1/2 bottom-2.5 h-px w-6 bg-white/10 transition-opacity duration-200',
                            isCollapsed ? 'opacity-100' : 'opacity-0'
                          )}
                        />
                      </div>
                    )}

                    {isCollapsed ? (
                      <Tooltip>
                        <TooltipTrigger asChild>{linkElement}</TooltipTrigger>
                        <TooltipContent
                          side={isRtl ? 'left' : 'right'}
                          sideOffset={10}
                          className="hidden lg:block bg-slate-900 text-white border-white/10 text-xs font-semibold px-2.5 py-1.5 rounded-lg shadow-xl"
                        >
                          {item.name}
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      linkElement
                    )}
                  </div>
                );
              })}
            </nav>

            {isSuperAdminImpersonating && (
              <div className="px-3 py-2 border-t border-white/[0.07] shrink-0">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      disabled={isExitingImpersonation}
                      onClick={() => void handleExitImpersonation()}
                      aria-label="Back to SuperAdmin"
                      className="w-full h-10 min-h-[44px] lg:min-h-[40px] rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center overflow-hidden transition-colors disabled:opacity-60"
                    >
                      <span className="w-12 h-full shrink-0 flex items-center justify-center">
                        <ArrowLeft className="h-4 w-4" />
                      </span>
                      <span className={cn('truncate pe-3', labelTransitionClass)}>
                        {isExitingImpersonation ? 'Returning...' : 'Back to SuperAdmin'}
                      </span>
                    </button>
                  </TooltipTrigger>
                  {isCollapsed && (
                    <TooltipContent
                      side={isRtl ? 'left' : 'right'}
                      sideOffset={10}
                      className="hidden lg:block bg-slate-900 text-white border-white/10 text-xs font-semibold px-2.5 py-1.5 rounded-lg shadow-xl"
                    >
                      Back to SuperAdmin
                    </TooltipContent>
                  )}
                </Tooltip>
              </div>
            )}

            {/* Mobile (<640px) Theme & Logout Controls */}
            <div className="sm:hidden px-3 py-2.5 border-t border-white/[0.07] grid grid-cols-2 gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setTheme(currentTheme === 'dark' ? 'light' : 'dark')}
                className="min-h-[44px] px-3 rounded-xl bg-white/[0.05] hover:bg-white/10 text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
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

            {/* Clean Footer with locked 36px dot alignment */}
            <div className="px-3 py-3 border-t border-white/[0.07] shrink-0">
              <div
                className="h-8 flex items-center justify-between overflow-hidden"
                title={`${formatRoleLabel(user.role)} • v${CURRENT_APP_VERSION}`}
              >
                <div className="flex items-center min-w-0 flex-1">
                  <span className="w-12 shrink-0 flex items-center justify-center">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]" />
                  </span>
                  <span
                    className={cn(
                      'text-[11px] font-semibold text-slate-300 uppercase tracking-[0.07em] truncate',
                      labelTransitionClass
                    )}
                  >
                    {formatRoleLabel(user.role)}
                  </span>
                </div>
                <span
                  className={cn(
                    'text-[10.5px] font-mono font-medium text-slate-400 px-2 py-0.5 rounded-md bg-white/[0.05] border border-white/[0.07] tabular-nums shrink-0',
                    labelTransitionClass
                  )}
                >
                  v{CURRENT_APP_VERSION}
                </span>
              </div>
            </div>
          </div>
        </aside>

        {/* Floating Seam Collapse Toggle Button — centered on the 64px header seam above Header (z-30) */}
        <button
          type="button"
          data-compact="true"
          onClick={() => setIsCollapsed((prev) => !prev)}
          aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!isCollapsed}
          title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className={cn(
            'hidden lg:flex absolute top-[50px] z-40 h-7 w-7 rounded-full items-center justify-center',
            'bg-[#0F172A] border border-white/20 ring-2 ring-white dark:ring-slate-950 text-slate-200 hover:text-white hover:bg-emerald-600 hover:border-emerald-400 hover:scale-105 active:scale-95',
            'shadow-[0_4px_12px_rgba(0,0,0,0.35)] transition-[background-color,border-color,color,transform] duration-200',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400',
            isRtl ? '-left-[14px]' : '-right-[14px]'
          )}
        >
          <ChevronLeft
            style={{ transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
            className={cn(
              'h-3.5 w-3.5 transition-transform duration-300',
              isRtl ? (isCollapsed ? '' : 'rotate-180') : isCollapsed ? 'rotate-180' : ''
            )}
          />
        </button>
      </div>
    </TooltipProvider>
  );
}
