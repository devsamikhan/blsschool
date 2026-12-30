import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'sonner';
import { ThemeProvider } from 'next-themes';
import { AuthProvider } from './contexts/AuthContext';
import { LanguageProvider } from './contexts/LanguageContext';
import { reactiveStore } from './lib/reactiveStore';
import { ActivationProvider } from './contexts/ActivationContext';
import { RequireAuth } from './components/RequireAuth';
import { DashboardLayout } from './components/layout/DashboardLayout';
import { useEffect } from 'react';
import { toast } from 'sonner';
import { useAuth } from './contexts/AuthContext/AuthContext';
import { InstallPrompt } from './components/ui/InstallPrompt';
import { OfflineStatus } from './components/ui/OfflineStatus';
import { useNavigate, useLocation } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { UpdateManagerModal } from './components/updater/UpdateManagerModal';
import { ForcePasswordChangeModal } from './components/auth/ForcePasswordChangeModal';
import { hasModuleEnabled } from './lib/saas/tenantManager';
import { UNIQUE_ID_CONFLICT_EVENT } from './lib/supabase/supabaseSync';
import { SaaSModuleKey } from './types';

// Fallback Loader for Suspense
const PageLoader = () => (
  <div className="flex h-screen w-full items-center justify-center bg-background">
    <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
  </div>
);

// Core Auth & System Pages
const NotFound = lazy(() => import('./pages/public/NotFound').then(m => ({ default: m.NotFound })));
const Login = lazy(() => import('./pages/auth/Login').then(m => ({ default: m.Login })));
const ProfileSettings = lazy(() => import('./pages/shared/ProfileSettings').then(m => ({ default: m.ProfileSettings })));

// Admin Modules
const AdminDashboard = lazy(() => import('./pages/admin/AdminDashboard').then(m => ({ default: m.AdminDashboard })));
const UserManagement = lazy(() => import('./pages/admin/UserManagement').then(m => ({ default: m.UserManagement })));
const ClassManagement = lazy(() => import('./pages/admin/ClassManagement').then(m => ({ default: m.ClassManagement })));
const TeacherAssignment = lazy(() => import('./pages/admin/TeacherAssignment').then(m => ({ default: m.TeacherAssignment })));
const AdminSettings = lazy(() => import('./pages/admin/AdminSettings').then(m => ({ default: m.AdminSettings })));
const AdminBulkOps = lazy(() => import('./pages/admin/AdminBulkOps').then(m => ({ default: m.AdminBulkOps })));
const AdminQrAttendance = lazy(() => import('./pages/admin/AdminQrAttendance').then(m => ({ default: m.AdminQrAttendance })));
const StudentCardsPage = lazy(() => import('./pages/shared/StudentCardsPage').then(m => ({ default: m.StudentCardsPage })));
const TeacherCardsPage = lazy(() => import('./pages/shared/TeacherCardsPage').then(m => ({ default: m.TeacherCardsPage })));
const TeacherAttendancePage = lazy(() => import('./pages/shared/TeacherAttendancePage').then(m => ({ default: m.TeacherAttendancePage })));

// Teacher Modules (Streamlined: Attendance & Class Diary)
const TeacherDashboard = lazy(() => import('./pages/teacher/TeacherDashboard').then(m => ({ default: m.TeacherDashboard })));
const TeacherHomeworkCreate = lazy(() => import('./pages/teacher/TeacherHomeworkCreate').then(m => ({ default: m.TeacherHomeworkCreate })));
const TeacherAttendance = lazy(() => import('./pages/teacher/TeacherAttendance').then(m => ({ default: m.TeacherAttendance })));
const ParentDiary = lazy(() => import('./pages/parent/ParentDiary').then(m => ({ default: m.ParentDiary })));

// Principal Modules
const VicePrincipalDashboard = lazy(() => import('./pages/vice_principal/VicePrincipalDashboard').then(m => ({ default: m.VicePrincipalDashboard })));
const PrincipalDashboard = lazy(() => import('./pages/principal/PrincipalDashboard').then(m => ({ default: m.PrincipalDashboard })));
const PrincipalAttendance = lazy(() => import('./pages/principal/PrincipalAttendance').then(m => ({ default: m.PrincipalAttendance })));
const PrincipalClasses = lazy(() => import('./pages/principal/PrincipalClasses').then(m => ({ default: m.PrincipalClasses })));
const PrincipalTeachers = lazy(() => import('./pages/principal/PrincipalTeachers').then(m => ({ default: m.PrincipalTeachers })));
const PrincipalStudents = lazy(() => import('./pages/principal/PrincipalStudents').then(m => ({ default: m.PrincipalStudents })));
const PrincipalReports = lazy(() => import('./pages/principal/PrincipalReports').then(m => ({ default: m.PrincipalReports })));
const PrincipalExamResults = lazy(() => import('./pages/principal/PrincipalExamResults').then(m => ({ default: m.PrincipalExamResults })));
const PrincipalAnnouncements = lazy(() => import('./pages/principal/PrincipalAnnouncements').then(m => ({ default: m.PrincipalAnnouncements })));
const PrincipalNewsManage = lazy(() => import('./pages/principal/PrincipalNewsManage').then(m => ({ default: m.PrincipalNewsManage })));
const PrincipalDiaries = lazy(() => import('./pages/principal/PrincipalDiaries').then(m => ({ default: m.PrincipalDiaries })));
const ApprovalQueuePanel = lazy(() =>
  import('./components/admin/ApprovalQueuePanel').then(m => ({ default: m.ApprovalQueuePanel }))
);

// Accountant Modules
const AccountantDashboard = lazy(() => import('./pages/accountant/AccountantDashboard').then(m => ({ default: m.AccountantDashboard })));
const AccountantFees = lazy(() => import('./pages/accountant/AccountantFees').then(m => ({ default: m.AccountantFees })));
const AccountantExpenses = lazy(() => import('./pages/accountant/AccountantExpenses').then(m => ({ default: m.AccountantExpenses })));
const AccountantReports = lazy(() => import('./pages/accountant/AccountantReports').then(m => ({ default: m.AccountantReports })));
const AccountantErpHub = lazy(() => import('./pages/accountant/AccountantErpHub').then(m => ({ default: m.AccountantErpHub })));
const AccountantStudentLedger = lazy(() => import('./pages/accountant/AccountantStudentLedger').then(m => ({ default: m.AccountantStudentLedger })));

// Parent Modules
const ParentDashboard = lazy(() => import('./pages/parent/ParentDashboard').then(m => ({ default: m.ParentDashboard })));
const StudentFees = lazy(() => import('./pages/student/StudentFees').then(m => ({ default: m.StudentFees })));

// Platform SuperAdmin SaaS Control Modules
const SuperAdminDashboard = lazy(() => import('./pages/superadmin/SuperAdminDashboard').then(m => ({ default: m.SuperAdminDashboard })));
const SuperAdminTenants = lazy(() => import('./pages/superadmin/SuperAdminTenants').then(m => ({ default: m.SuperAdminTenants })));
const SuperAdminPlans = lazy(() => import('./pages/superadmin/SuperAdminPlans').then(m => ({ default: m.SuperAdminPlans })));
const SuperAdminReleases = lazy(() => import('./pages/superadmin/SuperAdminReleases').then(m => ({ default: m.SuperAdminReleases })));

function RequireModule({ module, children }: { module: SaaSModuleKey; children: JSX.Element }) {
  const { user, activeTenant } = useAuth();
  if (!hasModuleEnabled(module, activeTenant)) {
    const fallback = user?.role ? `/${user.role}/dashboard` : '/login';
    return <Navigate to={fallback} replace />;
  }
  return children;
}

function RequireAnyModule({ modules, children }: { modules: SaaSModuleKey[]; children: JSX.Element }) {
  const { user, activeTenant } = useAuth();
  if (!modules.some((m) => hasModuleEnabled(m, activeTenant))) {
    const fallback = user?.role ? `/${user.role}/dashboard` : '/login';
    return <Navigate to={fallback} replace />;
  }
  return children;
}

function PrincipalApprovalsWrapper() {
  const { user, activeTenant } = useAuth();
  return (
    <div className="space-y-6 pb-16 min-w-0">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-wrap items-center gap-2 mb-1.5">
          <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
            Academic Leadership
          </span>
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Maker-Checker Governance
          </span>
        </div>
        <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
          Approvals &amp; Governance Queue
        </h1>
        <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
          Review and approve or reject sensitive campus actions including fee concessions, salary changes, strike-offs, and user archives.
        </p>
      </div>
      <ApprovalQueuePanel
        currentUser={user}
        tenantId={activeTenant?.id ?? user?.tenantId}
      />
    </div>
  );
}

function App() {
  useEffect(() => {
    reactiveStore.initSupabaseCloudSync();

    const handleUpdate = () => {
      toast.info("A new version of BLS LMS is available!", {
        description: "Click update to sync the latest features and data.",
        action: {
          label: "Update Now",
          onClick: () => window.location.reload()
        },
        duration: Infinity
      });
    };

    window.addEventListener('pwa-update-available', handleUpdate);
    return () => window.removeEventListener('pwa-update-available', handleUpdate);
  }, []);

  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ActivationProvider>
          <AuthProvider>
            <LanguageProvider>
              <ErrorBoundary>
                <Suspense fallback={<PageLoader />}>
                  <AppContent />
                </Suspense>
              </ErrorBoundary>
              <Toaster position="top-right" richColors />
            </LanguageProvider>
          </AuthProvider>
        </ActivationProvider>
      </BrowserRouter>
    </ThemeProvider>
  );
}

function AppContent() {
  const { user, logout, isResumedSession } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  // 🏪 Path Memory: Save the current path to remember where the user was
  useEffect(() => {
    const currentPath = location.pathname;
    if (user && currentPath !== '/' && currentPath !== '/login') {
       localStorage.setItem('bls_last_path', currentPath);
    }
  }, [user, location.pathname]);

  // 🚀 Precise Entry Redirect: Only resume last path when landing on / or /login
  useEffect(() => {
    if (user && isResumedSession && (location.pathname === '/' || location.pathname === '/login')) {
      const lastPath = localStorage.getItem('bls_last_path');
      const dashboardPath = `/${user.role}/dashboard`;

      const hasRedirected = sessionStorage.getItem('bls_initial_redirect');
      if (!hasRedirected) {
        sessionStorage.setItem('bls_initial_redirect', 'true');
        const safeLastPath = lastPath && lastPath.startsWith(`/${user.role}/`) ? lastPath : null;
        navigate(safeLastPath || dashboardPath);
      }
    }
  }, [user, isResumedSession, location.pathname, navigate]);

  // Alert staff immediately if two offline devices collide on a Registration No / School ID
  useEffect(() => {
    const onUniqueConflict = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      toast.error(
        detail?.message ||
          'Duplicate Registration No or School ID detected during sync. Please refresh and reassign a unique ID.',
        { duration: 9000 }
      );
    };
    window.addEventListener(UNIQUE_ID_CONFLICT_EVENT, onUniqueConflict);
    return () => {
      window.removeEventListener(UNIQUE_ID_CONFLICT_EVENT, onUniqueConflict);
    };
  }, []);

  return (
    <>
      <OfflineStatus />
      <UpdateManagerModal />
      <ForcePasswordChangeModal
        user={user && !user.id?.startsWith('parent-') ? user : null}
        onLogout={logout}
      />
      <Routes>
        {/* Dedicated App Root Route */}
        <Route 
          path="/" 
          element={
            user ? (
              <Navigate to={`/${user.role}/dashboard`} replace />
            ) : (
              <Login />
            )
          } 
        />
        <Route path="/login" element={<Login />} />

        {/* Shared Routes */}
        <Route path="/settings" element={<RequireAuth><DashboardLayout /></RequireAuth>}>
          <Route index element={<ProfileSettings />} />
        </Route>

        {/* Platform SuperAdmin SaaS Control Routes */}
        <Route path="/superadmin" element={<RequireAuth allowedRoles={['superadmin']}><DashboardLayout /></RequireAuth>}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<SuperAdminDashboard />} />
          <Route path="tenants" element={<SuperAdminTenants />} />
          <Route path="plans" element={<SuperAdminPlans />} />
          <Route path="releases" element={<SuperAdminReleases />} />
          <Route path="*" element={<Navigate to="/superadmin/dashboard" replace />} />
        </Route>

        {/* Admin Routes */}
        <Route path="/admin" element={<RequireAuth allowedRoles={['admin']}><DashboardLayout /></RequireAuth>}>
          <Route path="dashboard" element={<AdminDashboard />} />
          <Route path="users" element={<UserManagement />} />
          <Route path="classes" element={<ClassManagement />} />
          <Route path="teacher-assignment" element={<TeacherAssignment />} />
          <Route path="settings" element={<AdminSettings />} />
          <Route path="logs" element={<Navigate to="/admin/dashboard" replace />} />
          <Route path="bulk" element={<AdminBulkOps />} />
          <Route path="student-cards" element={<RequireModule module="pro_print"><StudentCardsPage /></RequireModule>} />
          <Route path="qr-attendance" element={<RequireModule module="attendance"><AdminQrAttendance /></RequireModule>} />
          <Route path="fees" element={<RequireModule module="fees"><AccountantFees /></RequireModule>} />
          <Route
            path="inventory"
            element={
              <RequireAnyModule modules={['fees', 'inventory']}>
                <Navigate to="/admin/accounting-erp?tab=inventory" replace />
              </RequireAnyModule>
            }
          />
          <Route
            path="accounting-erp"
            element={
              <RequireAnyModule modules={['fees', 'inventory']}>
                <AccountantErpHub />
              </RequireAnyModule>
            }
          />
          <Route
            path="student-ledger/:studentId"
            element={
              <RequireModule module="fees">
                <AccountantStudentLedger />
              </RequireModule>
            }
          />
        </Route>

        {/* Teacher Routes (Attendance & Class Diary only) */}
        <Route path="/teacher" element={<RequireAuth allowedRoles={['teacher']}><DashboardLayout /></RequireAuth>}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<TeacherDashboard />} />
          <Route path="attendance" element={<RequireModule module="attendance"><TeacherAttendance /></RequireModule>} />
          <Route path="diary" element={<RequireModule module="diaries"><TeacherHomeworkCreate /></RequireModule>} />
          <Route path="homework/create" element={<RequireModule module="diaries"><TeacherHomeworkCreate /></RequireModule>} />
          <Route path="*" element={<Navigate to="/teacher/dashboard" replace />} />
        </Route>

        {/* Student Role Disabled — Redirect to Login (Parents handle all student portal features) */}
        <Route path="/student/*" element={<Navigate to="/login" replace />} />

        {/* Principal Routes */}
        <Route path="/principal" element={<RequireAuth allowedRoles={['principal']}><DashboardLayout /></RequireAuth>}>
          <Route path="dashboard" element={<PrincipalDashboard />} />
          <Route path="attendance" element={<RequireModule module="attendance"><PrincipalAttendance /></RequireModule>} />
          <Route path="teacher-attendance" element={<RequireModule module="attendance"><TeacherAttendancePage /></RequireModule>} />
          <Route path="classes" element={<PrincipalClasses />} />
          <Route path="student-cards" element={<RequireModule module="pro_print"><StudentCardsPage /></RequireModule>} />
          <Route path="teacher-cards" element={<RequireModule module="pro_print"><TeacherCardsPage /></RequireModule>} />
          <Route path="teachers" element={<PrincipalTeachers />} />
          <Route path="students" element={<PrincipalStudents />} />
          <Route path="reports" element={<PrincipalReports />} />
          <Route path="exam-results" element={<PrincipalExamResults />} />
          <Route path="announcements" element={<PrincipalAnnouncements />} />
          <Route path="news-manage" element={<PrincipalNewsManage />} />
          <Route path="diaries" element={<RequireModule module="diaries"><PrincipalDiaries /></RequireModule>} />
          <Route path="approvals" element={<PrincipalApprovalsWrapper />} />
        </Route>

        {/* Vice Principal Routes (Strictly Teacher Attendance, Student Attendance & Fee Collection) */}
        <Route path="/vice_principal" element={<RequireAuth allowedRoles={['vice_principal']}><DashboardLayout /></RequireAuth>}>
          <Route index element={<Navigate to="dashboard" replace />} />
          <Route path="dashboard" element={<VicePrincipalDashboard />} />
          <Route path="teacher-attendance" element={<RequireModule module="attendance"><TeacherAttendancePage /></RequireModule>} />
          <Route path="attendance" element={<RequireModule module="attendance"><PrincipalAttendance /></RequireModule>} />
          <Route path="fees" element={<RequireModule module="fees"><AccountantFees /></RequireModule>} />
          <Route path="student-ledger/:studentId" element={<RequireModule module="fees"><AccountantStudentLedger /></RequireModule>} />
          <Route path="students/:studentId/ledger" element={<RequireModule module="fees"><AccountantStudentLedger /></RequireModule>} />
          <Route path="settings" element={<Navigate to="/settings" replace />} />
          <Route path="*" element={<Navigate to="/vice_principal/dashboard" replace />} />
        </Route>

        {/* Accountant Routes */}
        <Route path="/accountant" element={<RequireAuth allowedRoles={['accountant']}><DashboardLayout /></RequireAuth>}>
          <Route index element={<Navigate to="/accountant/dashboard" replace />} />
          <Route path="dashboard" element={<AccountantDashboard />} />
          <Route path="fees" element={<RequireModule module="fees"><AccountantFees /></RequireModule>} />
          <Route path="student-ledger/:studentId" element={<RequireModule module="fees"><AccountantStudentLedger /></RequireModule>} />
          <Route path="students/:studentId/ledger" element={<RequireModule module="fees"><AccountantStudentLedger /></RequireModule>} />
          <Route path="expenses" element={<RequireModule module="fees"><AccountantExpenses /></RequireModule>} />
          <Route path="reports" element={<RequireModule module="fees"><AccountantReports /></RequireModule>} />
          <Route path="teacher-attendance" element={<RequireModule module="attendance"><TeacherAttendancePage /></RequireModule>} />
          <Route path="teacher-cards" element={<RequireModule module="pro_print"><TeacherCardsPage /></RequireModule>} />
          <Route
            path="inventory"
            element={
              <RequireAnyModule modules={['fees', 'inventory']}>
                <Navigate to="/accountant/erp?tab=inventory" replace />
              </RequireAnyModule>
            }
          />
          <Route
            path="erp"
            element={
              <RequireAnyModule modules={['fees', 'inventory']}>
                <AccountantErpHub />
              </RequireAnyModule>
            }
          />
          <Route path="*" element={<Navigate to="/accountant/dashboard" replace />} />
        </Route>

        {/* Parent Routes */}
        <Route path="/parent" element={<RequireAuth allowedRoles={['parent']}><DashboardLayout /></RequireAuth>}>
          <Route index element={<Navigate to="/parent/dashboard" replace />} />
          <Route path="dashboard" element={<ParentDashboard />} />
          <Route path="children" element={<ParentDashboard />} />
          <Route path="fees" element={<RequireModule module="fees"><StudentFees /></RequireModule>} />
          <Route path="diary" element={<RequireModule module="diaries"><ParentDiary /></RequireModule>} />
          <Route path="*" element={<Navigate to="/parent/dashboard" replace />} />
        </Route>

        {/* 404 Route */}
        <Route path="*" element={<NotFound />} />
      </Routes>
    </>
  );
}

export default App;