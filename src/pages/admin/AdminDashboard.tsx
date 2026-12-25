import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from 'next-themes';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { getAllUsers, getAllClasses, getAllFeeRecords, getAllTeacherClasses, sanitizeUser } from '../../lib/api';
import { reactiveStore } from '../../lib/reactiveStore';
import { assertTenantIsolation, getActiveTenantId, getTenantUsageMetrics, hasModuleEnabled } from '../../lib/saas/tenantManager';
import { formatRs, isAdvanceFeeRecord, reconcileFeeTotals, resolveReceivedAmount, sanitizeMoney } from '../../lib/financeEngine';
import { getFinanceLaunchConfig, isFeeRecordOnOrAfterLaunch } from '@/lib/finance/launchConfig';
import type { User, Class, FeeRecord, TeacherClass } from '../../types';
import {
  Users,
  BookOpen,
  Plus,
  Settings,
  GraduationCap,
  Download,
  Package,
  ReceiptText,
  Printer,
  ArrowRight,
  AlertTriangle,
  MessageSquareOff,
  UserX,
  QrCode,
  IdCard,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { EVENTS, useEventListener } from '../../lib/events';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { FinancialPulse } from '../../components/dashboard/FinancialPulse';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { toast } from 'sonner';
import { listApprovalRequests } from '../../lib/security/rbacEngine';
import { formatRoleLabel } from '../../lib/pdf/pythonPrintClient';

const SENSITIVE_EXPORT_FIELDS = new Set([
  'password',
  'pin',
  'pinHash',
  'parentAccessPassword',
  'parentAccessPasswordHash',
  'passwordHash',
  'token',
  'sessionRevokedBefore',
]);

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  const raw = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function getInitials(name: string): string {
  const parts = (name || '?').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function AdminDashboard() {
  const { user, activeTenant } = useAuth();
  const queryClient = useQueryClient();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 639px)').matches : false
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const handleExportCSV = (data: Record<string, unknown>[], filename: string) => {
    if (!data || data.length === 0) {
      toast.error('No records to export.');
      return;
    }
    const keys = Object.keys(data[0]).filter((k) => !SENSITIVE_EXPORT_FIELDS.has(k));
    const headers = keys.map(escapeCsvCell).join(',');
    const rows = data.map((row) => keys.map((key) => escapeCsvCell(row[key])).join(',')).join('\n');

    const csvContent = 'data:text/csv;charset=utf-8,' + encodeURIComponent(`${headers}\n${rows}`);
    const link = document.createElement('a');
    link.setAttribute('href', csvContent);
    link.setAttribute('download', `${filename}_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success(`${filename}.csv exported.`);
  };

  // Queries
  const { data: users = [], isLoading: usersLoading } = useQuery({
    queryKey: ['users'],
    queryFn: getAllUsers,
  });

  const { data: classes = [], isLoading: classesLoading } = useQuery({
    queryKey: ['classes'],
    queryFn: getAllClasses,
  });

  const { data: fees = [], isLoading: feesLoading } = useQuery({
    queryKey: ['feeRecords'],
    queryFn: getAllFeeRecords,
  });

  const { data: teacherClasses = [], isLoading: tcLoading } = useQuery({
    queryKey: ['teacherClasses'],
    queryFn: getAllTeacherClasses,
  });

  const isLoading = usersLoading || classesLoading || feesLoading || tcLoading;

  // Real-time in-place React Query cache patching
  const resolvedTenantId = activeTenant?.id || user?.tenantId || getActiveTenantId();
  const lastTenantIdRef = useRef(resolvedTenantId);

  useEffect(() => {
    if (lastTenantIdRef.current !== resolvedTenantId) {
      lastTenantIdRef.current = resolvedTenantId;
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      void queryClient.invalidateQueries({ queryKey: ['classes'] });
      void queryClient.invalidateQueries({ queryKey: ['feeRecords'] });
      void queryClient.invalidateQueries({ queryKey: ['teacherClasses'] });
    }
  }, [resolvedTenantId, queryClient]);

  const patchQueryFromStore = useCallback(
    <T,>(
      queryKey: readonly string[],
      resource: string,
      transform: (items: T[]) => T[]
    ) => {
      const existing = queryClient.getQueryData<T[]>(queryKey);
      if (!existing || existing.length === 0) {
        void queryClient.invalidateQueries({ queryKey });
        return;
      }
      const tenantId = getActiveTenantId();
      const raw = reactiveStore.getCollection<T>(resource, tenantId);
      const scoped = raw.filter((item) =>
        assertTenantIsolation((item as { tenantId?: string })?.tenantId, tenantId)
      );
      queryClient.setQueryData<T[]>(queryKey, transform(scoped));
    },
    [queryClient]
  );

  useEventListener(EVENTS.USER_CHANGE, () => {
    patchQueryFromStore<User>(['users'], 'users', (items) => items.map(sanitizeUser));
    patchQueryFromStore<TeacherClass>(['teacherClasses'], 'teacherClasses', (items) => [...items]);
  });
  useEventListener(EVENTS.CLASS_CHANGE, () => {
    patchQueryFromStore<Class>(['classes'], 'classes', (items) => [...items]);
    patchQueryFromStore<TeacherClass>(['teacherClasses'], 'teacherClasses', (items) => [...items]);
  });
  useEventListener(EVENTS.FEE_CHANGE, () => {
    patchQueryFromStore<FeeRecord>(['feeRecords'], 'feeRecords', (items) =>
      items.filter((f) => !f.isDeleted)
    );
  });

  const activeUsers = useMemo(() => users.filter((u) => !u.isArchived), [users]);
  const students = useMemo(() => activeUsers.filter((u) => u.role === 'student'), [activeUsers]);
  const teachers = useMemo(() => activeUsers.filter((u) => u.role === 'teacher'), [activeUsers]);
  const parents = useMemo(() => activeUsers.filter((u) => u.role === 'parent'), [activeUsers]);
  const staff = useMemo(
    () =>
      activeUsers.filter((u) =>
        ['admin', 'principal', 'vice_principal', 'accountant'].includes(u.role)
      ),
    [activeUsers]
  );

  const launchConfig = useMemo(() => getFinanceLaunchConfig(activeTenant), [activeTenant]);
  const launchBadgeLabel = useMemo(() => {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `From ${months[launchConfig.startMonth - 1] || 'Jan'} ${launchConfig.startYear}`;
  }, [launchConfig.startMonth, launchConfig.startYear]);

  const activeFees = useMemo(
    () => fees.filter((f) => !f.isDeleted && isFeeRecordOnOrAfterLaunch(f, launchConfig)),
    [fees, launchConfig]
  );
  const reconciledFees = useMemo(() => reconcileFeeTotals(activeFees), [activeFees]);
  const pendingFeesCount = useMemo(
    () =>
      activeFees.filter((f) => {
        if (isAdvanceFeeRecord(f)) return false;
        return sanitizeMoney(f.totalFee) - resolveReceivedAmount(f) > 0.005;
      }).length,
    [activeFees]
  );

  const missingWhatsappStudentsCount = useMemo(
    () => students.filter((s) => !s.whatsappPhone || !s.whatsappPhone.trim()).length,
    [students]
  );

  const unassignedClassesCount = useMemo(() => {
    const assignedIds = new Set(
      teacherClasses
        .map((tc) => {
          const raw = tc.classId as unknown;
          if (typeof raw === 'string') return raw;
          if (raw && typeof raw === 'object') {
            return String((raw as Record<string, unknown>).classId || '');
          }
          return '';
        })
        .filter(Boolean)
    );
    return classes.filter((c) => !assignedIds.has(c.id)).length;
  }, [teacherClasses, classes]);

  const pendingApprovalsCount = useMemo(
    () => listApprovalRequests(resolvedTenantId).filter((req) => req.status === 'pending').length,
    [resolvedTenantId]
  );

  const studentCountByClass = useMemo(() => {
    const map = new Map<string, number>();
    for (const stu of students) {
      if (stu.classId) {
        map.set(stu.classId, (map.get(stu.classId) || 0) + 1);
      }
    }
    return map;
  }, [students]);

  const roleData = useMemo(
    () => [
      { name: 'Students', value: students.length },
      { name: 'Teachers', value: teachers.length },
      { name: 'Parents', value: parents.length },
      { name: 'Staff', value: staff.length },
    ],
    [students.length, teachers.length, parents.length, staff.length]
  );
  const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'];

  const classData = useMemo(
    () =>
      classes.map((c) => ({
        name: c.section?.trim() ? `${c.name} (${c.section.trim()})` : c.name,
        students: studentCountByClass.get(c.id) || 0,
      })),
    [classes, studentCountByClass]
  );
  const hasManyClasses = classData.length > 8;

  const recentUsers = useMemo(
    () =>
      [...activeUsers]
        .sort(
          (a, b) =>
            (new Date(b.createdAt || 0).getTime() || 0) -
            (new Date(a.createdAt || 0).getTime() || 0)
        )
        .slice(0, 5),
    [activeUsers]
  );

  const usageMetrics = getTenantUsageMetrics();

  const tooltipContentStyle = {
    backgroundColor: isDark ? '#0f172a' : '#ffffff',
    borderColor: isDark ? '#1e293b' : '#e2e8f0',
    borderRadius: '0.75rem',
    color: isDark ? '#f8fafc' : '#0f172a',
    fontSize: '12px',
    boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.15)',
  };

  return (
    <div className="space-y-4 sm:space-y-5 pb-12 min-w-0">
      {/* Compact Executive Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Admin Dashboard
            </h1>
            <span className="px-2.5 py-0.5 bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300 text-[11px] font-bold rounded-full border border-violet-200 dark:border-violet-800 tabular-nums shrink-0">
              {usageMetrics.tier.name} &middot; {usageMetrics.activeStudents}/{usageMetrics.tier.maxStudents} ({usageMetrics.studentUtilizationPct}%)
            </span>
            <span className="px-2 py-0.5 bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 text-[10px] font-semibold rounded-full border border-slate-200 dark:border-slate-700 whitespace-nowrap shrink-0">
              {launchBadgeLabel}
            </span>
          </div>
          {user?.name && (
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">
              {user.name}
            </span>
          )}
        </div>

        {/* Action Toolbar */}
        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
          <Button
            asChild
            className="min-h-[42px] sm:min-h-[38px] px-3.5 gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm justify-center whitespace-nowrap"
          >
            <Link to="/admin/users">
              <Plus className="h-4 w-4 shrink-0" />
              <span>Add User</span>
            </Link>
          </Button>
          <Button
            asChild
            variant="outline"
            className="min-h-[42px] sm:min-h-[38px] px-3.5 gap-1.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center whitespace-nowrap"
          >
            <Link to="/admin/teacher-assignment">
              <Users className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
              <span>Assignments</span>
            </Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => handleExportCSV(activeUsers as unknown as Record<string, unknown>[], 'school_active_users')}
            className="min-h-[42px] sm:min-h-[38px] px-3.5 gap-1.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center whitespace-nowrap"
          >
            <Download className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
            <span>Export CSV</span>
          </Button>
          <Button
            asChild
            variant="outline"
            className="min-h-[42px] sm:min-h-[38px] px-3.5 gap-1.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center whitespace-nowrap"
          >
            <Link to="/admin/settings">
              <Settings className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
              <span>Settings</span>
            </Link>
          </Button>
        </div>
      </div>

      {isLoading ? (
        <>
          <Skeleton className="h-24 w-full rounded-2xl" />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-24 rounded-2xl" />
            ))}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
            <Skeleton className="lg:col-span-2 h-72 rounded-2xl" />
            <Skeleton className="h-72 rounded-2xl" />
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
            <Skeleton className="h-64 rounded-2xl" />
            <Skeleton className="h-64 rounded-2xl" />
          </div>
        </>
      ) : (
        <>
          {/* Pending Approvals Strip */}
          {pendingApprovalsCount > 0 && (
            <div className="rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="text-xs sm:text-sm font-bold text-amber-950 dark:text-amber-100 tabular-nums truncate">
                  {pendingApprovalsCount} Pending Approval{pendingApprovalsCount === 1 ? '' : 's'}
                </span>
              </div>
              <Button
                asChild
                size="sm"
                className="min-h-[40px] sm:min-h-[34px] px-4 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shrink-0 w-fit"
              >
                <Link to="/admin/users?tab=approvals" className="inline-flex items-center gap-1.5">
                  <span>Review</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                </Link>
              </Button>
            </div>
          )}

          {/* Live Financial Pulse */}
          <FinancialPulse />

          {/* 4 Clickable Executive KPIs (2x2 mobile, 4-col desktop) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5 tabular-nums">
            <Link
              to="/admin/users"
              className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2.5 hover:border-blue-400 dark:hover:border-blue-700 transition-colors min-w-0"
            >
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                  Students
                </p>
                <p className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white mt-1">
                  {students.length}
                </p>
              </div>
              <div className="h-10 w-10 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                <GraduationCap className="h-5 w-5" />
              </div>
            </Link>

            <Link
              to="/admin/users?tab=teachers"
              className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2.5 hover:border-emerald-400 dark:hover:border-emerald-700 transition-colors min-w-0"
            >
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                  Teachers
                </p>
                <p className="text-xl sm:text-2xl font-extrabold text-emerald-600 dark:text-emerald-400 mt-1">
                  {teachers.length}
                </p>
              </div>
              <div className="h-10 w-10 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Users className="h-5 w-5" />
              </div>
            </Link>

            <Link
              to="/admin/classes"
              className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2.5 hover:border-amber-400 dark:hover:border-amber-700 transition-colors min-w-0"
            >
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                  Classes
                </p>
                <p className="text-xl sm:text-2xl font-extrabold text-amber-600 dark:text-amber-400 mt-1">
                  {classes.length}
                </p>
              </div>
              <div className="h-10 w-10 rounded-xl bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <BookOpen className="h-5 w-5" />
              </div>
            </Link>

            <Link
              to="/admin/accounting-erp?tab=student_fees"
              className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm flex items-center justify-between gap-2.5 hover:border-rose-400 dark:hover:border-rose-700 transition-colors min-w-0"
            >
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider truncate">
                  Unpaid Fees
                </p>
                <p className="text-lg sm:text-xl font-extrabold text-rose-600 dark:text-rose-400 mt-1 truncate">
                  {formatRs(reconciledFees.totalPending)}
                </p>
              </div>
              <div className="h-10 w-10 rounded-xl bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <ReceiptText className="h-5 w-5" />
              </div>
            </Link>
          </div>

          {/* Analytics Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
            <div className="lg:col-span-2 bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm min-w-0">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Class Enrollment
                </h2>
                <Link
                  to="/admin/classes"
                  className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
                >
                  Manage
                </Link>
              </div>

              {classData.length === 0 ? (
                <div className="h-52 flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <span>No classes yet</span>
                  <Button asChild size="sm" className="min-h-[38px] rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold">
                    <Link to="/admin/classes">Add Class</Link>
                  </Button>
                </div>
              ) : (
                <div className={cn(hasManyClasses && 'w-full overflow-x-auto overscroll-x-contain pb-1')}>
                  <div
                    className="h-60 sm:h-72 w-full"
                    style={hasManyClasses ? { minWidth: `${Math.max(460, classData.length * 52)}px` } : undefined}
                  >
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={classData} margin={{ top: 6, right: 8, left: 0, bottom: 10 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDark ? '#1e293b' : '#f1f5f9'} />
                        <XAxis
                          dataKey="name"
                          axisLine={false}
                          tickLine={false}
                          angle={-35}
                          textAnchor="end"
                          height={50}
                          minTickGap={10}
                          interval={hasManyClasses ? 0 : isMobile ? 'preserveStartEnd' : 0}
                          tick={{ fill: isDark ? '#94a3b8' : '#64748b', fontSize: 10 }}
                        />
                        <YAxis
                          width={30}
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: isDark ? '#94a3b8' : '#64748b', fontSize: 11 }}
                          allowDecimals={false}
                        />
                        <Tooltip
                          cursor={{ fill: isDark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.04)' }}
                          contentStyle={tooltipContentStyle}
                          itemStyle={{ color: isDark ? '#e2e8f0' : '#1e293b', fontWeight: 600 }}
                          labelStyle={{ color: isDark ? '#94a3b8' : '#64748b', fontWeight: 700, marginBottom: '2px' }}
                        />
                        <Bar dataKey="students" fill="#4f46e5" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}
            </div>

            <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm flex flex-col justify-between min-w-0">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Users by Role
              </h2>

              {activeUsers.length === 0 ? (
                <div className="h-52 flex items-center justify-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  No users yet
                </div>
              ) : (
                <>
                  <div className="h-44 relative my-2">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={roleData}
                          cx="50%"
                          cy="50%"
                          innerRadius={50}
                          outerRadius={70}
                          paddingAngle={5}
                          dataKey="value"
                        >
                          {roleData.map((_, index) => (
                            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip
                          contentStyle={tooltipContentStyle}
                          itemStyle={{ color: isDark ? '#e2e8f0' : '#1e293b', fontWeight: 600 }}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <div className="text-center tabular-nums">
                        <p className="text-xl font-extrabold text-slate-900 dark:text-white">
                          {activeUsers.length}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-bold">
                          Total
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800 tabular-nums">
                    {roleData.map((role, i) => (
                      <div
                        key={role.name}
                        className="flex items-center justify-between gap-2 text-xs px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 min-w-0"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: COLORS[i] }}
                          />
                          <span className="text-slate-600 dark:text-slate-300 font-medium truncate">
                            {role.name}
                          </span>
                        </div>
                        <span className="font-bold text-slate-900 dark:text-white shrink-0">
                          {role.value}
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Action Queues & Recent Members */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
            <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm space-y-3 min-w-0">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Action Queues</h2>

              <div className="space-y-2 tabular-nums">
                <Link
                  to="/admin/users?quickFlag=missing_whatsapp"
                  className="flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:border-amber-400 dark:hover:border-amber-700 transition-colors min-h-[50px]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <MessageSquareOff className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      Missing WhatsApp
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={cn(
                        'px-2 py-0.5 rounded-md text-xs font-extrabold',
                        missingWhatsappStudentsCount > 0
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                      )}
                    >
                      {missingWhatsappStudentsCount}
                    </span>
                    <ArrowRight className="h-4 w-4 text-slate-400" />
                  </div>
                </Link>

                <Link
                  to="/admin/teacher-assignment"
                  className="flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:border-indigo-400 dark:hover:border-indigo-700 transition-colors min-h-[50px]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <UserX className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      Unassigned Classes
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={cn(
                        'px-2 py-0.5 rounded-md text-xs font-extrabold',
                        unassignedClassesCount > 0
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                      )}
                    >
                      {unassignedClassesCount}
                    </span>
                    <ArrowRight className="h-4 w-4 text-slate-400" />
                  </div>
                </Link>

                <Link
                  to="/admin/accounting-erp?tab=student_fees"
                  className="flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:border-rose-400 dark:hover:border-rose-700 transition-colors min-h-[50px]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <ReceiptText className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
                    <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      Unpaid Invoices
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={cn(
                        'px-2 py-0.5 rounded-md text-xs font-extrabold',
                        pendingFeesCount > 0
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                      )}
                    >
                      {pendingFeesCount}
                    </span>
                    <ArrowRight className="h-4 w-4 text-slate-400" />
                  </div>
                </Link>
              </div>

              <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-2">
                {hasModuleEnabled('attendance', activeTenant) && (
                  <Button
                    asChild
                    variant="outline"
                    className="min-h-[40px] rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
                  >
                    <Link to="/admin/qr-attendance" className="inline-flex items-center justify-center gap-1.5">
                      <QrCode className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>QR Attend.</span>
                    </Link>
                  </Button>
                )}
                {hasModuleEnabled('pro_print', activeTenant) && (
                  <Button
                    asChild
                    variant="outline"
                    className="min-h-[40px] rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
                  >
                    <Link to="/admin/student-cards" className="inline-flex items-center justify-center gap-1.5">
                      <IdCard className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                      <span>ID Cards</span>
                    </Link>
                  </Button>
                )}
                <Button
                  asChild
                  variant="outline"
                  className="min-h-[40px] rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
                >
                  <Link to="/admin/bulk" className="inline-flex items-center justify-center gap-1.5">
                    <Printer className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
                    <span>Bulk Ops</span>
                  </Link>
                </Button>
                {hasModuleEnabled('inventory', activeTenant) && (
                  <Button
                    asChild
                    variant="outline"
                    className="min-h-[40px] rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
                  >
                    <Link to="/admin/accounting-erp?tab=inventory" className="inline-flex items-center justify-center gap-1.5">
                      <Package className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                      <span>Inventory</span>
                    </Link>
                  </Button>
                )}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Recent Members</h2>
                <Link
                  to="/admin/users"
                  className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
                >
                  View All
                </Link>
              </div>

              {recentUsers.length === 0 ? (
                <div className="h-44 flex items-center justify-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  No members yet
                </div>
              ) : (
                <div className="space-y-2">
                  {recentUsers.map((u) => (
                    <Link
                      key={u.id}
                      to={`/admin/dashboard?profile=${encodeURIComponent(u.id)}`}
                      className="flex items-center justify-between gap-2.5 p-2.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors min-h-[48px]"
                    >
                      <div className="flex items-center gap-3 flex-1 min-w-0">
                        <div className="h-8 w-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-bold text-[11px] shrink-0">
                          {getInitials(u.name)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                            {u.name}
                          </p>
                          <p className="text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate">
                            {u.schoolId || u.regNo || '—'}
                          </p>
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-200/70 dark:bg-slate-700 text-slate-700 dark:text-slate-200 shrink-0">
                        {formatRoleLabel(u.role)}
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
