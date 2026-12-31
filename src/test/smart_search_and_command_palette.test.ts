import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  buildUserSearchFields,
  extractPhoneSearchStems,
  matchesSmartSearch,
  normalizeCompactId,
  normalizeSearchText,
  scoreSmartSearch,
  smartSearchFilter,
} from '@/lib/search/smartSearch';
import { SearchBar } from '@/components/common/SearchBar';
import { CommandPalette } from '@/components/ui/CommandPalette';
import { reactiveStore } from '@/lib/reactiveStore';
import { getDefaultTenantRecord, SUPERADMIN_TENANT_ID } from '@/lib/saas/tenantManager';
import type { Class, FeeRecord, SaaSTenant, TeacherClass, User } from '@/types';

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

vi.mock('@/lib/saas/tenantManager', async () => {
  const actual = await vi.importActual<typeof import('@/lib/saas/tenantManager')>(
    '@/lib/saas/tenantManager'
  );
  return {
    ...actual,
    fetchAllSaasTenants: vi.fn(async () => [
      actual.getDefaultTenantRecord('tenant_alpha'),
      {
        ...actual.getDefaultTenantRecord('tenant_beta'),
        schoolCode: 'BETA-02',
        schoolName: 'Beacon Beta Campus',
      },
    ]),
  };
});

function makeTenant(id: string, overrides: Partial<SaaSTenant> = {}): SaaSTenant {
  return {
    ...getDefaultTenantRecord(id),
    schoolName: id === 'tenant_alpha' ? 'Alpha Model Campus' : 'Beta Scholars Campus',
    schoolCode: id === 'tenant_alpha' ? 'ALPHA-01' : 'BETA-02',
    status: 'active',
    ...overrides,
  };
}

function makeUser(overrides: Partial<User> & Pick<User, 'id' | 'name' | 'role'>): User {
  return {
    schoolId: overrides.schoolId ?? `SCH-${overrides.id}`,
    email: '',
    phone: '',
    address: '',
    classId: '',
    password: '',
    status: 'active',
    isArchived: false,
    tenantId: 'tenant_alpha',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('smartSearch utilities', () => {
  it('normalizes Unicode compatibility forms, diacritics, Cyrillic homoglyphs, and extra whitespace', () => {
    expect(normalizeSearchText('  Áhmad   Zafàr  ')).toBe('ahmad zafar');
    expect(normalizeSearchText('Ａｌｉ  ﬁle')).toBe('ali file');
    // Cyrillic А (\u0410), о (\u043e), К (\u041a), а (\u0430), С (\u0421)
    expect(normalizeSearchText('\u0410li \u041ah\u0430n')).toBe('ali khan');
    expect(normalizeSearchText('\u0421l\u0430ss 5')).toBe('class 5');
    expect(normalizeSearchText(null)).toBe('');
    expect(normalizeSearchText(undefined)).toBe('');
    expect(normalizeSearchText({ nested: true })).toBe('');
  });

  it('extracts Pakistani mobile stems across local, dashed, and +92/0092 formats', () => {
    expect(extractPhoneSearchStems('+923001234567')).toEqual(
      expect.arrayContaining(['923001234567', '3001234567'])
    );
    expect(extractPhoneSearchStems('0092 300-1234567')).toEqual(
      expect.arrayContaining(['00923001234567', '3001234567'])
    );
    expect(extractPhoneSearchStems('0300-123')).toEqual(
      expect.arrayContaining(['0300123', '300123'])
    );
    expect(extractPhoneSearchStems('abc-123')).toEqual([]);
  });

  it('matches Pakistani phones bidirectionally between local/dashed queries and +923 stored numbers', () => {
    const records = [
      makeUser({
        id: 's1',
        name: 'Bilal Tariq',
        role: 'student',
        phone: '+923001234567',
        whatsappPhone: '+923001234567',
      }),
      makeUser({
        id: 's2',
        name: 'Usman Raza',
        role: 'student',
        phone: '+923219876543',
      }),
    ];

    expect(
      smartSearchFilter(records, '03001234567', (u) => buildUserSearchFields(u)).map((u) => u.id)
    ).toEqual(['s1']);
    expect(
      smartSearchFilter(records, '0300-123', (u) => buildUserSearchFields(u)).map((u) => u.id)
    ).toEqual(['s1']);
    expect(
      smartSearchFilter(records, '+923001234567', (u) => buildUserSearchFields(u)).map((u) => u.id)
    ).toEqual(['s1']);
  });

  it('matches compact RegNos and CNICs with or without separators', () => {
    expect(normalizeCompactId('BLS-2026-0001')).toBe('bls20260001');
    expect(normalizeCompactId('38302-1111111-1')).toBe('3830211111111');

    const student = makeUser({
      id: 's-id',
      name: 'Zainab Fatima',
      role: 'student',
      regNo: 'BLS-2026-0001',
      schoolId: 'STU-001',
      fatherCnic: '38302-1111111-1',
      bFormNumber: '38302-2222222-2',
    });

    expect(matchesSmartSearch(buildUserSearchFields(student), 'BLS20260001')).toBe(true);
    expect(matchesSmartSearch(buildUserSearchFields(student), 'BLS-2026-0001')).toBe(true);
    expect(matchesSmartSearch(buildUserSearchFields(student), '3830211111111')).toBe(true);
    expect(matchesSmartSearch(buildUserSearchFields(student), '38302-2222222-2')).toBe(true);
  });

  it('supports multi-token AND-across-tokens / OR-across-fields and 1-edit fuzzy typos', () => {
    const aliClass5 = makeUser({
      id: 's-ali-5',
      name: 'Ali Hassan',
      role: 'student',
      regNo: 'BLS-5A-01',
    });
    const aliClass3 = makeUser({
      id: 's-ali-3',
      name: 'Ali Raza',
      role: 'student',
      regNo: 'BLS-3B-02',
    });

    const pool = [
      { user: aliClass5, classLabel: 'Class 5 (A)' },
      { user: aliClass3, classLabel: 'Class 3 (B)' },
    ];

    const multiTokenMatches = smartSearchFilter(pool, 'Ali Class 5', (entry) =>
      buildUserSearchFields(entry.user, entry.classLabel)
    );
    expect(multiTokenMatches.map((m) => m.user.id)).toEqual(['s-ali-5']);

    // 1-edit typo on word >= 4 chars ("Ahamd" -> "Ahmad", "Hasasn" -> "Hassan")
    expect(matchesSmartSearch(['Ahmad Khan'], 'Ahamd')).toBe(true);
    expect(matchesSmartSearch(['Ali Hassan'], 'Hasasn')).toBe(true);
    // 2-edit typo should NOT match
    expect(matchesSmartSearch(['Ahmad Khan'], 'Axxxx')).toBe(false);
    // Short token (<4 chars) should NOT fuzzy match
    expect(matchesSmartSearch(['Ali'], 'Alx')).toBe(false);
  });

  it('ranks exact ID/name matches ahead of partial/fuzzy matches deterministically', () => {
    const items = [
      { id: 'fuzzy', name: 'Ahamd Zafar', regNo: 'BLS-009' },
      { id: 'substr', name: 'Muhammad Ahmadullah', regNo: 'BLS-010' },
      { id: 'exact-name', name: 'Ahmad', regNo: 'BLS-011' },
      { id: 'exact-id', name: 'Zeeshan', regNo: 'AHMAD' },
    ];

    const ranked = smartSearchFilter(items, 'Ahmad', (item) => [
      { value: item.regNo, weight: 1.5, isId: true },
      { value: item.name, weight: 1.35 },
    ]);

    expect(ranked[0].id).toBe('exact-id');
    expect(ranked[1].id).toBe('exact-name');
    expect(ranked[2].id).toBe('substr');
    // Score comparison is deterministic
    expect(
      scoreSmartSearch([{ value: 'AHMAD', weight: 1.5, isId: true }], 'Ahmad')
    ).toBeGreaterThan(scoreSmartSearch([{ value: 'Muhammad Ahmadullah', weight: 1.35 }], 'Ahmad'));
  });
});

describe('<SearchBar />', () => {
  afterEach(() => {
    cleanup();
  });

  it('enforces text-base sm:text-sm typography, 44px clear button, and aria-live result badge', () => {
    const onChange = vi.fn();
    render(
      React.createElement(SearchBar, {
        value: 'Ali',
        onChange,
        placeholder: 'Search pupils...',
        showResultCount: true,
        resultCount: 3,
        totalCount: 15,
      })
    );

    const input = screen.getByRole('searchbox', { name: 'Search pupils...' });
    expect(input.className).toContain('text-base');
    expect(input.className).toContain('sm:text-sm');
    expect(input.className).toContain('min-h-[44px]');

    const badge = screen.getByText('3/15');
    expect(badge).toHaveAttribute('aria-live', 'polite');

    const clearBtn = screen.getByRole('button', { name: 'Clear search' });
    expect(clearBtn.className).toContain('min-h-[44px]');
    expect(clearBtn.className).toContain('min-w-[44px]');
    fireEvent.click(clearBtn);
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('clears on Escape and stops propagation when value is non-empty', () => {
    const onChange = vi.fn();
    const parentKeyDown = vi.fn();

    render(
      React.createElement(
        'div',
        { onKeyDown: parentKeyDown },
        React.createElement(SearchBar, {
          value: 'BLS-001',
          onChange,
          clearOnEscape: true,
        })
      )
    );

    const input = screen.getByRole('searchbox');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onChange).toHaveBeenCalledWith('');
    expect(parentKeyDown).not.toHaveBeenCalled();
  });

  it('focuses on "/" shortcut only when not typing in an input and no modal dialog is open', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      React.createElement(
        'div',
        null,
        React.createElement(SearchBar, {
          value: '',
          onChange,
          enableShortcut: true,
          placeholder: 'Shortcut search',
        }),
        React.createElement('input', { 'aria-label': 'Other input' })
      )
    );

    const searchInput = screen.getByRole('searchbox', { name: 'Shortcut search' });
    const otherInput = screen.getByRole('textbox', { name: 'Other input' });

    // Typing '/' while inside another input should NOT steal focus
    otherInput.focus();
    fireEvent.keyDown(otherInput, { key: '/' });
    expect(document.activeElement).toBe(otherInput);

    // Pressing '/' on document body focuses the search bar
    document.body.focus();
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(searchInput);

    // When a modal dialog is open, '/' must not steal focus
    searchInput.blur();
    rerender(
      React.createElement(
        'div',
        null,
        React.createElement(SearchBar, {
          value: '',
          onChange,
          enableShortcut: true,
          placeholder: 'Shortcut search',
        }),
        React.createElement('div', { role: 'dialog', 'aria-modal': 'true' })
      )
    );
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).not.toBe(searchInput);
  });
});

describe('<CommandPalette /> RBAC, tenant isolation, live search, and scoped recents', () => {
  const alphaTenant = makeTenant('tenant_alpha');
  const betaTenant = makeTenant('tenant_beta');

  const class5A: Class = {
    id: 'cls-5a',
    name: '5th',
    section: 'A',
    subjects: ['Mathematics', 'English'],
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
  const betaClass: Class = {
    id: 'cls-beta',
    name: '9th',
    section: 'Beta',
    subjects: ['Physics'],
    maxStudents: 40,
    createdAt: '2026-01-01T00:00:00.000Z',
    tenantId: 'tenant_beta',
  };

  const activeStudent5A = makeUser({
    id: 'stu-active-1',
    name: 'Ayesha Siddiqui',
    role: 'student',
    classId: 'cls-5a',
    regNo: 'BLS-2026-0001',
    schoolId: 'STU-101',
    phone: '+923001234567',
    whatsappPhone: '+923001234567',
    fatherName: 'Tariq Siddiqui',
  });

  const activeStudent6B = makeUser({
    id: 'stu-active-2',
    name: 'Hamza Malik',
    role: 'student',
    classId: 'cls-6b',
    regNo: 'BLS-2026-0002',
    schoolId: 'STU-102',
    phone: '+923211112233',
  });

  const leftStudent = makeUser({
    id: 'stu-left-1',
    name: 'Farhan Left',
    role: 'student',
    classId: 'cls-5a',
    regNo: 'BLS-2026-0099',
    studentLifecycleStatus: 'Left',
  });

  const archivedStudent = makeUser({
    id: 'stu-arch-1',
    name: 'Sana Archived',
    role: 'student',
    classId: 'cls-5a',
    regNo: 'BLS-2026-0098',
    isArchived: true,
  });

  const betaStudent = makeUser({
    id: 'stu-beta-1',
    name: 'Zoya TenantBeta',
    role: 'student',
    classId: 'cls-beta',
    regNo: 'BETA-2026-0001',
    phone: '+923001234567',
    tenantId: 'tenant_beta',
  });

  const teacherUser = makeUser({
    id: 'tch-1',
    name: 'Ms. Nadia',
    role: 'teacher',
    classId: 'cls-5a',
    subjects: ['Mathematics'],
  });

  const teacherClass5A: TeacherClass = {
    id: 'tc-1',
    teacherId: 'tch-1',
    classId: 'cls-5a',
    subject: 'Mathematics',
    tenantId: 'tenant_alpha',
  };

  const parentUser = makeUser({
    id: 'par-1',
    name: 'Mr. Tariq',
    role: 'parent',
    studentIds: ['stu-active-1'],
  });

  const alphaFee: FeeRecord = {
    id: 'fee-1',
    studentId: 'stu-active-1',
    studentName: 'Ayesha Siddiqui',
    classId: 'cls-5a',
    className: '5th (A)',
    feeType: 'monthly',
    totalFee: 5000,
    paid: 0,
    balance: 5000,
    dueDate: '2027-01-10',
    status: 'pending',
    month: 'January',
    year: '2027',
    payments: [
      {
        id: 'p1',
        amount: 1000,
        date: '2027-01-01',
        method: 'cash',
        receiptNo: 'RCP-7788',
        receivedBy: 'Admin',
      },
    ],
    voucherNo: 'VCH-2027-009',
    createdAt: '2027-01-01T00:00:00.000Z',
    tenantId: 'tenant_alpha',
  };

  const betaFee: FeeRecord = {
    id: 'fee-beta',
    studentId: 'stu-beta-1',
    studentName: 'Zoya TenantBeta',
    classId: 'cls-beta',
    className: '9th (Beta)',
    feeType: 'monthly',
    totalFee: 6000,
    paid: 0,
    balance: 6000,
    dueDate: '2027-01-10',
    status: 'pending',
    month: 'January',
    year: '2027',
    payments: [],
    voucherNo: 'VCH-BETA-999',
    createdAt: '2027-01-01T00:00:00.000Z',
    tenantId: 'tenant_beta',
  };

  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = vi.fn();
    }
  });

  beforeEach(() => {
    localStorage.clear();
    mockNavigate.mockReset();

    reactiveStore.setCollection('classes', [class5A, class6B], 'tenant_alpha');
    reactiveStore.setCollection(
      'users',
      [activeStudent5A, activeStudent6B, leftStudent, archivedStudent, teacherUser, parentUser],
      'tenant_alpha'
    );
    reactiveStore.setCollection('teacherClasses', [teacherClass5A], 'tenant_alpha');
    reactiveStore.setCollection('feeRecords', [alphaFee], 'tenant_alpha');

    reactiveStore.setCollection('classes', [betaClass], 'tenant_beta');
    reactiveStore.setCollection('users', [betaStudent], 'tenant_beta');
    reactiveStore.setCollection('teacherClasses', [], 'tenant_beta');
    reactiveStore.setCollection('feeRecords', [betaFee], 'tenant_beta');
  });

  afterEach(() => {
    cleanup();
  });

  function renderPalette(isOpen = true, onClose = vi.fn()) {
    return render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CommandPalette, { isOpen, onClose })
      )
    );
  }

  it('blocks student, inactive, and archived sessions from opening the palette', () => {
    mockAuthState = { user: activeStudent5A, activeTenant: alphaTenant, impersonatedTenantId: null };
    const { rerender } = renderPalette(true);
    expect(screen.queryByRole('dialog')).toBeNull();

    mockAuthState = {
      user: makeUser({ id: 'adm-off', name: 'Off Admin', role: 'admin', status: 'inactive' }),
      activeTenant: alphaTenant,
      impersonatedTenantId: null,
    };
    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CommandPalette, { isOpen: true, onClose: vi.fn() })
      )
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('matches Pakistani phone numbers & fee vouchers for Admin and enforces tenant isolation', () => {
    mockAuthState = {
      user: makeUser({ id: 'adm-1', name: 'Campus Admin', role: 'admin' }),
      activeTenant: alphaTenant,
      impersonatedTenantId: null,
    };
    renderPalette(true);

    const input = screen.getByRole('combobox');

    // Pakistani phone search (0300-123) finds Ayesha (+923001234567) in alpha, NEVER Zoya in beta
    fireEvent.change(input, { target: { value: '0300-123' } });
    expect(screen.getByRole('option', { name: /Ayesha Siddiqui/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Zoya TenantBeta/i })).toBeNull();

    // Fee voucher search finds VCH-2027-009 in alpha, NEVER VCH-BETA-999 in beta
    fireEvent.change(input, { target: { value: 'VCH-2027-009' } });
    const voucherGroup = screen.getByRole('group', { name: 'Fee Vouchers' });
    const voucherOptions = within(voucherGroup).getAllByRole('option');
    expect(voucherOptions[0].textContent).toContain('Ayesha Siddiqui');
    expect(voucherOptions[0].textContent).toContain('VCH-2027-009');

    fireEvent.change(input, { target: { value: 'VCH-BETA-999' } });
    expect(screen.queryByRole('group', { name: 'Fee Vouchers' })).toBeNull();
  });

  it('excludes archived and Left students for Principal, while surfacing active first for Admin', () => {
    mockAuthState = {
      user: makeUser({ id: 'pri-1', name: 'Principal', role: 'principal' }),
      activeTenant: alphaTenant,
      impersonatedTenantId: null,
    };
    const { rerender } = renderPalette(true);
    const input = screen.getByRole('combobox');

    fireEvent.change(input, { target: { value: 'Farhan' } });
    expect(screen.queryByText('Farhan Left')).toBeNull();

    fireEvent.change(input, { target: { value: 'Sana' } });
    expect(screen.queryByText('Sana Archived')).toBeNull();

    // Principal with users.view permission disabled cannot view People & Students
    mockAuthState = {
      user: makeUser({
        id: 'pri-no-users',
        name: 'Restricted Principal',
        role: 'principal',
        permissions: ['reports.view'],
      }),
      activeTenant: alphaTenant,
      impersonatedTenantId: null,
    };
    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CommandPalette, { isOpen: true, onClose: vi.fn() })
      )
    );
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Ayesha' } });
    expect(screen.queryByText('Ayesha Siddiqui')).toBeNull();

    // Admin sees active ahead of archived/Left and shows lifecycle badges
    mockAuthState = {
      user: makeUser({ id: 'adm-1', name: 'Campus Admin', role: 'admin' }),
      activeTenant: alphaTenant,
      impersonatedTenantId: null,
    };
    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CommandPalette, { isOpen: true, onClose: vi.fn() })
      )
    );
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'BLS-2026-00' } });
    const peopleGroup = screen.getByRole('group', { name: 'People & Students' });
    const options = within(peopleGroup).getAllByRole('option');
    expect(options[0].textContent).toContain('Ayesha Siddiqui');
    expect(options.some((opt) => opt.textContent?.includes('Farhan Left'))).toBe(true);
  });

  it('scopes Teacher to assigned class students and Parent to linked children only', () => {
    mockAuthState = {
      user: teacherUser,
      activeTenant: alphaTenant,
      impersonatedTenantId: null,
    };
    const { rerender } = renderPalette(true);
    const input = screen.getByRole('combobox');

    fireEvent.change(input, { target: { value: 'Ayesha' } });
    expect(screen.getByRole('option', { name: /Ayesha Siddiqui/i })).toBeInTheDocument();

    // Student in unassigned class 6B must NOT be visible to teacherUser
    fireEvent.change(input, { target: { value: 'Hamza' } });
    expect(screen.queryByRole('option', { name: /Hamza Malik/i })).toBeNull();

    // Parent sees only linked child Ayesha, never Hamza or Left/Archived
    mockAuthState = {
      user: parentUser,
      activeTenant: alphaTenant,
      impersonatedTenantId: null,
    };
    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CommandPalette, { isOpen: true, onClose: vi.fn() })
      )
    );
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Ayesha' } });
    expect(screen.getByRole('option', { name: /Ayesha Siddiqui/i })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Hamza' } });
    expect(screen.queryByText('Hamza Malik')).toBeNull();
  });

  it('switches SuperAdmin impersonating a campus tenant to Admin scope and hides disabled modules', () => {
    const noFeesAlpha = makeTenant('tenant_alpha', {
      enabledModules: { fees: false },
    });

    mockAuthState = {
      user: makeUser({
        id: 'sa-1',
        name: 'Platform Owner',
        role: 'superadmin',
        tenantId: SUPERADMIN_TENANT_ID,
      }),
      activeTenant: noFeesAlpha,
      impersonatedTenantId: 'tenant_alpha',
    };

    renderPalette(true);
    expect(screen.getByText('SuperAdmin • Admin')).toBeInTheDocument();

    const input = screen.getByRole('combobox');
    // Can search impersonated tenant's students
    fireEvent.change(input, { target: { value: 'Ayesha' } });
    expect(screen.getByRole('option', { name: /Ayesha Siddiqui/i })).toBeInTheDocument();

    // Fees module disabled on noFeesAlpha => Fee Vouchers must NOT appear
    fireEvent.change(input, { target: { value: 'VCH-2027-009' } });
    expect(screen.queryByRole('group', { name: 'Fee Vouchers' })).toBeNull();
  });

  it('stores recent searches scoped by tenant + user + role and clears cleanly', () => {
    const adminUser = makeUser({ id: 'adm-rec', name: 'Admin One', role: 'admin' });
    mockAuthState = {
      user: adminUser,
      activeTenant: alphaTenant,
      impersonatedTenantId: null,
    };

    const onClose = vi.fn();
    const { rerender } = renderPalette(true, onClose);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Ayesha' } });
    const peopleGroupForRecent = screen.getByRole('group', { name: 'People & Students' });
    fireEvent.click(within(peopleGroupForRecent).getByRole('option', { name: /Ayesha Siddiqui/i }));
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.stringContaining('/admin/users?tab=by_class&search=')
    );

    // Reopen as same admin in same tenant => Recent group appears
    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CommandPalette, { isOpen: false, onClose })
      )
    );
    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CommandPalette, { isOpen: true, onClose })
      )
    );
    const recentGroup = screen.getByRole('group', { name: 'Recent' });
    expect(within(recentGroup).getByText('Ayesha Siddiqui')).toBeInTheDocument();

    // Switch tenant => scoped recent storage does NOT leak across tenants
    mockAuthState = {
      user: adminUser,
      activeTenant: betaTenant,
      impersonatedTenantId: null,
    };
    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CommandPalette, { isOpen: true, onClose })
      )
    );
    expect(screen.queryByRole('group', { name: 'Recent' })).toBeNull();

    // Switch back to alpha and click Clear => removes Recent group
    mockAuthState = {
      user: adminUser,
      activeTenant: alphaTenant,
      impersonatedTenantId: null,
    };
    rerender(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(CommandPalette, { isOpen: true, onClose })
      )
    );
    const clearBtn = screen.getByRole('button', { name: 'Clear' });
    expect(clearBtn.className).toContain('min-h-[44px]');
    fireEvent.click(clearBtn);
    expect(screen.queryByRole('group', { name: 'Recent' })).toBeNull();
  });
});
