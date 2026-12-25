import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { toast } from 'sonner';
import * as api from '@/lib/api';
import {
  createParentNotification,
  executeLocalWrite,
  getAllParentNotifications,
  markParentNotificationRead,
} from '@/lib/api';
import { AccountantReports } from '@/pages/accountant/AccountantReports';
import { reactiveStore } from '@/lib/reactiveStore';
import { setActiveTenantId } from '@/lib/saas/tenantManager';
import { buildSupabaseRow } from '@/lib/supabase/supabaseSync';
import { Class, FeeRecord, User } from '@/types';

const TEST_TENANT = 'bls-test-push-campus';

const mockAccountant: User = {
  id: 'acc-1',
  schoolId: 'ACC-01',
  name: 'Bilal Accountant',
  email: 'accountant@bls.edu.pk',
  role: 'accountant',
  phone: '03001112233',
  address: 'Esakhel',
  subjects: [],
  profilePic: '',
  status: 'active',
  tenantId: TEST_TENANT,
  createdAt: '2026-01-01T00:00:00Z',
};

const mockClasses: Class[] = [
  {
    id: 'cls-5a',
    name: 'Class 5',
    section: 'A',
    maxStudents: 40,
    defaultMonthlyFee: 3000,
    dueDayOfMonth: 8,
    defaultLateFine: 300,
    tenantId: TEST_TENANT,
    createdAt: '2026-01-01T00:00:00Z',
  },
];

const mockStudents: User[] = [
  {
    id: 'stu-linked',
    schoolId: 'STU-01',
    regNo: 'BLS-26-0001',
    name: 'Amina Bibi',
    fatherName: 'Saeed Khan',
    role: 'student',
    email: 'amina@bls.edu.pk',
    phone: '03001234567',
    whatsappPhone: '03001234567',
    address: 'Esakhel',
    classId: 'cls-5a',
    subjects: [],
    profilePic: '',
    status: 'active',
    tenantId: TEST_TENANT,
    createdAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'stu-no-parent',
    schoolId: 'STU-02',
    regNo: 'BLS-26-0002',
    name: 'Usman Tariq',
    fatherName: 'Tariq Mahmood',
    role: 'student',
    email: 'usman@bls.edu.pk',
    phone: '03111234567',
    address: 'Esakhel',
    classId: 'cls-5a',
    subjects: [],
    profilePic: '',
    status: 'active',
    tenantId: TEST_TENANT,
    createdAt: '2026-01-01T00:00:00Z',
  },
];

const mockParent: User = {
  id: 'par-1',
  schoolId: 'PAR-01',
  name: 'Saeed Khan',
  role: 'parent',
  email: 'saeed@bls.edu.pk',
  phone: '03001234567',
  address: 'Esakhel',
  studentIds: ['stu-linked'],
  subjects: [],
  profilePic: '',
  status: 'active',
  tenantId: TEST_TENANT,
  createdAt: '2026-01-01T00:00:00Z',
};

const mockFees: FeeRecord[] = [
  {
    id: 'fee-1',
    studentId: 'stu-linked',
    studentName: 'Amina Bibi',
    classId: 'cls-5a',
    className: 'Class 5 (A)',
    month: 'November',
    year: '2026',
    tuitionFee: 3000,
    totalFee: 3000,
    paid: 1000,
    balance: 2000.0000000002,
    status: 'partial',
    dueDate: '2026-11-08',
    payments: [],
    tenantId: TEST_TENANT,
    createdAt: '2026-11-01T00:00:00Z',
  },
  {
    id: 'fee-2',
    studentId: 'stu-no-parent',
    studentName: 'Usman Tariq',
    classId: 'cls-5a',
    className: 'Class 5 (A)',
    month: 'November',
    year: '2026',
    tuitionFee: 3000,
    totalFee: 3000,
    paid: 0,
    balance: 3000,
    status: 'overdue',
    dueDate: '2026-11-08',
    payments: [],
    tenantId: TEST_TENANT,
    createdAt: '2026-11-01T00:00:00Z',
  },
  {
    id: 'fee-orphan',
    studentId: 'users-1796340997801-811',
    studentName: 'Ali Hassan',
    classId: 'cls-5a',
    className: 'Class 5 (A)',
    month: 'November',
    year: '2026',
    tuitionFee: 2500,
    totalFee: 2500,
    paid: 0,
    balance: 2500,
    status: 'pending',
    dueDate: '2026-11-08',
    payments: [],
    tenantId: TEST_TENANT,
    createdAt: '2026-11-01T00:00:00Z',
  },
];

vi.mock('@/contexts/AuthContext/AuthContext', () => ({
  useAuth: () => ({
    user: mockAccountant,
    activeTenant: {
      id: TEST_TENANT,
      schoolName: 'BLS Test Push Campus',
      metadata: {
        financeLaunch: {
          launchStartDate: '2026-01-01',
          startMonth: 1,
          startYear: 2026,
        },
      },
    },
  }),
}));

vi.mock('@/lib/rustReports', () => ({
  fetchFinancialReportFromRust: vi.fn().mockResolvedValue({
    total_revenue: 1000,
    total_expected: 8500,
    total_pending: 7500,
    total_students: 3,
    pending_count: 3,
    paid_count: 0,
    collection_rate: 11.8,
    breakdown: [],
    generated_at: '2026-12-23T02:00:00Z',
  }),
  exportToCSV: vi.fn(),
}));

describe('Accountant batch app push reminders (RBAC + AccountantReports)', () => {
  beforeEach(() => {
    localStorage.clear();
    setActiveTenantId(TEST_TENANT);
    localStorage.setItem('bls_user', JSON.stringify(mockAccountant));
    reactiveStore.setCollection('classes', mockClasses, TEST_TENANT, false);
    reactiveStore.setCollection('users', [...mockStudents, mockParent, mockAccountant], TEST_TENANT, false);
    reactiveStore.setCollection('feeRecords', mockFees, TEST_TENANT, false);
    reactiveStore.setCollection('expenses', [], TEST_TENANT, false);
    reactiveStore.setCollection('parentNotifications', [], TEST_TENANT, false);
    vi.spyOn(toast, 'success').mockImplementation(() => '');
    vi.spyOn(toast, 'warning').mockImplementation(() => '');
    vi.spyOn(toast, 'error').mockImplementation(() => '');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('allows accountant to POST fee parentNotifications while blocking other types and PATCH/DELETE', async () => {
    const created = await createParentNotification({
      studentId: 'stu-linked',
      studentName: 'Amina Bibi',
      studentRegNo: 'BLS-26-0001',
      classId: 'cls-5a',
      className: 'Class 5 (A)',
      title: 'Fee Reminder: Outstanding Dues',
      message: 'Pending dues Rs. 2,000',
      type: 'fee',
      senderName: mockAccountant.name,
      senderRole: 'accountant',
      channel: 'push',
      isRead: false,
      createdAt: '2026-12-23T02:00:00Z',
    });

    expect(created.id).toBeTruthy();
    expect(created.type).toBe('fee');
    expect(created.channel).toBe('push');
    expect(created.tenantId).toBe(TEST_TENANT);

    // Verify Supabase row serialization matches live public.parent_notifications schema
    const sbRow = buildSupabaseRow('parentNotifications', created as unknown as Record<string, unknown>);
    expect(sbRow).toMatchObject({
      id: created.id,
      tenant_id: TEST_TENANT,
      student_id: 'stu-linked',
      student_name: 'Amina Bibi',
      student_reg_no: 'BLS-26-0001',
      class_id: 'cls-5a',
      title: 'Fee Reminder: Outstanding Dues',
      message: 'Pending dues Rs. 2,000',
      type: 'fee',
      sender_name: mockAccountant.name,
      sender_role: 'accountant',
      channel: 'push',
      is_read: false,
    });
    expect(sbRow.data).toMatchObject({ className: 'Class 5 (A)' });

    // Non-fee types must remain denied for accountants
    for (const deniedType of ['absent', 'homework', 'result', 'general'] as const) {
      await expect(
        createParentNotification({
          studentId: 'stu-linked',
          studentName: 'Amina Bibi',
          classId: 'cls-5a',
          title: 'Unauthorized',
          message: 'Should fail',
          type: deniedType,
          senderName: mockAccountant.name,
          senderRole: 'accountant',
          channel: 'push',
          isRead: false,
          createdAt: '2026-12-23T02:00:00Z',
        })
      ).rejects.toThrow(/Access denied: accountant accounts cannot mutate parentNotifications/i);
    }

    // PATCH and DELETE remain denied for accountants
    await expect(markParentNotificationRead(created.id)).rejects.toThrow(/Access denied/i);
    expect(() =>
      executeLocalWrite('parentNotifications', 'DELETE', undefined, created.id)
    ).toThrow(/Access denied/i);

    // Parent and student remain denied for POST even for type='fee'
    for (const deniedRole of ['parent', 'student'] as const) {
      localStorage.setItem(
        'bls_user',
        JSON.stringify({ ...mockParent, role: deniedRole })
      );
      await expect(
        createParentNotification({
          studentId: 'stu-linked',
          studentName: 'Amina Bibi',
          classId: 'cls-5a',
          title: 'Fee',
          message: 'Nope',
          type: 'fee',
          senderName: 'Test',
          senderRole: deniedRole,
          channel: 'push',
          isRead: false,
          createdAt: '2026-12-23T02:00:00Z',
        })
      ).rejects.toThrow(/Access denied/i);
    }
  });

  it('queues batch reminders from AccountantReports including orphan students and clears selection', async () => {
    render(
      <MemoryRouter>
        <AccountantReports />
      </MemoryRouter>
    );

    // Starts collapsed as a dropdown; expand it first
    const toggleBtn = await screen.findByRole('button', { name: /Defaulters Master List/i });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');

    // Wait for defaulters to render
    await screen.findByLabelText('Select all visible defaulters');

    // Select all visible defaulters (linked student, unlinked student, orphan student)
    fireEvent.click(screen.getByLabelText('Select all visible defaulters'));
    expect(screen.getByText('3 Selected')).toBeInTheDocument();

    const queueBtn = screen.getByRole('button', { name: /Queue Batch App Push Reminder/i });
    fireEvent.click(queueBtn);

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        'Queued batch App Push reminder for 3 defaulter(s).',
        expect.objectContaining({
          description: expect.stringMatching(/1 missing student profile.*2 without linked parent app account/i),
        })
      );
    });

    // Selection cleared on full success
    await waitFor(() => {
      expect(screen.queryByText('3 Selected')).not.toBeInTheDocument();
    });

    const allNotifs = await getAllParentNotifications();
    expect(allNotifs).toHaveLength(3);

    const linkedNotif = allNotifs.find((n) => n.studentId === 'stu-linked');
    expect(linkedNotif?.type).toBe('fee');
    expect(linkedNotif?.channel).toBe('push');
    expect(linkedNotif?.message).toContain('Rs. 2,000');
    expect(linkedNotif?.message).not.toContain('2,000.00');
    expect(linkedNotif?.isRead).toBe(false);

    const orphanNotif = allNotifs.find((n) => n.studentId === 'users-1796340997801-811');
    expect(orphanNotif).toBeDefined();
    expect(orphanNotif?.studentName).toBe('Ali Hassan');
    expect(orphanNotif?.studentRegNo).toBeUndefined();
    expect(orphanNotif?.message).toContain('Rs. 2,500');
  }, 15000);

  it('handles partial failure cleanly by surfacing error details and keeping only failed students selected', async () => {
    const origCreate = api.createParentNotification;
    const spy = vi.spyOn(api, 'createParentNotification').mockImplementation(async (data) => {
      if (data.studentId === 'stu-no-parent') {
        throw new Error('Network quota exceeded for student');
      }
      return origCreate(data);
    });

    render(
      <MemoryRouter>
        <AccountantReports />
      </MemoryRouter>
    );

    const toggleBtn = await screen.findByRole('button', { name: /Defaulters Master List/i });
    fireEvent.click(toggleBtn);
    await screen.findByLabelText('Select all visible defaulters');
    fireEvent.click(screen.getByLabelText('Select all visible defaulters'));
    fireEvent.click(screen.getByRole('button', { name: /Queue Batch App Push Reminder/i }));

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith(
        'Queued 2 of 3 reminder(s); 1 failed.',
        expect.objectContaining({
          description: expect.stringContaining('Network quota exceeded for student'),
        })
      );
    });

    // Only the failed student remains selected
    await waitFor(() => {
      expect(screen.getByText('1 Selected')).toBeInTheDocument();
    });

    spy.mockRestore();
  });

  it('surfaces real error message when all reminders fail and retains selection for retry', async () => {
    const spy = vi.spyOn(api, 'createParentNotification').mockRejectedValue(
      new Error('Access denied: simulated permission error')
    );

    render(
      <MemoryRouter>
        <AccountantReports />
      </MemoryRouter>
    );

    const toggleBtn = await screen.findByRole('button', { name: /Defaulters Master List/i });
    fireEvent.click(toggleBtn);
    await screen.findByLabelText('Select all visible defaulters');
    fireEvent.click(screen.getByLabelText('Select all visible defaulters'));
    fireEvent.click(screen.getByRole('button', { name: /Queue Batch App Push Reminder/i }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Failed to queue batch app push reminders: Access denied: simulated permission error'
      );
    });

    expect(screen.getByText('3 Selected')).toBeInTheDocument();
    spy.mockRestore();
  }, 15000);
});
