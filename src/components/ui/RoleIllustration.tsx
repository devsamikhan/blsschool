import { useState, useEffect } from 'react';
import { cn } from '@/lib/utils';
import { UserRole } from '@/types';

import roleAdminImg from '@/assets/illustrations/role_admin.jpg';
import rolePrincipalImg from '@/assets/illustrations/role_principal.jpg';
import roleTeacherImg from '@/assets/illustrations/role_teacher.jpg';
import roleStudentImg from '@/assets/illustrations/role_student.jpg';
import roleParentImg from '@/assets/illustrations/role_parent.jpg';
import roleAccountantImg from '@/assets/illustrations/role_accountant.jpg';
import authWelcomeImg from '@/assets/illustrations/auth_welcome.jpg';
import meshNetworkImg from '@/assets/illustrations/mesh_network.jpg';

export type IllustrationKey =
  | UserRole
  | 'auth'
  | 'mesh';

export const ILLUSTRATION_ASSETS: Record<IllustrationKey, string> = {
  superadmin: roleAdminImg,
  admin: roleAdminImg,
  principal: rolePrincipalImg,
  vice_principal: rolePrincipalImg,
  teacher: roleTeacherImg,
  student: roleStudentImg,
  parent: roleParentImg,
  accountant: roleAccountantImg,
  auth: authWelcomeImg,
  mesh: meshNetworkImg,
};

export type ModuleTopic =
  | 'dashboard'
  | 'users'
  | 'teachers'
  | 'classes'
  | 'homework'
  | 'attendance'
  | 'diary'
  | 'announcements'
  | 'news'
  | 'results'
  | 'exams'
  | 'fees'
  | 'expenses'
  | 'reports'
  | 'agents'
  | 'provisioning'
  | 'inventory'
  | 'logs'
  | 'settings'
  | 'network';

const TOPIC_META: Record<ModuleTopic, { badge: string; accent: string }> = {
  dashboard: { badge: 'Command Overview', accent: 'from-indigo-500/10 to-emerald-500/10 border-indigo-200/70 dark:border-indigo-800/60' },
  users: { badge: 'People & Admissions', accent: 'from-blue-500/10 to-indigo-500/10 border-blue-200/70 dark:border-blue-800/60' },
  teachers: { badge: 'Faculty Directory', accent: 'from-blue-500/10 to-emerald-500/10 border-blue-200/70 dark:border-blue-800/60' },
  classes: { badge: 'Classrooms & Promotion', accent: 'from-emerald-500/10 to-teal-500/10 border-emerald-200/70 dark:border-emerald-800/60' },
  homework: { badge: 'Assignments & Grading', accent: 'from-emerald-500/10 to-indigo-500/10 border-emerald-200/70 dark:border-emerald-800/60' },
  attendance: { badge: 'Attendance Tracking', accent: 'from-cyan-500/10 to-emerald-500/10 border-cyan-200/70 dark:border-cyan-800/60' },
  diary: { badge: 'Digital Class Diary', accent: 'from-amber-500/10 to-emerald-500/10 border-amber-200/70 dark:border-amber-800/60' },
  announcements: { badge: 'Campus Broadcasts', accent: 'from-indigo-500/10 to-purple-500/10 border-indigo-200/70 dark:border-indigo-800/60' },
  news: { badge: 'Campus News Feed', accent: 'from-indigo-500/10 to-amber-500/10 border-indigo-200/70 dark:border-indigo-800/60' },
  results: { badge: 'Exams & Report Cards', accent: 'from-amber-500/10 to-indigo-500/10 border-amber-200/70 dark:border-amber-800/60' },
  exams: { badge: 'Exams & Assessments', accent: 'from-amber-500/10 to-indigo-500/10 border-amber-200/70 dark:border-amber-800/60' },
  fees: { badge: 'Fee Ledger & Challans', accent: 'from-emerald-500/10 to-blue-500/10 border-emerald-200/70 dark:border-emerald-800/60' },
  expenses: { badge: 'Expenses & Payroll', accent: 'from-rose-500/10 to-amber-500/10 border-rose-200/70 dark:border-rose-800/60' },
  reports: { badge: 'Institutional Audits', accent: 'from-indigo-500/10 to-cyan-500/10 border-indigo-200/70 dark:border-indigo-800/60' },
  agents: { badge: '32 Bounded AI Agents', accent: 'from-indigo-500/10 to-emerald-500/10 border-indigo-200/70 dark:border-indigo-800/60' },
  provisioning: { badge: 'Zero-Trust Access Keys', accent: 'from-purple-500/10 to-indigo-500/10 border-purple-200/70 dark:border-purple-800/60' },
  inventory: { badge: 'Campus Assets', accent: 'from-teal-500/10 to-slate-500/10 border-teal-200/70 dark:border-teal-800/60' },
  logs: { badge: 'Audit & Restore Center', accent: 'from-rose-500/10 to-indigo-500/10 border-rose-200/70 dark:border-rose-800/60' },
  settings: { badge: 'Preferences & Security', accent: 'from-slate-500/10 to-indigo-500/10 border-slate-200/70 dark:border-slate-800/60' },
  network: { badge: 'P2P LAN Mesh Sync', accent: 'from-emerald-500/10 to-cyan-500/10 border-emerald-200/70 dark:border-emerald-800/60' },
};

export function inferModuleTopicFromPath(pathname: string): ModuleTopic {
  if (pathname.includes('/superadmin/tenants')) return 'provisioning';
  if (pathname.includes('/superadmin/plans')) return 'fees';
  if (pathname.includes('/superadmin/releases')) return 'network';
  if (pathname.includes('/homework')) return 'homework';
  if (pathname.includes('/attendance')) return 'attendance';
  if (pathname.includes('/diary') || pathname.includes('/diaries')) return 'diary';
  if (pathname.includes('/announcements') || pathname.includes('/news')) return 'announcements';
  if (pathname.includes('/results') || pathname.includes('/exam')) return 'results';
  if (pathname.includes('/fees')) return 'fees';
  if (pathname.includes('/expenses')) return 'expenses';
  if (pathname.includes('/reports')) return 'reports';
  if (pathname.includes('/agents')) return 'agents';
  if (pathname.includes('/provisioning')) return 'provisioning';
  if (pathname.includes('/inventory')) return 'inventory';
  if (pathname.includes('/logs')) return 'logs';
  if (pathname.includes('/classes')) return 'classes';
  if (pathname.includes('/users') || pathname.includes('/students') || pathname.includes('/teachers') || pathname.includes('/teacher-assignment') || pathname.includes('/children')) return 'users';
  if (pathname.includes('/settings')) return 'settings';
  return 'dashboard';
}

/**
 * Crisp inline vector spot illustration tailored per module topic (infinitely sharp on Windows & Android APK).
 */
export function ModuleSpotSvg({ topic, className }: { topic: ModuleTopic; className?: string }) {
  const palette: Record<ModuleTopic, { primary: string; secondary: string }> = {
    dashboard: { primary: '#4F46E5', secondary: '#10B981' },
    users: { primary: '#2563EB', secondary: '#4F46E5' },
    teachers: { primary: '#2563EB', secondary: '#10B981' },
    classes: { primary: '#10B981', secondary: '#0D9488' },
    homework: { primary: '#10B981', secondary: '#4F46E5' },
    attendance: { primary: '#06B6D4', secondary: '#10B981' },
    diary: { primary: '#F59E0B', secondary: '#10B981' },
    announcements: { primary: '#4F46E5', secondary: '#8B5CF6' },
    news: { primary: '#4F46E5', secondary: '#F59E0B' },
    results: { primary: '#F59E0B', secondary: '#4F46E5' },
    exams: { primary: '#F59E0B', secondary: '#4F46E5' },
    fees: { primary: '#10B981', secondary: '#1565C0' },
    expenses: { primary: '#E11D48', secondary: '#F59E0B' },
    reports: { primary: '#4F46E5', secondary: '#06B6D4' },
    agents: { primary: '#4F46E5', secondary: '#10B981' },
    provisioning: { primary: '#7C3AED', secondary: '#4F46E5' },
    inventory: { primary: '#0D9488', secondary: '#475569' },
    logs: { primary: '#E11D48', secondary: '#4F46E5' },
    settings: { primary: '#475569', secondary: '#4F46E5' },
    network: { primary: '#10B981', secondary: '#06B6D4' },
  };
  const { primary, secondary } = palette[topic] || palette.dashboard;

  return (
    <svg
      viewBox="0 0 96 72"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cn('w-16 h-12 shrink-0', className)}
      aria-hidden="true"
    >
      <rect x="6" y="10" width="84" height="54" rx="12" fill={primary} fillOpacity="0.1" stroke={primary} strokeOpacity="0.28" strokeWidth="1.5" />
      <rect x="16" y="20" width="38" height="8" rx="4" fill={primary} />
      <rect x="16" y="34" width="26" height="6" rx="3" fill={primary} fillOpacity="0.45" />
      <rect x="16" y="45" width="32" height="6" rx="3" fill={secondary} fillOpacity="0.55" />
      <circle cx="71" cy="36" r="14" fill={secondary} fillOpacity="0.18" stroke={secondary} strokeWidth="1.8" />
      <path d="M65 36L69 40L77 32" stroke={secondary} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface RoleIllustrationCardProps {
  illustrationKey: IllustrationKey;
  topic?: ModuleTopic;
  title?: string;
  subtitle?: string;
  compact?: boolean;
  className?: string;
}

/**
 * Cohesive SaaS Illustration Banner / Strip for Role Dashboards & Pages.
 */
export function RoleIllustrationBanner({
  illustrationKey,
  topic = 'dashboard',
  title,
  subtitle,
  compact = false,
  className,
}: RoleIllustrationCardProps) {
  const src = ILLUSTRATION_ASSETS[illustrationKey] || ILLUSTRATION_ASSETS.admin;
  const meta = TOPIC_META[topic] || TOPIC_META.dashboard;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const isSuperAdmin = illustrationKey === 'superadmin';
  const accentClasses = isSuperAdmin
    ? 'from-violet-500/10 to-indigo-500/10 border-violet-200/70 dark:border-violet-800/60'
    : meta.accent;

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-xl sm:rounded-2xl border bg-gradient-to-r px-3 py-2 sm:p-4 shadow-sm transition-all print:hidden',
        accentClasses,
        className
      )}
    >
      <div className="flex items-center justify-between gap-2 sm:gap-4 min-h-[26px] sm:min-h-0">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
          <ModuleSpotSvg topic={topic} className="hidden sm:block" />
          <div className="flex flex-col items-start gap-1 sm:block min-w-0 flex-1">
            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-white/80 dark:bg-slate-900/80 text-slate-700 dark:text-slate-200 border border-slate-200/70 dark:border-slate-700 shrink-0">
              {isSuperAdmin && topic === 'dashboard' ? 'SaaS Control Plane' : meta.badge}
            </span>
            {title && (
              <p className="w-full text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate sm:mt-1 min-w-0">
                {title}
              </p>
            )}
            {subtitle && (
              <p className={cn('text-[11px] text-slate-600 dark:text-slate-400 truncate', compact ? 'hidden sm:block' : 'hidden sm:block')}>
                {subtitle}
              </p>
            )}
          </div>
        </div>

        <div
          className={cn(
            'hidden sm:flex shrink-0 overflow-hidden rounded-xl border border-white/70 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm items-center justify-center',
            compact ? 'w-32 h-[4.5rem]' : 'w-44 h-24'
          )}
        >
          {imgFailed ? (
            <ModuleSpotSvg topic={topic} className="w-14 h-10" />
          ) : (
            <img
              src={src}
              alt={`${illustrationKey} illustration`}
              className="w-full h-full object-cover"
              loading="lazy"
              onError={() => setImgFailed(true)}
            />
          )}
        </div>
      </div>
    </div>
  );
}
