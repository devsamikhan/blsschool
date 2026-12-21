import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { UserWelcomeSlipModal } from '@/components/admin/UserWelcomeSlipModal';
import { updateUserWithRelations } from '@/lib/DataManager';
import { updateUser } from '@/lib/api';
import { buildSupabaseRow, entityFromSupabaseRow } from '@/lib/supabase/supabaseSync';
import { reactiveStore } from '@/lib/reactiveStore';
import { DEFAULT_TENANT_ID, setActiveTenantId } from '@/lib/saas/tenantManager';
import type { User } from '@/types';

const mockPrintHtmlContentSafely = vi.fn(() => ({ ok: true, method: 'iframe' }));
const mockToastError = vi.fn();
const mockToastInfo = vi.fn();

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: (...args: unknown[]) => mockToastError(...args),
    info: (...args: unknown[]) => mockToastInfo(...args),
    warning: vi.fn(),
  },
}));

vi.mock('@/lib/pdf/printBridge', () => ({
  printHtmlContentSafely: (html: string, opts: unknown) =>
    mockPrintHtmlContentSafely(html, opts),
}));

vi.mock('@/lib/pdf/pythonPrintClient', async () => {
  const actual = await vi.importActual<typeof import('@/lib/pdf/pythonPrintClient')>(
    '@/lib/pdf/pythonPrintClient'
  );
  return {
    ...actual,
    resolveCurrentPrintActor: () => ({
      name: 'Root Admin',
      role: 'admin',
      roleLabel: 'School Admin',
      schoolId: 'ADM001',
    }),
  };
});

function makeTeacher(): User {
  return {
    id: 'tch-002',
    name: 'Abdul Hadi',
    schoolId: 'TCH002',
    role: 'teacher',
    password: '',
    email: 'abdulhadi@bls.edu.pk',
    phone: '+923006599206',
    whatsappPhone: '+923006599206',
    address: 'Esakhel',
    classId: '',
    subjects: ['Mathematics'],
    profilePic: '',
    status: 'active',
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeStudent(overrides: Partial<User> = {}): User {
  return {
    id: 'stu-101',
    name: 'Zainab Bibi',
    schoolId: 'STU101',
    regNo: '2026-5A-101',
    role: 'student',
    password: '',
    pin: '4829',
    pinHash: 'pbkdf2$100000$abcd$efgh',
    email: '',
    phone: '+923001112233',
    whatsappPhone: '+923001112233',
    address: 'Esakhel',
    classId: 'cls-5a',
    subjects: [],
    profilePic: '',
    status: 'active',
    tenantId: DEFAULT_TENANT_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    documents: {
      schoolCertAttached: false,
      formBAttached: false,
      fatherCnicAttached: false,
      picsAttached: false,
    },
    ...overrides,
  };
}

describe('Official Access Pass & Login Slip (QR-Free Executive Redesign)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setActiveTenantId(DEFAULT_TENANT_ID);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders executive Access Pass without any QR code or Scan in App block', () => {
    const teacher = makeTeacher();
    const { container } = render(
      <UserWelcomeSlipModal
        isOpen={true}
        onClose={() => {}}
        user={teacher}
        tokenBundle="BLS|TCH002|welcome123"
        password="welcome123"
        schoolName="BLS Essakhel"
      />
    );

    expect(screen.getByText('Official Access Pass & Login Slip')).toBeInTheDocument();
    expect(screen.getByText('BLS Essakhel')).toBeInTheDocument();
    expect(screen.getByText('Abdul Hadi')).toBeInTheDocument();
    expect(screen.getByText('TCH002')).toBeInTheDocument();
    expect(screen.getByText('welcome123')).toBeInTheDocument();
    expect(screen.getByText('+923006599206')).toBeInTheDocument();
    expect(screen.getByText('Copy ID & PIN')).toBeInTheDocument();

    // Ensure QR scanner box & prompt are completely gone
    expect(screen.queryByText(/scan in app/i)).not.toBeInTheDocument();
    expect(container.querySelector('[id="printable-slip-card"] svg[role="img"]')).toBeNull();
    expect(container.innerHTML).not.toMatch(/SCAN IN APP/i);

    // Password show/hide toggle works
    const hideBtn = screen.getByRole('button', { name: /hide password/i });
    fireEvent.click(hideBtn);
    expect(screen.queryByText('welcome123')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /show password/i }));
    expect(screen.getByText('welcome123')).toBeInTheDocument();
  });

  it('prints clean A4 Joining Slip HTML without QR code and includes actor/easy-login details', () => {
    const student = makeStudent();
    render(
      <UserWelcomeSlipModal
        isOpen={true}
        onClose={() => {}}
        user={student}
        tokenBundle=""
        password=""
        schoolName="BLS Essakhel"
        classNameTitle="Class 5 - A"
      />
    );

    expect(screen.getByText(/Parent Portal Easy Login:/i)).toBeInTheDocument();
    expect(screen.getByText('Class 5 - A')).toBeInTheDocument();
    expect(screen.getByText('4829')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /print joining slip/i }));
    expect(mockPrintHtmlContentSafely).toHaveBeenCalledTimes(1);

    const [printedHtml] = mockPrintHtmlContentSafely.mock.calls[0] as [string, unknown];
    expect(printedHtml).toContain('BLS Essakhel');
    expect(printedHtml).toContain('Zainab Bibi');
    expect(printedHtml).toContain('2026-5A-101');
    expect(printedHtml).toContain('4829');
    expect(printedHtml).toContain('Class 5 - A');
    expect(printedHtml).toContain('How to Sign In');
    expect(printedHtml).toContain('Root Admin (School Admin)');
    expect(printedHtml).not.toMatch(/SCAN IN APP|QRCode|<svg/i);
    expect(printedHtml).not.toContain('href="null/"');
  });

  it('shows non-popup helpful feedback on download fallback or blocked print without browser popup blame', () => {
    const teacher = makeTeacher();
    render(
      <UserWelcomeSlipModal
        isOpen={true}
        onClose={() => {}}
        user={teacher}
        tokenBundle=""
        password="welcome123"
        schoolName="BLS Essakhel"
      />
    );

    mockPrintHtmlContentSafely.mockReturnValueOnce({ ok: true, method: 'download' });
    fireEvent.click(screen.getByRole('button', { name: /print joining slip/i }));
    expect(mockToastInfo).toHaveBeenCalledWith(expect.stringMatching(/downloaded printable Access Pass/i));
    expect(mockToastError).not.toHaveBeenCalled();

    mockPrintHtmlContentSafely.mockReturnValueOnce({ ok: false, method: 'blocked' });
    fireEvent.click(screen.getByRole('button', { name: /print joining slip/i }));
    expect(mockToastError).toHaveBeenCalledTimes(1);
    expect(String(mockToastError.mock.calls[0][0])).not.toMatch(/pop-?up|allow pop/i);
  });

  it('shows protected encrypted notice and triggers Security Reset callback when no plaintext secret exists', () => {
    const onOpenSecurity = vi.fn();
    const onClose = vi.fn();
    const hashedUser = makeTeacher();
    hashedUser.passwordHash = 'pbkdf2$100000$salt$hash';

    render(
      <UserWelcomeSlipModal
        isOpen={true}
        onClose={onClose}
        user={hashedUser}
        tokenBundle=""
        password=""
        schoolName="BLS Essakhel"
        onOpenSecurity={onOpenSecurity}
      />
    );

    expect(screen.getByText('Protected & Encrypted (Set)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /open security reset/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenSecurity).toHaveBeenCalledWith(hashedUser);
  });
});

describe('Student Edit Profile Photo Persistence (DataManager.updateUserWithRelations)', () => {
  beforeEach(() => {
    setActiveTenantId(DEFAULT_TENANT_ID);
    localStorage.clear();
  });

  it('saves a newly uploaded student passport profilePic and clears it cleanly while preserving student data', async () => {
    const student = makeStudent();
    reactiveStore.setCollection('users', [student], DEFAULT_TENANT_ID);

    const samplePhotoDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    const updatedWithPhoto = await updateUserWithRelations(student.id, {
      name: student.name,
      profilePic: samplePhotoDataUrl,
      documents: {
        schoolCertAttached: false,
        formBAttached: false,
        fatherCnicAttached: false,
        picsAttached: true,
      },
    });

    expect(updatedWithPhoto.profilePic).toBe(samplePhotoDataUrl);
    expect(updatedWithPhoto.documents?.picsAttached).toBe(true);
    expect(updatedWithPhoto.regNo).toBe('2026-5A-101');
    expect((updatedWithPhoto as User & { hasPin?: boolean }).hasPin).toBe(true);

    const storedAfterUpload = reactiveStore
      .getCollection<User & { hasPin?: boolean }>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === student.id);
    expect(storedAfterUpload?.profilePic).toBe(samplePhotoDataUrl);
    expect(storedAfterUpload?.pinHash).toBe('pbkdf2$100000$abcd$efgh');
    expect(storedAfterUpload?.hasPin).toBe(true);

    const updatedRemoved = await updateUserWithRelations(student.id, {
      name: student.name,
      profilePic: '',
    });

    expect(updatedRemoved.profilePic).toBe('');
    expect(updatedRemoved.regNo).toBe('2026-5A-101');
    expect((updatedRemoved as User & { hasPin?: boolean }).hasPin).toBe(true);

    const storedAfterRemove = reactiveStore
      .getCollection<User & { hasPin?: boolean }>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === student.id);
    expect(storedAfterRemove?.profilePic).toBe('');
    expect(storedAfterRemove?.pinHash).toBe('pbkdf2$100000$abcd$efgh');
    expect(storedAfterRemove?.hasPin).toBe(true);
  });

  it('updateUser ignores empty hash/password/parentAccessPassword and false has* flags', async () => {
    const student = makeStudent({
      passwordHash: 'pbkdf2$100000$salt$pwdhash',
      pinHash: 'pbkdf2$100000$salt$pinhash',
      parentAccessPassword: 'BLS-7K9M',
      pin: '',
    });
    reactiveStore.setCollection('users', [student], DEFAULT_TENANT_ID);

    await updateUser(student.id, {
      name: 'Zainab Bibi Updated',
      passwordHash: '',
      pinHash: '',
      parentAccessPassword: '',
      hasPassword: false,
      hasPin: false,
      hasParentPin: false,
    } as Partial<User>);

    const stored = reactiveStore
      .getCollection<User & { hasPassword?: boolean; hasPin?: boolean; hasParentPin?: boolean }>(
        'users',
        DEFAULT_TENANT_ID
      )
      .find((u) => u.id === student.id);

    expect(stored?.name).toBe('Zainab Bibi Updated');
    expect(stored?.passwordHash).toBe('pbkdf2$100000$salt$pwdhash');
    expect(stored?.pinHash).toBe('pbkdf2$100000$salt$pinhash');
    expect(stored?.parentAccessPassword).toBe('BLS-7K9M');
    expect(stored?.hasPassword).toBe(true);
    expect(stored?.hasPin).toBe(true);
    expect(stored?.hasParentPin).toBe(true);
  });

  it('supabaseSync row builders keep hashes inside JSONB data (no unmigrated top-level columns) and omit default empty credential strings', () => {
    const student = makeStudent({
      passwordHash: 'pbkdf2$100000$salt$pwdhash',
      pinHash: 'pbkdf2$100000$salt$pinhash',
      mustChangePassword: false,
      sessionRevokedBefore: 123456,
    });

    const row = buildSupabaseRow('users', student as unknown as Record<string, unknown>);
    const data = row.data as Record<string, unknown>;
    expect(data.passwordHash).toBe('pbkdf2$100000$salt$pwdhash');
    expect(data.pinHash).toBe('pbkdf2$100000$salt$pinhash');
    expect(data.mustChangePassword).toBe(false);
    expect(data.sessionRevokedBefore).toBe(123456);
    expect('password_hash' in row).toBe(false);
    expect('pin_hash' in row).toBe(false);

    const parsed = entityFromSupabaseRow({
      id: student.id,
      tenant_id: DEFAULT_TENANT_ID,
      name: 'Zainab Bibi',
      role: 'student',
      password: '',
      pin: '',
      parent_access_password: '',
      data: {
        id: student.id,
        name: 'Zainab Bibi',
        role: 'student',
        passwordHash: 'pbkdf2$100000$salt$pwdhash',
        pinHash: 'pbkdf2$100000$salt$pinhash',
        mustChangePassword: false,
        sessionRevokedBefore: 123456,
      },
    });

    expect(parsed?.password).toBeUndefined();
    expect(parsed?.pin).toBeUndefined();
    expect(parsed?.parentAccessPassword).toBeUndefined();
    expect(parsed?.passwordHash).toBe('pbkdf2$100000$salt$pwdhash');
    expect(parsed?.pinHash).toBe('pbkdf2$100000$salt$pinhash');
    expect(parsed?.hasPassword).toBe(true);
    expect(parsed?.hasPin).toBe(true);
    expect(parsed?.sessionRevokedBefore).toBe(123456);
  });

  it('newer passwordUpdatedAt in remote delta never wipes pinHash or parentAccessPassword', () => {
    const student = makeStudent({
      passwordHash: 'pbkdf2$100000$salt$oldpwd',
      pinHash: 'pbkdf2$100000$salt$keeppin',
      parentAccessPassword: 'BLS-KEEP',
      passwordUpdatedAt: '2026-01-01T00:00:00.000Z',
    });
    reactiveStore.setCollection('users', [student], DEFAULT_TENANT_ID);

    reactiveStore.applyIncomingDelta(
      'users',
      'UPDATE',
      {
        id: student.id,
        tenantId: DEFAULT_TENANT_ID,
        name: 'Zainab Bibi',
        passwordHash: '',
        pinHash: '',
        parentAccessPassword: '',
        passwordUpdatedAt: '2026-12-20T00:00:00.000Z',
      },
      DEFAULT_TENANT_ID
    );

    const stored = reactiveStore
      .getCollection<User>('users', DEFAULT_TENANT_ID)
      .find((u) => u.id === student.id);
    expect(stored?.pinHash).toBe('pbkdf2$100000$salt$keeppin');
    expect(stored?.parentAccessPassword).toBe('BLS-KEEP');
  });
});
