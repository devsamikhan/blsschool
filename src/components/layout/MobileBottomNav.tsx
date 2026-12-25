import { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard,
  Users,
  BookOpen,
  Package,
  Calendar,
  CreditCard,
  DollarSign,
  PieChart,
  GraduationCap,
  ScanLine,
  Settings,
  Building2,
  Layers,
  Rocket,
  Menu,
  LucideIcon,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { hasModuleEnabled, SUPERADMIN_TENANT_ID } from '@/lib/saas/tenantManager';
import { cn } from '../../lib/utils';
import type { SaaSModuleKey, UserRole } from '@/types';

interface MobileBottomNavProps {
  onOpenSidebar: () => void;
}

interface BottomNavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  moduleKey?: SaaSModuleKey;
  moduleKeys?: SaaSModuleKey[];
}

const ROLE_TABS: Record<Exclude<UserRole, 'student'>, BottomNavItem[]> = {
  superadmin: [
    { label: 'Overview', href: '/superadmin/dashboard', icon: LayoutDashboard },
    { label: 'Tenants', href: '/superadmin/tenants', icon: Building2 },
    { label: 'Plans', href: '/superadmin/plans', icon: Layers },
    { label: 'Releases', href: '/superadmin/releases', icon: Rocket },
  ],
  admin: [
    { label: 'Home', href: '/admin/dashboard', icon: LayoutDashboard },
    { label: 'Users', href: '/admin/users', icon: Users },
    { label: 'Classes', href: '/admin/classes', icon: BookOpen },
    { label: 'Inventory', href: '/admin/accounting-erp?tab=inventory', icon: Package, moduleKey: 'inventory' },
  ],
  principal: [
    { label: 'Home', href: '/principal/dashboard', icon: LayoutDashboard },
    { label: 'Attend.', href: '/principal/attendance', icon: Calendar, moduleKey: 'attendance' },
    { label: 'Diaries', href: '/principal/diaries', icon: BookOpen, moduleKey: 'diaries' },
    { label: 'Reports', href: '/principal/reports', icon: PieChart },
  ],
  vice_principal: [
    { label: 'Home', href: '/vice_principal/dashboard', icon: LayoutDashboard },
    { label: 'Teachers', href: '/vice_principal/teacher-attendance', icon: ScanLine, moduleKey: 'attendance' },
    { label: 'Students', href: '/vice_principal/attendance', icon: Calendar, moduleKey: 'attendance' },
    { label: 'Fees', href: '/vice_principal/fees', icon: CreditCard, moduleKey: 'fees' },
  ],
  teacher: [
    { label: 'Home', href: '/teacher/dashboard', icon: LayoutDashboard },
    { label: 'Attend.', href: '/teacher/attendance', icon: Calendar, moduleKey: 'attendance' },
    { label: 'Diary', href: '/teacher/diary', icon: BookOpen, moduleKey: 'diaries' },
    { label: 'Settings', href: '/settings', icon: Settings },
  ],
  accountant: [
    { label: 'Home', href: '/accountant/dashboard', icon: LayoutDashboard },
    { label: 'Fees', href: '/accountant/fees', icon: CreditCard, moduleKey: 'fees' },
    { label: 'Expenses', href: '/accountant/expenses', icon: DollarSign, moduleKey: 'fees' },
    { label: 'Reports', href: '/accountant/reports', icon: PieChart, moduleKey: 'fees' },
    { label: 'ERP', href: '/accountant/erp', icon: BookOpen, moduleKeys: ['fees', 'inventory'] },
  ],
  parent: [
    { label: 'Home', href: '/parent/dashboard', icon: LayoutDashboard },
    { label: 'Children', href: '/parent/children', icon: GraduationCap },
    { label: 'Fees', href: '/parent/fees', icon: CreditCard, moduleKey: 'fees' },
    { label: 'Diary', href: '/parent/diary', icon: BookOpen, moduleKey: 'diaries' },
  ],
};

export function MobileBottomNav({ onOpenSidebar }: MobileBottomNavProps) {
  const { user, activeTenant, impersonatedTenantId } = useAuth();
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const isTextInputElement = (el: Element | null): boolean => {
      if (!el || !(el instanceof HTMLElement)) return false;
      if (el.isContentEditable) return true;
      const tag = el.tagName;
      if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (tag === 'INPUT') {
        const type = (el as HTMLInputElement).type?.toLowerCase() || 'text';
        return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'hidden'].includes(type);
      }
      return false;
    };

    let blurTimer: number | undefined;

    const evaluateKeyboard = () => {
      const isSmallScreen = window.innerWidth < 1024;
      if (!isSmallScreen) {
        setIsKeyboardOpen(false);
        return;
      }
      const isCoarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
      const vv = window.visualViewport;
      const viewportShrunk = vv ? window.innerHeight - vv.height > 140 : false;
      const focusedInput = isTextInputElement(document.activeElement);
      setIsKeyboardOpen(viewportShrunk || (isCoarse && focusedInput));
    };

    const onFocusIn = () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      evaluateKeyboard();
    };

    const onFocusOut = () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(evaluateKeyboard, 100);
    };

    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('resize', evaluateKeyboard);
    window.visualViewport?.addEventListener('resize', evaluateKeyboard);

    return () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('resize', evaluateKeyboard);
      window.visualViewport?.removeEventListener('resize', evaluateKeyboard);
    };
  }, []);

  if (!user || user.role === 'student' || isKeyboardOpen) return null;

  const isSuperAdminImpersonating = Boolean(
    user.role === 'superadmin' &&
      impersonatedTenantId &&
      impersonatedTenantId !== SUPERADMIN_TENANT_ID
  );
  const role = (isSuperAdminImpersonating ? 'admin' : user.role) as Exclude<UserRole, 'student'>;
  const rawTabs = ROLE_TABS[role] || [];

  const visibleTabs = rawTabs.filter((tab) => {
    if (role === 'superadmin') return true;
    if (tab.moduleKeys?.length) {
      return tab.moduleKeys.some((key) => hasModuleEnabled(key, activeTenant));
    }
    if (!tab.moduleKey) return true;
    return hasModuleEnabled(tab.moduleKey, activeTenant);
  });

  return (
    <nav
      aria-label="Mobile Bottom Navigation"
      className="lg:hidden fixed inset-x-0 bottom-0 z-30 pb-safe pl-safe pr-safe print:hidden bg-white/95 dark:bg-slate-950/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 shadow-[0_-4px_20px_rgba(15,23,42,0.06)] dark:shadow-[0_-4px_20px_rgba(0,0,0,0.35)]"
    >
      <div className="flex items-stretch justify-around px-0.5 sm:px-1 py-1 gap-0.5">
        {visibleTabs.map((item) => (
          <NavLink
            key={item.href}
            to={item.href}
            className={({ isActive }) =>
              cn(
                'relative min-h-[48px] flex-1 min-w-0 px-0.5 sm:px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight rounded-xl transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500',
                isActive
                  ? 'text-indigo-600 dark:text-emerald-400 bg-indigo-50/80 dark:bg-emerald-950/40'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              )
            }
          >
            {({ isActive }) => (
              <>
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute top-0.5 w-6 h-0.5 rounded-full bg-indigo-600 dark:bg-emerald-400"
                  />
                )}
                <item.icon className="h-[18px] w-[18px] shrink-0" />
                <span className="truncate max-w-full leading-tight">{item.label}</span>
              </>
            )}
          </NavLink>
        ))}

        <button
          type="button"
          data-compact="true"
          onClick={onOpenSidebar}
          aria-label="Open navigation menu"
          className="relative min-h-[48px] flex-1 min-w-0 px-0.5 sm:px-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold tracking-tight rounded-xl text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100/70 dark:hover:bg-slate-800/60 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <Menu className="h-[18px] w-[18px] shrink-0" />
          <span className="truncate max-w-full leading-tight">Menu</span>
        </button>
      </div>
    </nav>
  );
}
