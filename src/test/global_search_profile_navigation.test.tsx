import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { CommandPalette } from '@/components/ui/CommandPalette';
import { GlobalUserProfileHost } from '@/components/common/GlobalUserProfileHost';
import {
  buildProfileDeepLinkHref,
  resolveProfileAccess,
} from '@/lib/users/profileAccess';
import { reactiveStore } from '@/lib/reactiveStore';
import { getDefaultTenantRecord, SUPERADMIN_TENANT_ID } from '@/lib/saas/tenantManager';
import type {
  AttendanceRecord,
  Class,
  FeeRecord,
  SaaSTenant,
  TeacherClass,
  User,
} from '@/types';

const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

interface MockAuthState {
  user: User | null;
  activeTenant: SaaSTenant | null;
  impersonatedTenantId: string | null;
}

let mockAuthState: MockAuthState = {
  user: null,
  activeTenant: null,
  impersonatedTenantId: null,
};

vi.mock('@/contexts/AuthContext/AuthContext', () => ({
  useAuth: () => mockAuthState,
}));

const mockGetAllUsers = vi.fn(async () => [] as User[]);
const mockGetAllClasses = vi.fn(async () => [] as Class[]);
const mockGetAllTeacherClasses = vi.fn(async () => [] as TeacherClass[]);
const mockGetFeeRecordsByStudent = vi.fn(async () => [] as FeeRecord[]);
const mockGetAllFeeRecords = vi.fn(async () => [] as FeeRecord[]);
const mockGetAllAttendance = vi.fn(async () => [] as AttendanceRecord[]);
const mockGetAllActivityLogs = vi.fn(async () => []);

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api');
  return {
    ...actual,
    getAllUsers: () => mockGetAllUsers(),
    getAllClasses: () => mockGetAllClasses(),
    getAllTeacherClasses: () => mockGetAllTeacherClasses(),
    getFeeRecordsByStudent: (id: string) => mockGetFeeRecordsByStudent(id),
    getAllFeeRecords: () => mockGetAllFeeRecords(),
    getAllAttendance: () => mockGetAllAttendance(),
    getAllActivityLogs: () => mockGetAllActivityLogs(),
  };
});

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

function makeTenant(id: string, overrides: Partial<SaaSTenant> = {}): SaaSTenant {
  return {
    ...getDefaultTenantRecord(id),
    schoolName: id === 'tenant_alpha' ? 'Alpha Campus' : 'Beta Campus',
    schoolCode: id === 'tenant_alpha' ? 'ALPHA' : 'BETA',
    status: 'active',
    ...overrides,
  };
}

function makeUser(overrides: Partial<User> & Pick<User, 'id' | 'name' | 'role'>): User {
  return {
    schoolId: overrides.schoolId ?? `SCH-${overrides.id}`,
    email: overrides.email ?? '',
    phone: overrides.phone ?? '',
    address: overrides.address ?? '',
    classId: overrides.classId ?? '',
    password: '',
    status: 'active',
    isArchived: false,
    tenantId: 'tenant_alpha',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const alphaTenant = makeTenant('tenant_alpha');
const class5A: Class = {
  id: 'cls-5a',
  name: '5th',
  section: 'A',
  subjects: ['Math', 'English'],
  maxStudents: 40,
  createdAt: '2026-01-01T00:00:00.000Z',
  tenantId: 'tenant_alpha',
};
const class6B: Class = {
  id: 'cls-6b',
  name: '6th',
  section: 'B',
  subjects: ['Science'],
  maxStudents: 40,
  createdAt: '2026-01-01T00:00:00.000Z',
  tenantId: 'tenant_alpha',
};

const adminUser = makeUser({ id: 'adm-1', name: 'Campus Admin', role: 'admin' });
const principalUser = makeUser({ id: 'pri-1', name: 'Principal Sahab', role: 'principal' });
const accountantUser = makeUser({ id: 'acc-1', name: 'Chief Accountant', role: 'accountant' });
const teacherUser = makeUser({
  id: 'tch-1',
  name: 'Ms. Nadia',
  role: 'teacher',
  classId: 'cls-5a',
  subjects: ['Math'],
});
const teacherClass5A: TeacherClass = {
  id: 'tc-1',
  teacherId: 'tch-1',
  classId: 'cls-5a',
  subject: 'Math',
  tenantId: 'tenant_alpha',
};

const studentAyesha = makeUser({
  id: 'stu-ayesha',
  name: 'Ayesha Siddiqui',
  role: 'student',
  classId: 'cls-5a',
  regNo: 'BLS-2026-0001',
  schoolId: 'STU-101',
  phone: '+923001234567',
  whatsappPhone: '+923001234567',
  fatherName: 'Tariq Siddiqui',
  fatherCnic: '38302-1111111-1',
  bFormNumber: '38302-2222222-2',
  profilePic: 'https://example.com/ayesha.jpg',
  hasPassword: true,
  hasPin: true,
} as Partial<User> & Pick<User, 'id' | 'name' | 'role'>);

const studentHamza = makeUser({
  id: 'stu-hamza',
  name: 'Hamza Malik',
  role: 'student',
  classId: 'cls-6b',
  regNo: 'BLS-2026-0002',
  schoolId: 'STU-102',
  phone: '+923211112233',
});

const studentBeta = makeUser({
  id: 'stu-beta',
  name: 'Zoya Beta',
  role: 'student',
  classId: 'cls-beta',
  regNo: 'BETA-001',
  tenantId: 'tenant_beta',
});

const parentUser = makeUser({
  id: 'par-1',
  name: 'Tariq Siddiqui',
  role: 'parent',
  phone: '+923001234567',
  studentIds: ['stu-ayesha'],
});

const sampleFee: FeeRecord = {
  id: 'fee-1',
  studentId: 'stu-ayesha',
  studentName: 'Ayesha Siddiqui',
  classId: 'cls-5a',
  className: '5th (A)',
  feeType: 'monthly',
  totalFee: 5000,
  paid: 2000,
  balance: 3000,
  dueDate: '2027-01-10',
  status: 'partial',
  month: 'January',
  year: '2027',
  voucherNo: 'BLS-2027-0001',
  payments: [],
  createdAt: '2027-01-01T00:00:00.000Z',
  tenantId: 'tenant_alpha',
};

const preLaunchDec2026Fee: FeeRecord = {
  id: 'fee-dec-2026',
  studentId: 'stu-ayesha',
  studentName: 'Ayesha Siddiqui',
  classId: 'cls-5a',
  className: '5th (A)',
  feeType: 'monthly',
  totalFee: 6000,
  paid: 500,
  balance: 5500,
  dueDate: '2026-12-08',
  status: 'pending',
  month: 'December',
  year: '2026',
  voucherNo: 'BLS-2026-DEC99',
  payments: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  tenantId: 'tenant_alpha',
};

const vicePrincipalUser = makeUser({
  id: 'vp-1',
  name: 'Campus VP',
  role: 'vice_principal',
});

const allAlphaUsers = [
  adminUser,
  principalUser,
  accountantUser,
  teacherUser,
  studentAyesha,
  studentHamza,
  parentUser,
];

function LocationSpy() {
  const location = useLocation();
  return <div data-testid="location-spy">{`${location.pathname}${location.search}`}</div>;
}

describe('buildProfileDeepLinkHref', () => {
  it('appends profile query param cleanly without clobbering existing params or hash', () => {
    expect(buildProfileDeepLinkHref('/admin/users?tab=by_class&search=BLS-001', 'stu-1')).toBe(
      '/admin/users?tab=by_class&search=BLS-001&profile=stu-1'
    );
    expect(buildProfileDeepLinkHref('/principal/students', 'stu-2')).toBe(
      '/principal/students?profile=stu-2'
    );
    expect(buildProfileDeepLinkHref('/admin/users?profile=old', 'new-id')).toBe(
      '/admin/users?profile=new-id'
    );
    expect(buildProfileDeepLinkHref('/parent/dashboard?studentId=s1#top', 's1')).toBe(
      '/parent/dashboard?studentId=s1&profile=s1#top'
    );
  });
});

describe('resolveProfileAccess RBAC boundaries', () => {
  const baseOpts = {
    activeTenant: alphaTenant,
    allUsers: allAlphaUsers,
    classes: [class5A, class6B],
    teacherClasses: [teacherClass5A],
  };

  it('grants Admin full access within tenant and denies cross-tenant targets', () => {
    const allowed = resolveProfileAccess(adminUser, studentAyesha, baseOpts);
    expect(allowed.allowed).toBe(true);
    expect(allowed.showCredentialsSummary).toBe(true);
    expect(allowed.showFinancials).toBe(true);
    expect(allowed.showAuditTrail).toBe(true);
    expect(allowed.allowArchiveRestore).toBe(true);

    const crossTenant = resolveProfileAccess(adminUser, studentBeta, baseOpts);
    expect(crossTenant.allowed).toBe(false);
  });

  it('grants SuperAdmin impersonating a campus tenant Admin-scoped access', () => {
    const sa = makeUser({
      id: 'sa-1',
      name: 'SuperAdmin',
      role: 'superadmin',
      tenantId: SUPERADMIN_TENANT_ID,
    });
    const decision = resolveProfileAccess(sa, studentAyesha, {
      ...baseOpts,
      isSuperAdminImpersonating: true,
    });
    expect(decision.allowed).toBe(true);
    expect(decision.allowArchiveRestore).toBe(true);
  });

  it('denies Principal access to admin/superadmin profiles while allowing students & teachers', () => {
    expect(resolveProfileAccess(principalUser, studentAyesha, baseOpts).allowed).toBe(true);
    expect(resolveProfileAccess(principalUser, teacherUser, baseOpts).allowed).toBe(true);
    expect(resolveProfileAccess(principalUser, adminUser, baseOpts).allowed).toBe(false);
  });

  it('scopes Accountant to read-only student/parent fee profiles (no credentials, audit, or archive)', () => {
    const decision = resolveProfileAccess(accountantUser, studentAyesha, baseOpts);
    expect(decision.allowed).toBe(true);
    expect(decision.readOnly).toBe(true);
    expect(decision.showFinancials).toBe(true);
    expect(decision.showCredentialsSummary).toBe(false);
    expect(decision.showAuditTrail).toBe(false);
    expect(decision.allowArchiveRestore).toBe(false);

    expect(resolveProfileAccess(accountantUser, teacherUser, baseOpts).allowed).toBe(false);
    expect(resolveProfileAccess(accountantUser, adminUser, baseOpts).allowed).toBe(false);
  });

  it('scopes Teacher strictly to assigned-class students without fees/credentials/CNIC/audit', () => {
    const inScope = resolveProfileAccess(teacherUser, studentAyesha, baseOpts);
    expect(inScope.allowed).toBe(true);
    expect(inScope.readOnly).toBe(true);
    expect(inScope.showAttendance).toBe(true);
    expect(inScope.showFinancials).toBe(false);
    expect(inScope.showCredentialsSummary).toBe(false);
    expect(inScope.showSensitiveIds).toBe(false);
    expect(inScope.showAuditTrail).toBe(false);
    expect(inScope.showFamilyGraph).toBe(false);
    expect(inScope.allowArchiveRestore).toBe(false);

    // Out-of-scope class 6B student must be denied
    expect(resolveProfileAccess(teacherUser, studentHamza, baseOpts).allowed).toBe(false);
    expect(resolveProfileAccess(teacherUser, parentUser, baseOpts).allowed).toBe(false);
  });

  it('scopes Parent strictly to own profile and explicitly linked children', () => {
    const ownChild = resolveProfileAccess(parentUser, studentAyesha, baseOpts);
    expect(ownChild.allowed).toBe(true);
    expect(ownChild.showFinancials).toBe(true);
    expect(ownChild.showAttendance).toBe(true);
    expect(ownChild.showCredentialsSummary).toBe(false);
    expect(ownChild.showSensitiveIds).toBe(false);
    expect(ownChild.allowArchiveRestore).toBe(false);

    expect(resolveProfileAccess(parentUser, studentHamza, baseOpts).allowed).toBe(false);
    expect(resolveProfileAccess(parentUser, teacherUser, baseOpts).allowed).toBe(false);
  });
});

describe('<CommandPalette /> direct profile navigation & photo thumbnails', () => {
  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = vi.fn();
    }
  });

  beforeEach(() => {
    localStorage.clear();
    mockNavigate.mockReset();
    reactiveStore.setCollection('classes', [class5A, class6B], 'tenant_alpha');
    reactiveStore.setCollection('users', allAlphaUsers, 'tenant_alpha');
    reactiveStore.setCollection('teacherClasses', [teacherClass5A], 'tenant_alpha');
    reactiveStore.setCollection('feeRecords', [preLaunchDec2026Fee, sampleFee], 'tenant_alpha');
  });

  afterEach(() => {
    cleanup();
  });

  it.each([
    { role: 'admin', actor: adminUser, expectedPath: '/admin/users', expectedProfile: 'stu-ayesha' },
    { role: 'principal', actor: principalUser, expectedPath: '/principal/students', expectedProfile: 'stu-ayesha' },
    { role: 'teacher', actor: teacherUser, expectedPath: '/teacher/attendance', expectedProfile: 'stu-ayesha' },
    { role: 'parent', actor: parentUser, expectedPath: '/parent/dashboard', expectedProfile: 'stu-ayesha' },
  ])(
    'navigates $role directly to ?profile=<id> and closes palette when clicking a student result',
    ({ actor, expectedPath, expectedProfile }) => {
      mockAuthState = { user: actor, activeTenant: alphaTenant, impersonatedTenantId: null };
      const onClose = vi.fn();

      render(
        <MemoryRouter>
          <CommandPalette isOpen={true} onClose={onClose} />
        </MemoryRouter>
      );

      const input = screen.getByRole('combobox');
      fireEvent.change(input, { target: { value: 'Ayesha' } });

      const group = screen.getByRole('group', { name: 'People & Students' });
      const option = within(group).getByRole('option', { name: /Ayesha Siddiqui/i });
      // Photo thumbnail rendered inside the search result row
      const img = option.querySelector('img');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('src')).toBe('https://example.com/ayesha.jpg');

      fireEvent.click(option);
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      const navigatedHref = String(mockNavigate.mock.calls[0][0]);
      expect(navigatedHref).toContain(expectedPath);
      expect(navigatedHref).toContain(`profile=${expectedProfile}`);
      expect(onClose).toHaveBeenCalledTimes(1);
    }
  );

  it('routes Accountant student search strictly to isolated /accountant/student-ledger/:id (no profile drawer or ERP profit screen)', () => {
    mockAuthState = { user: accountantUser, activeTenant: alphaTenant, impersonatedTenantId: null };
    const onClose = vi.fn();

    render(
      <MemoryRouter>
        <CommandPalette isOpen={true} onClose={onClose} />
      </MemoryRouter>
    );

    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Ayesha' } });

    const group = screen.getByRole('group', { name: 'People & Students' });
    const option = within(group).getByRole('option', { name: /Ayesha Siddiqui/i });
    fireEvent.click(option);

    expect(mockNavigate).toHaveBeenCalledTimes(1);
    const navigatedHref = String(mockNavigate.mock.calls[0][0]);
    expect(navigatedHref).toBe('/accountant/student-ledger/stu-ayesha');
    expect(navigatedHref).not.toContain('profile=');
    expect(navigatedHref).not.toContain('/accountant/erp');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('upgrades stale cached recent user entries missing profile= to open profile directly', () => {
    mockAuthState = { user: adminUser, activeTenant: alphaTenant, impersonatedTenantId: null };
    const recentKey = `bls_cmd_recent_v1_tenant_alpha_${adminUser.id}`;
    localStorage.setItem(
      recentKey,
      JSON.stringify([
        {
          id: 'entity-user-stu-ayesha',
          name: 'Ayesha Siddiqui',
          href: '/admin/users?tab=by_class&search=BLS-2026-0001',
          category: 'Student',
          kind: 'user',
          roleScope: 'admin',
          tenantId: 'tenant_alpha',
          permission: 'users.view',
        },
      ])
    );

    const onClose = vi.fn();
    render(
      <MemoryRouter>
        <CommandPalette isOpen={true} onClose={onClose} />
      </MemoryRouter>
    );

    const recentGroup = screen.getByRole('group', { name: 'Recent' });
    fireEvent.click(within(recentGroup).getByRole('option', { name: /Ayesha Siddiqui/i }));
    expect(mockNavigate).toHaveBeenCalledWith(
      '/admin/users?tab=by_class&search=BLS-2026-0001&profile=stu-ayesha'
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    { role: 'admin', actor: adminUser },
    { role: 'accountant', actor: accountantUser },
    { role: 'vice_principal', actor: vicePrincipalUser },
  ])(
    'excludes pre-launch December 2026 vouchers from Fee Vouchers search results for $role',
    ({ actor }) => {
      mockAuthState = { user: actor, activeTenant: alphaTenant, impersonatedTenantId: null };
      render(
        <MemoryRouter>
          <CommandPalette isOpen={true} onClose={vi.fn()} />
        </MemoryRouter>
      );

      const input = screen.getByRole('combobox');
      fireEvent.change(input, { target: { value: 'BLS-' } });

      const feeGroup = screen.getByRole('group', { name: 'Fee Vouchers' });
      const groupText = feeGroup.textContent || '';
      expect(groupText).toContain('BLS-2027-0001');
      expect(groupText).toContain('January 2027');
      expect(groupText).not.toContain('BLS-2026-DEC99');
      expect(groupText).not.toContain('December 2026');
    }
  );
});

describe('<GlobalUserProfileHost /> deep-link & RBAC enforcement', () => {
  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = vi.fn();
    }
  });

  beforeEach(() => {
    localStorage.clear();
    mockGetAllUsers.mockResolvedValue(allAlphaUsers);
    mockGetAllClasses.mockResolvedValue([class5A, class6B]);
    mockGetAllTeacherClasses.mockResolvedValue([teacherClass5A]);
    mockGetFeeRecordsByStudent.mockResolvedValue([preLaunchDec2026Fee, sampleFee]);
    mockGetAllFeeRecords.mockResolvedValue([preLaunchDec2026Fee, sampleFee]);
    mockGetAllAttendance.mockResolvedValue([]);
    mockGetAllActivityLogs.mockResolvedValue([]);

    reactiveStore.setCollection('classes', [class5A, class6B], 'tenant_alpha');
    reactiveStore.setCollection('users', allAlphaUsers, 'tenant_alpha');
    reactiveStore.setCollection('teacherClasses', [teacherClass5A], 'tenant_alpha');
    reactiveStore.setCollection('feeRecords', [preLaunchDec2026Fee, sampleFee], 'tenant_alpha');
  });

  afterEach(() => {
    cleanup();
  });

  function renderHost(initialEntry: string) {
    return render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <LocationSpy />
                <GlobalUserProfileHost />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    );
  }

  it('opens student profile on ?profile= with photo, ID, class & contact and clears param on close', async () => {
    mockAuthState = { user: principalUser, activeTenant: alphaTenant, impersonatedTenantId: null };
    renderHost('/principal/students?search=BLS-2026-0001&profile=stu-ayesha');

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Ayesha Siddiqui', level: 2 })).toBeInTheDocument();
    expect(within(dialog).getByText(/Reg#: BLS-2026-0001/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/ID: STU-101/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/5th \(A\)/i)).toBeInTheDocument();
    expect(within(dialog).getAllByText('Tariq Siddiqui').length).toBeGreaterThanOrEqual(1);
    expect(within(dialog).getByRole('img', { name: 'Ayesha Siddiqui' })).toHaveAttribute(
      'src',
      'https://example.com/ayesha.jpg'
    );

    // Close drawer -> removes only ?profile= and preserves ?search=
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close profile drawer' }));
    await waitFor(() => {
      expect(screen.getByTestId('location-spy').textContent).toBe(
        '/principal/students?search=BLS-2026-0001'
      );
    });
  });

  it('renders fee-focused read-only profile for Accountant without credentials, audit, or archive actions', async () => {
    mockAuthState = { user: accountantUser, activeTenant: alphaTenant, impersonatedTenantId: null };
    renderHost('/accountant/erp?tab=student_fees&profile=stu-ayesha');

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Fee & Financial Summary/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(within(dialog).getByText(/Rs\. 5,000/)).toBeInTheDocument();
      expect(within(dialog).getByText(/Rs\. 3,000/)).toBeInTheDocument();
      expect(within(dialog).getByText(/1 vouchers/)).toBeInTheDocument();
    });
    expect(within(dialog).queryByText(/Rs\. 11,000/)).toBeNull();
    expect(within(dialog).queryByText(/Rs\. 8,500/)).toBeNull();
    expect(within(dialog).queryByText(/Password: Configured/i)).toBeNull();
    expect(within(dialog).queryByText(/Activity & Audit Trail/i)).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /Soft Archive/i })).toBeNull();
  });

  it('renders read-only attendance-focused profile for Teacher without fees, CNIC, or credentials', async () => {
    mockAuthState = { user: teacherUser, activeTenant: alphaTenant, impersonatedTenantId: null };
    renderHost('/teacher/attendance?classId=cls-5a&profile=stu-ayesha');

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Attendance Snapshot')).toBeInTheDocument();
    expect(within(dialog).queryByText(/Total Billed/i)).toBeNull();
    expect(within(dialog).queryByText(/Pending Arrears/i)).toBeNull();
    expect(within(dialog).queryByText(/Father CNIC/i)).toBeNull();
    expect(within(dialog).queryByText(/Password: Configured/i)).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /Soft Archive/i })).toBeNull();
  });

  it('blocks Teacher from opening an out-of-class student via URL tampering and clears ?profile=', async () => {
    mockAuthState = { user: teacherUser, activeTenant: alphaTenant, impersonatedTenantId: null };
    renderHost('/teacher/attendance?classId=cls-5a&profile=stu-hamza');

    await waitFor(() => {
      expect(screen.getByTestId('location-spy').textContent).toBe(
        '/teacher/attendance?classId=cls-5a'
      );
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('allows Parent to open linked child profile (no credentials/CNIC) and blocks unlinked students', async () => {
    mockAuthState = { user: parentUser, activeTenant: alphaTenant, impersonatedTenantId: null };
    renderHost('/parent/dashboard?studentId=stu-ayesha&profile=stu-ayesha');

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Child Profile')).toBeInTheDocument();
    expect(within(dialog).queryByText(/Password: Configured/i)).toBeNull();
    expect(within(dialog).queryByText(/Father CNIC/i)).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /Soft Archive/i })).toBeNull();
    cleanup();

    renderHost('/parent/dashboard?studentId=stu-ayesha&profile=stu-hamza');
    await waitFor(() => {
      expect(screen.getByTestId('location-spy').textContent).toBe(
        '/parent/dashboard?studentId=stu-ayesha'
      );
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('skips rendering duplicate drawer on /admin/users (owned by UserManagement)', () => {
    mockAuthState = { user: adminUser, activeTenant: alphaTenant, impersonatedTenantId: null };
    renderHost('/admin/users?tab=by_class&profile=stu-ayesha');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
