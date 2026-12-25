import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  applyDeltaToList,
  dispatchResourceDelta,
  EVENTS,
  hasCollectionChanged,
  RESOURCE_DELTA_EVENT_PREFIX,
  type ResourceDeltaPayload,
} from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';
import { AccountantStudentLedger } from '@/pages/accountant/AccountantStudentLedger';
import { DEFAULT_TENANT_ID, setActiveTenantId } from '@/lib/saas/tenantManager';
import * as apiModule from '@/lib/api';
import type { Class, FeeRecord, User } from '@/types';

const mockAccountant: User = {
  id: 'usr-acc-1',
  name: 'Campus Accountant',
  schoolId: 'ACC001',
  role: 'accountant',
  password: '',
  email: 'accounts@bls.edu.pk',
  phone: '+923001112233',
  address: 'Esakhel',
  classId: '',
  subjects: [],
  profilePic: '',
  status: 'active',
  tenantId: DEFAULT_TENANT_ID,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const mockActiveTenant = {
  id: DEFAULT_TENANT_ID,
  schoolName: 'BLS Esakhel Campus',
  metadata: {
    financeLaunch: {
      launchStartDate: '2026-01-01',
      startMonth: 1,
      startYear: 2026,
      annualCharges: { enabled: false, collectionMonth: null, collectionYear: 2026 },
      otherCharges: { enabled: false, collectionMonth: null, collectionYear: 2026, label: 'Other Charges' },
    },
  },
};

vi.mock('@/contexts/AuthContext/AuthContext', () => ({
  useAuth: () => ({
    user: mockAccountant,
    activeTenant: mockActiveTenant,
    isAuthenticated: true,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('@/components/FeeVoucherModal', () => ({
  FeeVoucherModal: () => null,
}));

function makeStudent(overrides: Partial<User> = {}): User {
  return {
    id: 'stu-target-1',
    name: 'Zainab Bibi',
    schoolId: 'STU001',
    regNo: 'REG-2026-001',
    role: 'student',
    password: '',
    email: '',
    phone: '+923001234567',
    fatherName: 'Muhammad Ali',
    address: 'Esakhel',
    classId: 'cls-5a',
    subjects: [],
    profilePic: '',
    status: 'active',
    isArchived: false,
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeClass(overrides: Partial<Class> = {}): Class {
  return {
    id: 'cls-5a',
    name: '5th',
    section: 'A',
    maxStudents: 30,
    defaultMonthlyFee: 2500,
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeFee(overrides: Partial<FeeRecord> = {}): FeeRecord {
  return {
    id: 'fee-1',
    studentId: 'stu-target-1',
    studentName: 'Zainab Bibi',
    classId: 'cls-5a',
    className: '5th (A)',
    month: 'December',
    year: '2026',
    tuitionFee: 2500,
    annualCharges: 0,
    otherCharges: 0,
    discount: 0,
    fine: 0,
    totalFee: 2500,
    paid: 0,
    balance: 2500,
    status: 'pending',
    dueDate: '2026-12-08',
    voucherNo: 'VCH-2026-0001',
    payments: [],
    isDeleted: false,
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('hasCollectionChanged', () => {
  it('returns false on identical cloned arrays (entity & plain records)', () => {
    const prevEntities = [
      makeFee({ id: 'fee-1', updatedAt: '2026-12-01T00:00:00.000Z' }),
      makeFee({ id: 'fee-2', updatedAt: '2026-12-02T00:00:00.000Z' }),
    ];
    const clonedEntities = prevEntities.map((row) => ({ ...row }));
    expect(hasCollectionChanged(prevEntities, clonedEntities)).toBe(false);

    const prevPlain = [{ code: 'A', count: 10 }, { code: 'B', count: 20 }];
    const clonedPlain = prevPlain.map((row) => ({ ...row }));
    expect(hasCollectionChanged(prevPlain, clonedPlain)).toBe(false);
  });

  it('returns true on field update, addition, or deletion', () => {
    const base = [
      makeFee({ id: 'fee-1', status: 'pending', paid: 0, balance: 2500 }),
      makeFee({ id: 'fee-2', status: 'paid', paid: 2500, balance: 0 }),
    ];

    const updated = [
      { ...base[0], status: 'paid' as const, paid: 2500, balance: 0 },
      { ...base[1] },
    ];
    expect(hasCollectionChanged(base, updated)).toBe(true);

    const added = [...base, makeFee({ id: 'fee-3' })];
    expect(hasCollectionChanged(base, added)).toBe(true);

    const deleted = [base[0]];
    expect(hasCollectionChanged(base, deleted)).toBe(true);
  });
});

describe('applyDeltaToList', () => {
  it('INSERT prepends new rows by default without duplicating existing IDs', () => {
    const row1 = makeFee({ id: 'fee-1' });
    const row2 = makeFee({ id: 'fee-2' });
    const row3 = makeFee({ id: 'fee-3' });
    const initial = [row1, row2];

    const inserted = applyDeltaToList(initial, {
      resource: 'feeRecords',
      mutationType: 'INSERT',
      id: 'fee-3',
      item: row3,
      tenantId: DEFAULT_TENANT_ID,
    });
    expect(inserted.length).toBe(3);
    expect(inserted[0]).toBe(row3);
    expect(inserted[1]).toBe(row1);
    expect(inserted[2]).toBe(row2);

    // Duplicate INSERT updates in-place instead of appending a second copy
    const updatedRow1 = makeFee({ id: 'fee-1', status: 'paid', paid: 2500, balance: 0 });
    const deduped = applyDeltaToList(inserted, {
      resource: 'feeRecords',
      mutationType: 'INSERT',
      id: 'fee-1',
      item: updatedRow1,
      tenantId: DEFAULT_TENANT_ID,
    });
    expect(deduped.length).toBe(3);
    expect(deduped[1]).toBe(updatedRow1);
    expect(deduped[0]).toBe(row3);
    expect(deduped[2]).toBe(row2);
  });

  it('UPDATE replaces ONLY the matching index and keeps exact object refs for unchanged rows', () => {
    const r1 = makeFee({ id: 'fee-1', status: 'pending' });
    const r2 = makeFee({ id: 'fee-2', status: 'pending' });
    const r3 = makeFee({ id: 'fee-3', status: 'paid' });
    const prev = [r1, r2, r3];

    const r2Updated = makeFee({ id: 'fee-2', status: 'paid', paid: 2500, balance: 0 });
    const next = applyDeltaToList(prev, {
      resource: 'feeRecords',
      mutationType: 'UPDATE',
      id: 'fee-2',
      item: r2Updated,
      tenantId: DEFAULT_TENANT_ID,
    });

    expect(next).not.toBe(prev);
    expect(next[0]).toBe(r1);
    expect(next[1]).toBe(r2Updated);
    expect(next[2]).toBe(r3);
  });

  it('DELETE removes only target ID and returns the exact same array ref when missing', () => {
    const r1 = makeFee({ id: 'fee-1' });
    const r2 = makeFee({ id: 'fee-2' });
    const r3 = makeFee({ id: 'fee-3' });
    const prev = [r1, r2, r3];

    const sameRef = applyDeltaToList(prev, {
      resource: 'feeRecords',
      mutationType: 'DELETE',
      id: 'non-existent',
      tenantId: DEFAULT_TENANT_ID,
    });
    expect(sameRef).toBe(prev);

    const afterDelete = applyDeltaToList(prev, {
      resource: 'feeRecords',
      mutationType: 'DELETE',
      id: 'fee-2',
      tenantId: DEFAULT_TENANT_ID,
    });
    expect(afterDelete.length).toBe(2);
    expect(afterDelete[0]).toBe(r1);
    expect(afterDelete[1]).toBe(r3);
  });
});

describe('reactiveStore surgical sync signals', () => {
  beforeEach(() => {
    localStorage.clear();
    setActiveTenantId(DEFAULT_TENANT_ID);
  });

  it('setCollection with identical cloned data returns false and emits no spurious window events', () => {
    const initial = [
      makeFee({ id: 'fee-rs-1', updatedAt: '2026-12-01T00:00:00.000Z' }),
      makeFee({ id: 'fee-rs-2', updatedAt: '2026-12-02T00:00:00.000Z' }),
    ];
    reactiveStore.setCollection('feeRecords', initial, DEFAULT_TENANT_ID);

    const feeEventSpy = vi.fn();
    const deltaEventSpy = vi.fn();
    window.addEventListener(EVENTS.FEE_CHANGE, feeEventSpy);
    window.addEventListener(`${RESOURCE_DELTA_EVENT_PREFIX}feeRecords`, deltaEventSpy);

    try {
      const changedSame = reactiveStore.setCollection(
        'feeRecords',
        initial.map((r) => ({ ...r })),
        DEFAULT_TENANT_ID
      );
      expect(changedSame).toBe(false);
      expect(feeEventSpy).not.toHaveBeenCalled();
      expect(deltaEventSpy).not.toHaveBeenCalled();

      const changedReal = reactiveStore.setCollection(
        'feeRecords',
        [{ ...initial[0], status: 'paid', paid: 2500, balance: 0 }, { ...initial[1] }],
        DEFAULT_TENANT_ID
      );
      expect(changedReal).toBe(true);
    } finally {
      window.removeEventListener(EVENTS.FEE_CHANGE, feeEventSpy);
      window.removeEventListener(`${RESOURCE_DELTA_EVENT_PREFIX}feeRecords`, deltaEventSpy);
    }
  });

  it('applyIncomingDelta emits exact typed ResourceDeltaPayload and blocks cross-tenant deltas', () => {
    const seedFee = makeFee({
      id: 'fee-delta-1',
      status: 'pending',
      paid: 0,
      balance: 2500,
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    reactiveStore.setCollection('feeRecords', [seedFee], DEFAULT_TENANT_ID);

    const receivedDeltas: ResourceDeltaPayload<FeeRecord>[] = [];
    const onDelta = (e: Event) => {
      receivedDeltas.push((e as CustomEvent<ResourceDeltaPayload<FeeRecord>>).detail);
    };
    window.addEventListener(`${RESOURCE_DELTA_EVENT_PREFIX}feeRecords`, onDelta);

    try {
      // Cross-tenant delta must be dropped completely
      reactiveStore.applyIncomingDelta(
        {
          id: 'evt-cross-tenant',
          resource: 'feeRecords',
          mutationType: 'UPDATE',
          item: makeFee({
            id: 'fee-delta-1',
            tenantId: 'other-school-tenant',
            status: 'paid',
            paid: 2500,
            balance: 0,
            updatedAt: '2026-12-05T00:00:00.000Z',
          }),
          tenantId: 'other-school-tenant',
          lamportClock: 50,
          deviceId: 'remote-device-b',
          timestamp: '2026-12-05T00:00:00.000Z',
        },
        false
      );
      expect(receivedDeltas).toHaveLength(0);

      // Same-tenant remote update must emit typed ResourceDeltaPayload
      const updatedItem = makeFee({
        id: 'fee-delta-1',
        status: 'paid',
        paid: 2500,
        balance: 0,
        updatedAt: '2026-12-06T00:00:00.000Z',
      });
      reactiveStore.applyIncomingDelta(
        {
          id: 'evt-same-tenant',
          resource: 'feeRecords',
          mutationType: 'UPDATE',
          item: updatedItem,
          tenantId: DEFAULT_TENANT_ID,
          lamportClock: 60,
          deviceId: 'remote-device-b',
          timestamp: '2026-12-06T00:00:00.000Z',
        },
        false
      );

      expect(receivedDeltas).toHaveLength(1);
      expect(receivedDeltas[0]).toMatchObject({
        resource: 'feeRecords',
        mutationType: 'UPDATE',
        id: 'fee-delta-1',
        tenantId: DEFAULT_TENANT_ID,
      });
      expect(receivedDeltas[0].item?.status).toBe('paid');
      expect(receivedDeltas[0].item?.balance).toBe(0);
    } finally {
      window.removeEventListener(`${RESOURCE_DELTA_EVENT_PREFIX}feeRecords`, onDelta);
    }
  });
});

describe('AccountantStudentLedger surgical delta patching', () => {
  beforeEach(() => {
    localStorage.clear();
    setActiveTenantId(DEFAULT_TENANT_ID);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('ignores feeRecords delta for another student and patches matching student fee row in-place with zero refetch', async () => {
    const targetStudent = makeStudent({ id: 'stu-target-1', name: 'Zainab Bibi' });
    const otherStudent = makeStudent({ id: 'stu-other-2', name: 'Hamza Khan', schoolId: 'STU002' });
    const cls = makeClass({ id: 'cls-5a', name: '5th', section: 'A' });
    const pendingFee = makeFee({
      id: 'fee-zainab-dec',
      studentId: 'stu-target-1',
      month: 'December',
      year: '2026',
      totalFee: 2500,
      paid: 0,
      balance: 2500,
      status: 'pending',
    });

    const getAllUsersSpy = vi
      .spyOn(apiModule, 'getAllUsers')
      .mockResolvedValue([targetStudent, otherStudent]);
    const getAllClassesSpy = vi.spyOn(apiModule, 'getAllClasses').mockResolvedValue([cls]);
    const getAllFeesSpy = vi
      .spyOn(apiModule, 'getAllFeeRecordsWithDeleted')
      .mockResolvedValue([pendingFee]);

    render(
      <MemoryRouter initialEntries={['/accountant/students/stu-target-1/ledger']}>
        <Routes>
          <Route
            path="/accountant/students/:studentId/ledger"
            element={<AccountantStudentLedger />}
          />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Zainab Bibi')).toBeInTheDocument();
      expect(screen.getByText('VCH-2026-0001')).toBeInTheDocument();
    });

    expect(getAllUsersSpy).toHaveBeenCalledTimes(1);
    expect(getAllClassesSpy).toHaveBeenCalledTimes(1);
    expect(getAllFeesSpy).toHaveBeenCalledTimes(1);

    // 1. Unrelated student's fee delta MUST be ignored (no row added, zero refetch)
    act(() => {
      dispatchResourceDelta<FeeRecord>({
        resource: 'feeRecords',
        mutationType: 'INSERT',
        id: 'fee-hamza-dec',
        tenantId: DEFAULT_TENANT_ID,
        item: makeFee({
          id: 'fee-hamza-dec',
          studentId: 'stu-other-2',
          studentName: 'Hamza Khan',
          voucherNo: 'VCH-OTHER-9999',
          totalFee: 9999,
          balance: 9999,
          status: 'pending',
        }),
      });
    });

    expect(screen.queryByText('VCH-OTHER-9999')).not.toBeInTheDocument();
    expect(getAllUsersSpy).toHaveBeenCalledTimes(1);
    expect(getAllFeesSpy).toHaveBeenCalledTimes(1);

    // 2. Unrelated student's user update MUST be ignored
    act(() => {
      dispatchResourceDelta<User>({
        resource: 'users',
        mutationType: 'UPDATE',
        id: 'stu-other-2',
        tenantId: DEFAULT_TENANT_ID,
        item: { ...otherStudent, name: 'Hamza Renamed' },
      });
    });
    expect(screen.getByText('Zainab Bibi')).toBeInTheDocument();
    expect(screen.queryByText('Hamza Renamed')).not.toBeInTheDocument();
    expect(getAllUsersSpy).toHaveBeenCalledTimes(1);

    // 3. Matching student's fee UPDATE delta MUST patch in-place instantaneously (zero refetch!)
    act(() => {
      dispatchResourceDelta<FeeRecord>({
        resource: 'feeRecords',
        mutationType: 'UPDATE',
        id: 'fee-zainab-dec',
        tenantId: DEFAULT_TENANT_ID,
        item: {
          ...pendingFee,
          paid: 2500,
          balance: 0,
          status: 'paid',
          payments: [
            {
              id: 'pay-1',
              receiptNo: 'RCPT-7777',
              amount: 2500,
              date: '2026-12-10',
              method: 'cash',
              receivedBy: 'Campus Accountant',
            },
          ],
          updatedAt: '2026-12-10T10:00:00.000Z',
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByText('RCPT-7777')).toBeInTheDocument();
      expect(screen.getAllByText('paid').length).toBeGreaterThanOrEqual(1);
    });
    expect(getAllUsersSpy).toHaveBeenCalledTimes(1);
    expect(getAllClassesSpy).toHaveBeenCalledTimes(1);
    expect(getAllFeesSpy).toHaveBeenCalledTimes(1);

    // 4. Matching student's fee soft-delete (isDeleted: true) MUST remove row immediately
    act(() => {
      dispatchResourceDelta<FeeRecord>({
        resource: 'feeRecords',
        mutationType: 'UPDATE',
        id: 'fee-zainab-dec',
        tenantId: DEFAULT_TENANT_ID,
        item: {
          ...pendingFee,
          isDeleted: true,
          updatedAt: '2026-12-11T10:00:00.000Z',
        },
      });
    });

    await waitFor(() => {
      expect(screen.queryByText('VCH-2026-0001')).not.toBeInTheDocument();
    });
    expect(getAllFeesSpy).toHaveBeenCalledTimes(1);

    // 5. Tenant runtime reset falls back to a clean reload
    act(() => {
      window.dispatchEvent(
        new CustomEvent('bls-tenant-runtime-reset', { detail: { tenantId: DEFAULT_TENANT_ID } })
      );
    });
    await waitFor(() => {
      expect(getAllUsersSpy).toHaveBeenCalledTimes(2);
      expect(getAllFeesSpy).toHaveBeenCalledTimes(2);
    });
  });
});
