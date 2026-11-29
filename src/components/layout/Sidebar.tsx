import { NavLink } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { cn } from '../../lib/utils';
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
  Package,
} from 'lucide-react';

interface SidebarProps {
  isOpen: boolean;
  setIsOpen: (isOpen: boolean) => void;
}

export function Sidebar({ isOpen, setIsOpen }: SidebarProps) {
  const { user } = useAuth();

  if (!user) return null;

  const role = user.role;

  const navigation = {
    admin: [
      { name: 'Dashboard', href: '/admin/dashboard', icon: LayoutDashboard },
      { name: 'Manage Users', href: '/admin/users', icon: Users },
      { name: 'Manage Classes', href: '/admin/classes', icon: BookOpen },
      { name: 'Teacher Assignment', href: '/admin/teacher-assignment', icon: UserPlus },
      { name: 'Bulk Operations', href: '/admin/bulk', icon: Upload },
      { name: 'Inventory', href: '/admin/inventory', icon: Package },
      { name: 'School & DB Settings', href: '/admin/settings', icon: Settings },
    ],
    teacher: [
      { name: 'Dashboard', href: '/teacher/dashboard', icon: LayoutDashboard },
      { name: 'Attendance', href: '/teacher/attendance', icon: Calendar },
      { name: 'Class Diary', href: '/teacher/diary', icon: BookOpen },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    principal: [
      { name: 'Dashboard', href: '/principal/dashboard', icon: LayoutDashboard },
      { name: 'Attendance', href: '/principal/attendance', icon: Calendar },
      { name: 'Classes', href: '/principal/classes', icon: BookOpen },
      { name: 'Teachers', href: '/principal/teachers', icon: Users },
      { name: 'Students', href: '/principal/students', icon: GraduationCap },
      { name: 'Announcements', href: '/principal/announcements', icon: Megaphone },
      { name: 'Reports', href: '/principal/reports', icon: PieChart },
      { name: 'Exam Results', href: '/principal/exam-results', icon: FileCheck },
      { name: 'Academic Diaries', href: '/principal/diaries', icon: BookOpen },
      { name: 'News Feed', href: '/principal/news-manage', icon: Newspaper },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    accountant: [
      { name: 'Dashboard', href: '/accountant/dashboard', icon: LayoutDashboard },
      { name: 'Fee Collection', href: '/accountant/fees', icon: CreditCard },
      { name: 'Expense Registry', href: '/accountant/expenses', icon: DollarSign },
      { name: 'Financial Reports', href: '/accountant/reports', icon: PieChart },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
    parent: [
      { name: 'Dashboard', href: '/parent/dashboard', icon: LayoutDashboard },
      { name: 'Children Status', href: '/parent/children', icon: GraduationCap },
      { name: 'Class Diary', href: '/parent/diary', icon: BookOpen },
      { name: 'Settings', href: '/settings', icon: Settings },
    ],
  };

  const currentNav = navigation[role as keyof typeof navigation] || [];

  return (
    <aside
      className={cn(
        'fixed inset-y-0 left-0 z-50 w-72 transform transition-all duration-500 ease-in-out lg:static lg:translate-x-0',
        isOpen ? 'translate-x-0' : '-translate-x-full',
        'bg-slate-950 border-r border-slate-900 overflow-hidden'
      )}
    >
      <div className="relative h-full flex flex-col z-10">
        <div className="p-6 pb-4">
          <div className="flex items-center gap-3 mb-6 group cursor-default">
            <div className="p-2 bg-emerald-500 rounded-xl shadow-sm">
              <img src="/assets/logo.png" alt="BLS" className="h-6 w-6 object-contain" />
            </div>
            <div>
              <p className="text-white font-extrabold text-lg tracking-tight leading-none uppercase">BLS Esakhel</p>
              <p className="text-emerald-400 text-[10px] font-semibold tracking-wider mt-1">School Management</p>
            </div>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-4 py-2 space-y-1 custom-scrollbar">
          {currentNav.map((item) => (
            <NavLink
              key={item.href}
              to={item.href}
              onClick={() => setIsOpen(false)}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 px-3.5 py-3 rounded-xl transition-all duration-200 group relative',
                  isActive
                    ? 'bg-white/10 text-white font-semibold'
                    : 'text-slate-400 hover:bg-white/5 hover:text-white font-medium'
                )
              }
            >
              {({ isActive }) => (
                <>
                  <item.icon className={cn(
                    'h-4.5 w-4.5 transition-colors',
                    isActive ? 'text-white' : 'text-slate-400 group-hover:text-slate-200'
                  )} />
                  <span className="text-xs tracking-wider uppercase">
                    {item.name}
                  </span>
                  {isActive && (
                    <div className="absolute left-0 w-1 h-5 bg-emerald-500 rounded-r-full" />
                  )}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="p-4 mt-auto border-t border-slate-900">
          <div className="flex items-center justify-between px-2 py-1">
            <div className="flex items-center gap-2">
              <div className="w-2 h-2 rounded-full bg-emerald-500" />
              <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">{user.role}</span>
            </div>
            <span className="text-[10px] text-slate-500">v2.0</span>
          </div>
        </div>
      </div>
    </aside>
  );
}
