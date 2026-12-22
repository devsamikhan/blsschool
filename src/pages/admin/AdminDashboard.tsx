import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from 'next-themes';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { getAllUsers, getAllClasses, getAllFeeRecords, getAllTeacherClasses, sanitizeUser } from '../../lib/api';
import { reactiveStore } from '../../lib/reactiveStore';
import { assertTenantIsolation, getActiveTenantId } from '../../lib/saas/tenantManager';
import type { User, Class, FeeRecord, TeacherClass } from '../../types';
import {
  Users, BookOpen, Plus, TrendingUp, Settings,
  GraduationCap, Download, Package, ReceiptText,
  Printer, ArrowRight, AlertTriangle, MessageSquareOff, UserX
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { EVENTS, useEventListener } from '../../lib/events';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
import { FinancialPulse } from '../../components/dashboard/FinancialPulse';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { EmptyState } from '../../components/ui/EmptyState';
import { toast } from 'sonner';
import { getTenantUsageMetrics, hasModuleEnabled } from '../../lib/saas/tenantManager';
import { listApprovalRequests } from '../../lib/security/rbacEngine';

const SENSITIVE_EXPORT_FIELDS = new Set([
  'password',
  'pin',
  'pinHash',
  'parentAccessPassword',
  'passwordHash',
  'token',
  'sessionRevokedBefore',
]);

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

  const handleExportCSV = (data: Record<string, any>[], filename: string) => {
    if (!data || data.length === 0) {
      toast.error('No data available to export');
      return;
    }
    const keys = Object.keys(data[0]).filter((k) => !SENSITIVE_EXPORT_FIELDS.has(k));
    const headers = keys.join(',');
    const rows = data
      .map((row) =>
        keys
          .map((key) => {
            const v = row[key];
            if (v === null || v === undefined) return '""';
            const raw = typeof v === 'object' ? JSON.stringify(v) : String(v);
            return `"${raw.replace(/"/g, '""')}"`;
          })
          .join(',')
      )
      .join('\n');

    const csvContent = 'data:text/csv;charset=utf-8,' + encodeURIComponent(headers + '\n' + rows);
    const link = document.createElement('a');
    link.setAttribute('href', csvContent);
    link.setAttribute('download', `${filename}_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success(`${filename}.csv exported successfully!`);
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

  // Real-time in-place React Query cache patching (zero full-cache refetch flicker)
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
      const scoped = raw.filter((item: any) =>
        assertTenantIsolation(item?.tenantId, tenantId)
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

  const activeUsers = users.filter((u) => !u.isArchived);
  const students = activeUsers.filter((u) => u.role === 'student');
  const teachers = activeUsers.filter((u) => u.role === 'teacher');
  const parents = activeUsers.filter((u) => u.role === 'parent');
  const staff = activeUsers.filter((u) => ['admin', 'principal', 'accountant'].includes(u.role));

  const activeFees = fees.filter((f) => !f.isDeleted);
  const pendingFeesCount = activeFees.filter((f) => f.status !== 'paid').length;
  const pendingFeesAmount = activeFees
    .filter((f) => f.status !== 'paid')
    .reduce((sum, f) => sum + Math.max(0, Number(f.balance ?? (Number(f.totalFee) || 0) - (Number(f.paid) || 0))), 0);

  const missingWhatsappStudentsCount = students.filter(
    (s) => !s.whatsappPhone || !s.whatsappPhone.trim()
  ).length;

  const assignedClassIds = new Set(
    teacherClasses.map((tc: any) =>
      typeof tc.classId === 'object' ? tc.classId?.classId : tc.classId
    ).filter(Boolean)
  );
  const unassignedClassesCount = classes.filter((c) => !assignedClassIds.has(c.id)).length;

  const pendingApprovalsCount = listApprovalRequests(user?.tenantId).filter(
    (req) => req.status === 'pending'
  ).length;

  const roleData = [
    { name: 'Students', value: students.length },
    { name: 'Teachers', value: teachers.length },
    { name: 'Parents', value: parents.length },
    { name: 'Staff', value: staff.length },
  ];
  const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'];

  const classData = classes.map((c) => ({
    name: `${c.name} (${c.section})`,
    students: activeUsers.filter((u) => u.role === 'student' && u.classId === c.id).length,
  }));
  const hasManyClasses = classData.length > 8;

  const recentUsers = [...activeUsers]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 5);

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
    <div className="space-y-6 pb-16">
      {/* Clean Page Header Card (always visible during load) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col gap-4">
          <div className="space-y-1.5 min-w-0 w-full">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-400 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800">
                System Administration
              </span>
              <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
                Device Storage Active
              </span>
              <span className="px-2.5 py-0.5 bg-violet-50 text-violet-700 dark:bg-violet-500/10 dark:text-violet-300 text-xs font-semibold rounded-md border border-violet-200 dark:border-violet-800 tabular-nums">
                {usageMetrics.tier.name} &bull; {usageMetrics.activeStudents}/{usageMetrics.tier.maxStudents} Students ({usageMetrics.studentUtilizationPct}%)
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Administrative Executive Center
            </h1>
            <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm">
              Welcome back, <span className="font-semibold text-slate-700 dark:text-slate-200">{user?.name}</span>. Real-time school overview, academic enrollment, and operations.
            </p>
          </div>

          {/* Action Toolbar */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 min-[360px]:grid-cols-2 sm:flex sm:flex-wrap gap-2 w-full">
            <Button
              asChild
              className="min-h-[44px] h-auto py-2 px-2.5 sm:px-3.5 gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm justify-center whitespace-normal text-center leading-tight"
            >
              <Link to="/admin/users">
                <Plus className="h-4 w-4 shrink-0" /> Add User
              </Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] h-auto py-2 px-2.5 sm:px-3.5 gap-1.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center whitespace-normal text-center leading-tight"
            >
              <Link to="/admin/teacher-assignment">
                <Users className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" /> Assign Teacher
              </Link>
            </Button>
            <Button
              variant="outline"
              onClick={() => handleExportCSV(users, 'school_all_users')}
              className="min-h-[44px] h-auto py-2 px-2.5 sm:px-3.5 gap-1.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center whitespace-normal text-center leading-tight"
            >
              <Download className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" /> Export CSV
            </Button>
            <Button
              asChild
              variant="outline"
              className="min-h-[44px] h-auto py-2 px-2.5 sm:px-3.5 gap-1.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center whitespace-normal text-center leading-tight"
            >
              <Link to="/admin/settings">
                <Settings className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" /> Settings
              </Link>
            </Button>
          </div>
        </div>
      </div>

      {isLoading ? (
        <>
          <Skeleton className="h-28 w-full rounded-2xl" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-28 rounded-2xl" />
            ))}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Skeleton className="lg:col-span-2 h-80 rounded-2xl" />
            <Skeleton className="h-80 rounded-2xl" />
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Skeleton className="h-72 rounded-2xl" />
            <Skeleton className="h-72 rounded-2xl" />
          </div>
        </>
      ) : (
        <>

      {/* Bottleneck Alert Banner for Pending Maker-Checker Approvals */}
      {pendingApprovalsCount > 0 && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <AlertTriangle className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xs sm:text-sm font-extrabold text-amber-950 dark:text-amber-100">
                Pending Maker-Checker Approvals ({pendingApprovalsCount})
              </h2>
              <p className="text-xs text-amber-800 dark:text-amber-300 mt-0.5">
                Staff-submitted credential or financial actions are waiting for administrative sign-off.
              </p>
            </div>
          </div>
          <Button
            asChild
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shrink-0"
          >
            <Link to="/admin/users?tab=approvals" className="inline-flex items-center gap-1.5">
              <span>Review Approvals Queue</span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0" />
            </Link>
          </Button>
        </div>
      )}

      {/* Live Financial Pulse Overview */}
      <FinancialPulse />

      {/* 4 Key Statistics Cards (Clickable CEO KPIs) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
        <Link
          to="/admin/users"
          className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-3 hover:border-blue-300 dark:hover:border-blue-700 hover:shadow-md transition-all min-h-[44px] group"
        >
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Enrolled Students</p>
            <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">{students.length}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Active pupils</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold shrink-0">
            <GraduationCap className="h-5 w-5" />
          </div>
        </Link>

        <Link
          to="/admin/users?tab=teachers"
          className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-3 hover:border-emerald-300 dark:hover:border-emerald-700 hover:shadow-md transition-all min-h-[44px] group"
        >
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Teaching Faculty</p>
            <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{teachers.length}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Subject teachers</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold shrink-0">
            <Users className="h-5 w-5" />
          </div>
        </Link>

        <Link
          to="/admin/classes"
          className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-3 hover:border-amber-300 dark:hover:border-amber-700 hover:shadow-md transition-all min-h-[44px] group"
        >
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Active Classrooms</p>
            <h3 className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">{classes.length}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Class sections</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center font-bold shrink-0">
            <BookOpen className="h-5 w-5" />
          </div>
        </Link>

        <Link
          to="/admin/accounting-erp?tab=fees"
          className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between gap-3 hover:border-indigo-300 dark:hover:border-indigo-700 hover:shadow-md transition-all min-h-[44px] group"
        >
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Pending Fee Challans</p>
            <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{pendingFeesCount}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              Rs. {pendingFeesAmount.toLocaleString()} due &bull; {activeFees.length} invoices
            </p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold shrink-0">
            <ReceiptText className="h-5 w-5" />
          </div>
        </Link>
      </div>

      {/* Analytics Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Class Enrollment Bar Chart */}
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 mb-4 sm:mb-6">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Class Enrollment Distribution</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Number of enrolled students per classroom</p>
            </div>
            <div className="p-2 bg-slate-50 dark:bg-slate-800 text-slate-400 rounded-xl shrink-0">
              <TrendingUp className="h-4 w-4" />
            </div>
          </div>

          {classData.length === 0 ? (
            <EmptyState
              icon={BookOpen}
              topic="classes"
              title="No Classrooms Configured"
              description="Create classrooms to visualize student enrollment distribution across sections."
              className="py-8"
              action={
                <Button asChild size="sm" className="min-h-[44px] h-11 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold">
                  <Link to="/admin/classes">Configure Classes</Link>
                </Button>
              }
            />
          ) : (
            <div className={cn(hasManyClasses && 'w-full overflow-x-auto scroll-touch pb-1')}>
              <div
                className="h-72 w-full"
                style={hasManyClasses ? { minWidth: `${Math.max(480, classData.length * 52)}px` } : undefined}
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={classData} margin={{ top: 8, right: 8, left: 0, bottom: 12 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={isDark ? '#1e293b' : '#f1f5f9'} />
                    <XAxis
                      dataKey="name"
                      axisLine={false}
                      tickLine={false}
                      angle={-35}
                      textAnchor="end"
                      height={54}
                      minTickGap={12}
                      interval={hasManyClasses ? 0 : isMobile ? 'preserveStartEnd' : 0}
                      tick={{ fill: isDark ? '#94a3b8' : '#64748b', fontSize: 10 }}
                    />
                    <YAxis
                      width={32}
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

        {/* User Roles Donut Chart */}
        <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between min-w-0">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">User Directory Composition</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Breakdown by account roles</p>
          </div>

          {activeUsers.length === 0 ? (
            <EmptyState
              icon={Users}
              topic="users"
              title="No Accounts Found"
              description="Register students, faculty, and staff accounts to populate directory insights."
              className="py-8"
            />
          ) : (
            <>
              <div className="h-48 relative my-2">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={roleData} cx="50%" cy="50%" innerRadius={55} outerRadius={75} paddingAngle={6} dataKey="value">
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
                  <div className="text-center">
                    <p className="text-2xl font-bold text-slate-900 dark:text-white">{activeUsers.length}</p>
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 uppercase font-semibold">Total Users</p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                {roleData.map((role, i) => (
                  <div key={i} className="flex items-center justify-between gap-2 text-xs p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: COLORS[i] }} />
                      <span className="text-slate-600 dark:text-slate-300 font-medium truncate">{role.name}</span>
                    </div>
                    <span className="font-bold text-slate-900 dark:text-white shrink-0">{role.value}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Actionable Operational Queues & Recent Users */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Actionable Operational Queues + Clean Shortcuts */}
        <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Actionable Operational Queues</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Live campus hygiene checks and rapid dispatch shortcuts</p>
            </div>
          </div>

          <div className="space-y-2.5 tabular-nums">
            <Link
              to="/admin/users?quickFlag=missing_whatsapp"
              className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors min-h-[56px]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-9 w-9 rounded-lg bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <MessageSquareOff className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white truncate">Missing Guardian / WhatsApp</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">Students without a parent WhatsApp number</p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={cn(
                    'px-2.5 py-0.5 rounded-md text-xs font-extrabold',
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
              className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors min-h-[56px]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-9 w-9 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                  <UserX className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white truncate">Classes Without Assigned Teachers</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">Sections awaiting subject faculty allocation</p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={cn(
                    'px-2.5 py-0.5 rounded-md text-xs font-extrabold',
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
              to="/admin/accounting-erp?tab=fees"
              className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors min-h-[56px]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-9 w-9 rounded-lg bg-rose-50 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <ReceiptText className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white truncate">Unpaid / Overdue Fee Accounts</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    Rs. {pendingFeesAmount.toLocaleString()} total receivable balance
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span
                  className={cn(
                    'px-2.5 py-0.5 rounded-md text-xs font-extrabold',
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

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-2">
            <Button
              asChild
              variant="outline"
              className="flex-1 min-w-[130px] min-h-[44px] rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              <Link to="/admin/bulk" className="inline-flex items-center justify-center gap-1.5">
                <Printer className="h-4 w-4 text-violet-600 dark:text-violet-400 shrink-0" />
                <span>Bulk Ops</span>
              </Link>
            </Button>
            {hasModuleEnabled('fees', activeTenant) && (
              <Button
                asChild
                variant="outline"
                className="flex-1 min-w-[130px] min-h-[44px] rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
              >
                <Link to="/admin/accounting-erp?tab=fees" className="inline-flex items-center justify-center gap-1.5">
                  <ReceiptText className="h-4 w-4 text-cyan-600 dark:text-cyan-400 shrink-0" />
                  <span>ERP Hub</span>
                </Link>
              </Button>
            )}
            {hasModuleEnabled('inventory', activeTenant) && (
              <Button
                asChild
                variant="outline"
                className="flex-1 min-w-[130px] min-h-[44px] rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
              >
                <Link to="/admin/inventory" className="inline-flex items-center justify-center gap-1.5">
                  <Package className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span>Inventory</span>
                </Link>
              </Button>
            )}
          </div>
        </div>

        {/* Recently Registered Users */}
        <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Recently Registered Members</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Latest additions to the school directory</p>
            </div>
            <Button asChild variant="ghost" size="sm" className="text-xs text-indigo-600 dark:text-indigo-400 min-h-[44px] shrink-0">
              <Link to="/admin/users">View All</Link>
            </Button>
          </div>

          {recentUsers.length === 0 ? (
            <EmptyState
              icon={Users}
              topic="users"
              title="No Registered Members"
              description="Newly created student, teacher, and staff accounts will appear here."
              className="py-6"
            />
          ) : (
            <div className="space-y-2">
              {recentUsers.map((u) => (
                <div
                  key={u.id}
                  className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800"
                >
                  <div className="flex items-center gap-3 flex-1 min-w-0">
                    <div className="h-8 w-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-bold text-xs shrink-0">
                      {u.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">{u.name}</p>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 font-mono truncate">{u.schoolId || 'ID'}</p>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase bg-slate-200/70 dark:bg-slate-700 text-slate-700 dark:text-slate-300 shrink-0">
                    {u.role}
                  </span>
                </div>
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
