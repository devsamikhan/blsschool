import React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { getAllUsers, getAllClasses, getAllFeeRecords, getAllHomework } from '../../lib/api';
import { User, Class } from '../../types';
import { 
  Users, BookOpen, Plus, TrendingUp, Sparkles, 
  GraduationCap, Download, Package, Activity, ArrowRight, ShieldCheck 
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { EVENTS, useEventListener } from '../../lib/events';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts';
import { FinancialPulse } from '../../components/dashboard/FinancialPulse';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { toast } from 'sonner';

export function AdminDashboard() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const handleExportCSV = (data: any[], filename: string) => {
    if (!data || data.length === 0) {
      toast.error('No data available to export');
      return;
    }
    const headers = Object.keys(data[0]).join(',');
    const rows = data.map((row) =>
      Object.values(row)
        .map((v) => (typeof v === 'object' ? `"${JSON.stringify(v).replace(/"/g, '""')}"` : `"${v}"`))
        .join(',')
    ).join('\n');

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

  const { data: homeworks = [], isLoading: homeworksLoading } = useQuery({
    queryKey: ['homework'],
    queryFn: getAllHomework,
  });

  const isLoading = usersLoading || classesLoading || feesLoading || homeworksLoading;

  // Real-time Event Listeners
  useEventListener(EVENTS.USER_CHANGE, () => queryClient.invalidateQueries({ queryKey: ['users'] }));
  useEventListener(EVENTS.CLASS_CHANGE, () => queryClient.invalidateQueries({ queryKey: ['classes'] }));
  useEventListener(EVENTS.FEE_CHANGE, () => queryClient.invalidateQueries({ queryKey: ['feeRecords'] }));
  useEventListener(EVENTS.HOMEWORK_CHANGE, () => queryClient.invalidateQueries({ queryKey: ['homework'] }));

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  const students = users.filter((u) => u.role === 'student');
  const teachers = users.filter((u) => u.role === 'teacher');
  const parents = users.filter((u) => u.role === 'parent');
  const staff = users.filter((u) => ['admin', 'principal', 'accountant'].includes(u.role));

  const roleData = [
    { name: 'Students', value: students.length },
    { name: 'Teachers', value: teachers.length },
    { name: 'Parents', value: parents.length },
    { name: 'Staff', value: staff.length },
  ];
  const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6'];

  const classData = classes.map((c) => ({
    name: `${c.name} (${c.section})`,
    students: users.filter((u) => u.role === 'student' && u.classId === c.id).length,
  }));

  const recentUsers = [...users]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 5);

  return (
    <div className="space-y-6 pb-16">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-400 text-xs font-semibold rounded-md border border-indigo-200 dark:border-indigo-800">
                System Administration
              </span>
              <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
                Device Storage Active
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Administrative Executive Center
            </h1>
            <p className="text-slate-500 font-medium text-xs sm:text-sm">
              Welcome back, <span className="font-semibold text-slate-700 dark:text-slate-200">{user?.name}</span>. Real-time school overview, academic enrollment, and operations.
            </p>
          </div>

          {/* Action Toolbar */}
          <div className="flex flex-wrap gap-2 w-full md:w-auto">
            <Button
              asChild
              className="h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm"
            >
              <Link to="/admin/users">
                <Plus className="h-4 w-4 mr-1.5" /> Add User
              </Link>
            </Button>
            <Button
              asChild
              variant="outline"
              className="h-10 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              <Link to="/admin/teacher-assignment">
                <Users className="h-4 w-4 mr-1.5 text-slate-500" /> Assign Teacher
              </Link>
            </Button>
            <Button
              variant="outline"
              onClick={() => handleExportCSV(users, 'school_all_users')}
              className="h-10 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              <Download className="h-4 w-4 mr-1.5 text-slate-500" /> Export CSV
            </Button>
            <Button
              onClick={async () => {
                if (
                  !window.confirm(
                    'Run Clean Slate Reset? This will purge all test/mock records and retain only the Root Admin (ADM001).'
                  )
                ) {
                  return;
                }
                try {
                  const { purgeAndBootstrapRootAdminOnly } = await import('../../lib/dummyDataSeeder');
                  const resetPromise = purgeAndBootstrapRootAdminOnly();
                  toast.promise(resetPromise, {
                    loading: 'Running Clean Slate Reset...',
                    success: 'Clean Slate Reset complete! Root Admin (ADM001) ready.',
                    error: 'Failed to run Clean Slate Reset.',
                  });
                  await resetPromise;
                  await queryClient.invalidateQueries();
                } catch (e) {
                  console.error(e);
                }
              }}
              variant="outline"
              className="h-10 px-3.5 rounded-xl text-xs font-semibold border-rose-200 text-rose-700 dark:border-rose-800 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
            >
              <Sparkles className="h-4 w-4 mr-1.5 text-rose-600" /> Clean Slate Reset
            </Button>
          </div>
        </div>
      </div>

      {/* Live Financial Pulse Overview */}
      <FinancialPulse />

      {/* 4 Key Statistics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Enrolled Students</p>
            <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{students.length}</h3>
            <p className="text-[11px] text-slate-400 mt-0.5">Active pupils</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 flex items-center justify-center font-bold">
            <GraduationCap className="h-5 w-5" />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Teaching Faculty</p>
            <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{teachers.length}</h3>
            <p className="text-[11px] text-slate-400 mt-0.5">Subject teachers</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold">
            <Users className="h-5 w-5" />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Active Classrooms</p>
            <h3 className="text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1">{classes.length}</h3>
            <p className="text-[11px] text-slate-400 mt-0.5">Class sections</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-amber-50 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400 flex items-center justify-center font-bold">
            <BookOpen className="h-5 w-5" />
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Accounts</p>
            <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{users.length}</h3>
            <p className="text-[11px] text-slate-400 mt-0.5">System registered</p>
          </div>
          <div className="h-11 w-11 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 flex items-center justify-center font-bold">
            <Activity className="h-5 w-5" />
          </div>
        </div>
      </div>

      {/* Analytics Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Class Enrollment Bar Chart */}
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Class Enrollment Distribution</h2>
              <p className="text-xs text-slate-400 mt-0.5">Number of enrolled students per classroom</p>
            </div>
            <div className="p-2 bg-slate-50 dark:bg-slate-800 text-slate-400 rounded-xl">
              <TrendingUp className="h-4 w-4" />
            </div>
          </div>

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={classData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fill: '#94a3b8', fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="students" fill="#4f46e5" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* User Roles Donut Chart */}
        <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">User Directory Composition</h2>
            <p className="text-xs text-slate-400 mt-0.5">Breakdown by account roles</p>
          </div>

          <div className="h-48 relative my-2">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={roleData} cx="50%" cy="50%" innerRadius={55} outerRadius={75} paddingAngle={6} dataKey="value">
                  {roleData.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="text-center">
                <p className="text-2xl font-bold text-slate-900 dark:text-white">{users.length}</p>
                <p className="text-[10px] text-slate-400 uppercase font-semibold">Total Users</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            {roleData.map((role, i) => (
              <div key={i} className="flex items-center justify-between text-xs p-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/50">
                <div className="flex items-center gap-1.5">
                  <div className="w-2 h-2 rounded-full" style={{ backgroundColor: COLORS[i] }} />
                  <span className="text-slate-600 dark:text-slate-300 font-medium">{role.name}</span>
                </div>
                <span className="font-bold text-slate-900 dark:text-white">{role.value}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Quick Module Shortcuts & Recent Users */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Quick Module Shortcuts */}
        <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">Admin Management Tools</h2>
            <p className="text-xs text-slate-400 mt-0.5">Quick access to school operational modules</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              { title: 'User Management', desc: 'Class-wise student & staff rosters', href: '/admin/users', icon: Users, color: 'text-blue-600 bg-blue-50 dark:bg-blue-900/30' },
              { title: 'Class Management', desc: 'Create and configure classrooms', href: '/admin/classes', icon: BookOpen, color: 'text-amber-600 bg-amber-50 dark:bg-amber-900/30' },
              { title: 'Teacher Assignment', desc: 'Allocate faculty to classes', href: '/admin/teacher-assignment', icon: GraduationCap, color: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-900/30' },
              { title: 'Asset Inventory', desc: 'Track school tools and equipment', href: '/admin/inventory', icon: Package, color: 'text-indigo-600 bg-indigo-50 dark:bg-indigo-900/30' },
            ].map((tool, idx) => (
              <Link
                key={idx}
                to={tool.href}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all flex items-start gap-3 group"
              >
                <div className={cn('p-2 rounded-lg', tool.color)}>
                  <tool.icon className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                    {tool.title}
                  </p>
                  <p className="text-[11px] text-slate-400 truncate mt-0.5">{tool.desc}</p>
                </div>
              </Link>
            ))}
          </div>
        </div>

        {/* Recently Registered Users */}
        <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">Recently Registered Members</h2>
              <p className="text-xs text-slate-400 mt-0.5">Latest additions to the school directory</p>
            </div>
            <Button asChild variant="ghost" size="sm" className="text-xs text-indigo-600 dark:text-indigo-400">
              <Link to="/admin/users">View All</Link>
            </Button>
          </div>

          <div className="space-y-2">
            {recentUsers.map((u, i) => (
              <div
                key={i}
                className="flex items-center justify-between p-2.5 rounded-xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800"
              >
                <div className="flex items-center gap-3">
                  <div className="h-8 w-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-bold text-xs">
                    {u.name.charAt(0).toUpperCase()}
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-slate-900 dark:text-white">{u.name}</p>
                    <p className="text-[10px] text-slate-400 font-mono">{u.schoolId || 'ID'}</p>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase bg-slate-200/70 dark:bg-slate-700 text-slate-700 dark:text-slate-300">
                  {u.role}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
