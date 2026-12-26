import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WhatsAppBulkBroadcast } from '@/components/admin/WhatsAppBulkBroadcast';
import * as whatsappModule from '@/lib/whatsapp';
import type { Class, User } from '@/types';

vi.mock('@/contexts/AuthContext/AuthContext', () => ({
  useAuth: () => ({
    activeTenant: {
      id: 'bls-esakhel-main',
      schoolName: 'BLS Essakhel',
    },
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

const classes: Class[] = [
  {
    id: 'cls-5',
    name: '5th',
    section: 'A',
    maxStudents: 35,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

function makeUser(overrides: Partial<User>): User {
  return {
    id: 'u-1',
    name: 'Ali',
    schoolId: 'STU001',
    role: 'student',
    password: '',
    email: '',
    phone: '',
    address: '',
    classId: 'cls-5',
    subjects: [],
    profilePic: '',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('WhatsAppBulkBroadcast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('falls back from invalid whatsappPhone to valid phone, dedupes siblings, and counts skipped invalid records', () => {
    const students: User[] = [
      makeUser({
        id: 's1',
        name: 'Amina',
        fatherName: 'Tariq Mahmood',
        whatsappPhone: '123',
        phone: '0300-1234567',
      }),
      makeUser({
        id: 's2',
        name: 'Bilal',
        fatherName: 'Tariq Mahmood',
        whatsappPhone: '+92 300 1234567',
        phone: '',
      }),
      makeUser({
        id: 's3',
        name: 'Invalid Child',
        fatherName: 'No Phone',
        whatsappPhone: '0300',
        phone: '99',
      }),
    ];

    render(
      <WhatsAppBulkBroadcast students={students} allUsers={students} classes={classes} />
    );

    expect(screen.getByText(/1 Ready/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Tariq Mahmood/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Amina, Bilal/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/skipped because no valid 10–15 digit/i)).toBeInTheDocument();
  });

  it('blocks launching while unedited default placeholder text remains', () => {
    const openSpy = vi.spyOn(whatsappModule, 'openWhatsApp');
    const students: User[] = [
      makeUser({ id: 's1', name: 'Sara', fatherName: 'Imran', phone: '03001112233' }),
    ];

    render(
      <WhatsAppBulkBroadcast students={students} allUsers={students} classes={classes} />
    );

    fireEvent.click(screen.getByRole('button', { name: /Open Next/i }));
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('marks Retry/Blocked on launch failure and Opened only when openWhatsApp succeeds', async () => {
    const openSpy = vi
      .spyOn(whatsappModule, 'openWhatsApp')
      .mockResolvedValueOnce({
        opened: false,
        method: 'clipboard-fallback',
        url: 'https://web.whatsapp.com/send?phone=923001112233',
        platform: 'desktop-web',
        phoneDigits: '923001112233',
        copiedFallback: true,
        reason: 'popup_blocked',
      })
      .mockResolvedValueOnce({
        opened: true,
        method: 'window-open',
        url: 'https://web.whatsapp.com/send?phone=923001112233',
        platform: 'desktop-web',
        phoneDigits: '923001112233',
        copiedFallback: false,
      });

    const students: User[] = [
      makeUser({ id: 's1', name: 'Sara', fatherName: 'Imran', phone: '03001112233' }),
    ];

    render(
      <WhatsAppBulkBroadcast students={students} allUsers={students} classes={classes} />
    );

    fireEvent.click(screen.getByRole('button', { name: /PTM Notice/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open Next/i }));

    await waitFor(() => {
      expect(screen.getByText(/1 Blocked/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Opened$/i })).toBeInTheDocument();
      expect(screen.queryByText(/1 Blocked/i)).not.toBeInTheDocument();
    });

    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(openSpy.mock.calls[0][0].message).toContain('BLS Essakhel');
    expect(openSpy.mock.calls[0][0].message).toContain('Sara');
  });

  it('does not double-count a junk-number student and their linked junk-number parent (BUG-012)', () => {
    const junkStudent = makeUser({
      id: 's-junk',
      name: 'Junk Child',
      fatherName: 'Junk Parent',
      whatsappPhone: 'abc',
      phone: '123',
    });
    const linkedJunkParent = makeUser({
      id: 'p-junk',
      name: 'Junk Parent',
      role: 'parent',
      schoolId: 'PAR001',
      studentIds: ['s-junk'],
      whatsappPhone: 'xyz',
      phone: '45',
    });

    const { rerender } = render(
      <WhatsAppBulkBroadcast
        students={[junkStudent]}
        allUsers={[junkStudent, linkedJunkParent]}
        classes={classes}
      />
    );

    const warning = screen.getByText(/skipped because no valid 10–15 digit/i);
    expect(warning.textContent).toMatch(/^1\s+unique family\/record skipped/i);
    expect(warning.textContent).not.toMatch(/^2\s+/);

    // An independent unlinked junk parent should still be counted separately
    const unlinkedJunkParent = makeUser({
      id: 'p-unlinked',
      name: 'Other Parent',
      role: 'parent',
      schoolId: 'PAR002',
      studentIds: [],
      whatsappPhone: '000',
      phone: '',
    });
    rerender(
      <WhatsAppBulkBroadcast
        students={[junkStudent]}
        allUsers={[junkStudent, linkedJunkParent, unlinkedJunkParent]}
        classes={classes}
      />
    );
    expect(
      screen.getByText(/skipped because no valid 10–15 digit/i).textContent
    ).toMatch(/^2\s+unique family\/records skipped/i);
  });

  it('uses >=44px mobile touch targets for template chips, search input, and recipient action buttons (BUG-014)', () => {
    const students: User[] = [
      makeUser({ id: 's1', name: 'Sara', fatherName: 'Imran', phone: '03001112233' }),
    ];

    render(
      <WhatsAppBulkBroadcast students={students} allUsers={students} classes={classes} />
    );

    expect(screen.getByRole('button', { name: /PTM Notice/i }).className).toContain('min-h-[44px]');
    expect(screen.getByPlaceholderText(/Search parent, child, phone/i).className).toContain('min-h-[44px]');
    expect(screen.getByRole('button', { name: /^Send$/i }).className).toContain('min-h-[44px]');
  });

  it('rebuilds recipients strictly from latest phone fields and never retains stale valid numbers (WA-04)', () => {
    const initialStudent = makeUser({
      id: 's-scholar',
      name: 'Scholar Child',
      fatherName: 'Scholar Father',
      phone: '+923009998888',
      whatsappPhone: '+923009998888',
    });
    const initialParent = makeUser({
      id: 'p-scholar',
      name: 'Scholar Father',
      role: 'parent',
      schoolId: 'PAR-SCHOLAR',
      studentIds: ['s-scholar'],
      phone: '+923009998888',
      whatsappPhone: '+923009998888',
    });

    const { rerender } = render(
      <WhatsAppBulkBroadcast
        students={[initialStudent]}
        allUsers={[initialStudent, initialParent]}
        classes={classes}
      />
    );

    expect(screen.getByText(/1 Ready/i)).toBeInTheDocument();
    expect(screen.getAllByText(/\+923009998888/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('button', { name: /^Send$/i })).not.toBeDisabled();

    // Update both student & linked parent phone fields to junk (even if `students` prop is stale or duplicate ID exists in `allUsers`)
    const junkStudent = { ...initialStudent, phone: '123', whatsappPhone: '99' };
    const junkParent = { ...initialParent, phone: '88', whatsappPhone: '77' };

    rerender(
      <WhatsAppBulkBroadcast
        students={[initialStudent]}
        allUsers={[initialStudent, initialParent, junkStudent, junkParent]}
        classes={classes}
      />
    );

    expect(screen.getByText(/0 Ready/i)).toBeInTheDocument();
    expect(screen.queryByText(/\+923009998888/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Send$/i })).not.toBeInTheDocument();
    expect(screen.getByText(/skipped because no valid 10–15 digit/i).textContent).toMatch(
      /^1\s+unique family\/record skipped/i
    );
  });
});
