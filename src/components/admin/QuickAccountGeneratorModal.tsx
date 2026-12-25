import React, { useEffect, useId, useMemo, useState } from 'react';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import { Class, User, UserRole } from '@/types';
import { getAllClasses, getAllUsers, recordActivityLog } from '@/lib/api';
import { createUserWithRelations } from '@/lib/DataManager';
import { cn } from '@/lib/utils';
import { openWhatsApp } from '@/lib/whatsapp';
import {
  generateSecureTempPassword,
  MIN_PASSWORD_LENGTH,
  validatePasswordStrength,
} from '@/lib/security/credentialCrypto';
import { getActiveTenantRecord } from '@/lib/saas/tenantManager';
import { formatRoleLabel } from '@/lib/pdf/pythonPrintClient';
import { toast } from 'sonner';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  GraduationCap,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  RotateCcw,
  Share2,
  ShieldCheck,
  User as UserIcon,
  UserPlus,
} from 'lucide-react';

export interface QuickAccountGeneratorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (user: User) => void;
  existingUsers?: User[];
  classes?: Class[];
  initialUserToShare?: User | null;
  recordedBy?: string;
}

const SYSTEM_ROLES: { value: UserRole; label: string; hint: string }[] = [
  { value: 'principal', label: 'Principal', hint: 'Campus Head' },
  { value: 'vice_principal', label: 'Vice Principal', hint: 'Attendance & Fees' },
  { value: 'teacher', label: 'Teacher', hint: 'Attendance & Diary' },
  { value: 'accountant', label: 'Accountant', hint: 'Finance & Fees' },
];

const RESERVED_SUPER_ADMIN_EMAILS = new Set([
  'bls.esakhel@gmail.com',
  'admin@blsschool.edu',
  'admin@blsschool.edu.pk',
]);

const getSecureRandomInt = (maxExclusive: number): number => {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    return arr[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
};

const generateRandomPin = (existingUsers: User[] = []): string => {
  // Check optionally-available sanitized pins only if present; never rely on plaintext u.pin exposure
  const knownPlainPins = new Set<string>();
  for (const u of existingUsers) {
    const maybePin = (u as User & { hasPin?: boolean }).pin;
    if (maybePin !== undefined && maybePin !== null && String(maybePin).trim()) {
      knownPlainPins.add(String(maybePin).trim());
    }
  }
  for (let attempt = 0; attempt < 80; attempt++) {
    const candidate = String(1000 + getSecureRandomInt(9000));
    if (
      validatePasswordStrength(candidate, 'pin').valid &&
      !knownPlainPins.has(candidate)
    ) {
      return candidate;
    }
  }
  for (let p = 1000; p <= 9999; p++) {
    const candidate = String(p);
    if (
      validatePasswordStrength(candidate, 'pin').valid &&
      !knownPlainPins.has(candidate)
    ) {
      return candidate;
    }
  }
  return '4829';
};

export function QuickAccountGeneratorModal({
  isOpen,
  onClose,
  onSuccess,
  existingUsers,
  classes,
  initialUserToShare = null,
  recordedBy = 'Administrator',
}: QuickAccountGeneratorModalProps) {
  const createFormId = useId();
  const nameId = useId();
  const emailId = useId();
  const pinId = useId();
  const passwordId = useId();
  const classSelectId = useId();

  // Creation Form State
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('accountant');
  const [pin, setPin] = useState<string>(() => generateRandomPin(existingUsers || []));
  const [customPassword, setCustomPassword] = useState('');
  const [classId, setClassId] = useState('');

  // Reference Collections (loaded automatically if parent does not pass them)
  const [loadedUsers, setLoadedUsers] = useState<User[]>([]);
  const [loadedClasses, setLoadedClasses] = useState<Class[]>([]);

  // Submission & Share View State
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [createdUser, setCreatedUser] = useState<User | null>(null);
  const [createdPassword, setCreatedPassword] = useState<string>('');
  const [copied, setCopied] = useState(false);

  // Sync / reset state whenever modal opens
  useEffect(() => {
    if (!isOpen) return;

    setFormError('');
    setCopied(false);

    const initialUsers = existingUsers && existingUsers.length > 0 ? existingUsers : loadedUsers;
    const generatedInitialPin = generateRandomPin(initialUsers);

    if (initialUserToShare) {
      setCreatedUser(initialUserToShare);
      setCreatedPassword('');
    } else {
      setCreatedUser(null);
      setName('');
      setEmail('');
      setRole('accountant');
      setPin(generatedInitialPin);
      setCustomPassword('');
      setClassId('');
      setCreatedPassword('');
    }

    let cancelled = false;
    const loadReferenceData = async () => {
      try {
        const [usersRes, classesRes] = await Promise.all([
          existingUsers && existingUsers.length > 0 ? Promise.resolve(existingUsers) : getAllUsers(),
          classes && classes.length > 0 ? Promise.resolve(classes) : getAllClasses(),
        ]);
        if (!cancelled) {
          setLoadedUsers(usersRes);
          setLoadedClasses(classesRes);
          if (!initialUserToShare) {
            const collidesWithLoaded =
              !validatePasswordStrength(generatedInitialPin, 'pin').valid ||
              usersRes.some((u) => {
                const maybePin = u.pin ? String(u.pin).trim() : '';
                return maybePin !== '' && maybePin === generatedInitialPin;
              });
            if (collidesWithLoaded) {
              setPin(generateRandomPin(usersRes));
            }
          }
        }
      } catch {
        // Non-fatal; live checks fall back to provided props
      }
    };

    loadReferenceData();
    return () => {
      cancelled = true;
    };
  }, [isOpen, initialUserToShare, existingUsers, classes]);

  const knownUsers = existingUsers && existingUsers.length > 0 ? existingUsers : loadedUsers;
  const availableClasses = classes && classes.length > 0 ? classes : loadedClasses;

  const cleanEmail = email.trim().toLowerCase();
  const isEmailFormatValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail);
  const isDuplicateEmail = useMemo(() => {
    if (!cleanEmail) return false;
    if (RESERVED_SUPER_ADMIN_EMAILS.has(cleanEmail)) return true;
    return knownUsers.some((u) => u.email?.trim().toLowerCase() === cleanEmail);
  }, [cleanEmail, knownUsers]);

  const pinValidation = useMemo(() => validatePasswordStrength(pin, 'pin'), [pin]);
  const isPinValid = pinValidation.valid;
  const trimmedCustomPassword = customPassword.trim();
  const passwordValidation = useMemo(
    () =>
      trimmedCustomPassword
        ? validatePasswordStrength(trimmedCustomPassword, 'password')
        : { valid: true },
    [trimmedCustomPassword]
  );
  const isPasswordValid = passwordValidation.valid;
  const supportsClassAssignment = role === 'teacher' || role === 'student';

  const handleRegeneratePin = () => {
    setPin(generateRandomPin(knownUsers));
    setFormError('');
  };

  const handlePinChange = (raw: string) => {
    const digitsOnly = raw.replace(/\D/g, '').slice(0, 4);
    setPin(digitsOnly);
    setFormError('');
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const cleanName = name.trim();
    const cleanPin = pin.trim();
    const enteredCustomPassword = customPassword.trim();
    const usedDefaultPassword = enteredCustomPassword.length === 0;
    const finalPassword = usedDefaultPassword
      ? generateSecureTempPassword()
      : enteredCustomPassword;

    if (!cleanName) {
      setFormError('Please enter full name.');
      return;
    }
    if (!cleanEmail || !isEmailFormatValid) {
      setFormError('Please enter a valid email address.');
      return;
    }
    if (isDuplicateEmail) {
      setFormError('An account with this email address already exists.');
      return;
    }
    const pinCheck = validatePasswordStrength(cleanPin, 'pin');
    if (!pinCheck.valid) {
      setFormError(pinCheck.reason || 'Access PIN must be 4 strong numeric digits.');
      return;
    }
    if (!usedDefaultPassword) {
      const passCheck = validatePasswordStrength(enteredCustomPassword, 'password');
      if (!passCheck.valid) {
        setFormError(
          passCheck.reason || `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`
        );
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const saved = await createUserWithRelations({
        name: cleanName,
        role,
        email: cleanEmail,
        password: finalPassword,
        pin: cleanPin,
        mustChangePassword: usedDefaultPassword,
        classId: supportsClassAssignment && classId ? classId : undefined,
      });

      const finalUser: User = {
        ...saved,
        pin: cleanPin,
        mustChangePassword: usedDefaultPassword,
      };

      await recordActivityLog({
        action: `Quick Account Generator created ${role.toUpperCase()} (${finalUser.schoolId}) for ${cleanName}`,
        user: recordedBy,
        role: 'admin',
        type: 'user_management',
        metadata: {
          userId: finalUser.id,
          schoolId: finalUser.schoolId,
          email: cleanEmail,
          targetRole: role,
        },
      });

      setLoadedUsers((prev) => [finalUser, ...prev.filter((u) => u.id !== finalUser.id)]);
      setCreatedPassword(finalPassword);
      setCreatedUser(finalUser);
      toast.success(`Account created for ${finalUser.name}!`);
      onSuccess?.(finalUser);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create account.';
      setFormError(message);
      toast.error(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const assignedClassLabel = useMemo(() => {
    if (!createdUser?.classId) return '';
    const match = availableClasses.find((c) => c.id === createdUser.classId);
    return match ? `${match.name} ${match.section}`.trim() : '';
  }, [createdUser, availableClasses]);

  const hasConfiguredPin = Boolean(
    createdUser?.pin || (createdUser as (User & { hasPin?: boolean }) | null)?.hasPin
  );

  const shareMessage = useMemo(() => {
    if (!createdUser) return '';
    const schoolName = (getActiveTenantRecord().schoolName || 'BLS School').trim();
    const roleLabel = formatRoleLabel(createdUser.role);
    const displayPin =
      createdUser.pin || (hasConfiguredPin ? 'Configured (Encrypted)' : 'Not Set');

    return [
      `🎓 *${schoolName}*`,
      '*Official Portal & Access Credentials*',
      '---------------------------------------',
      `Hello *${createdUser.name}*,`,
      '',
      'Your official account access has been created by Administrator:',
      `• *Role:* ${roleLabel}`,
      `• *School ID:* ${createdUser.schoolId}`,
      `• *Registered Email:* ${createdUser.email || 'N/A'}`,
      `• *4-Digit Secret PIN:* ${displayPin}`,
      ...(createdPassword
        ? [
            `• *${createdUser.mustChangePassword ? 'Temporary Password' : 'Password'}:* ${createdPassword}`,
          ]
        : []),
      ...(assignedClassLabel ? [`• *Assigned Class:* ${assignedClassLabel}`] : []),
      '',
      '*How to Login:*',
      `1. Open the ${schoolName} Management App.`,
      '2. Enter your School ID or Registered Email.',
      '3. Enter your 4-Digit Secret PIN (or Password).',
      '4. Keep your PIN secure and confidential.',
      '---------------------------------------',
    ].join('\n');
  }, [createdUser, createdPassword, assignedClassLabel, hasConfiguredPin]);

  const handleCopyCredentials = async () => {
    if (!shareMessage) return;
    try {
      await navigator.clipboard.writeText(shareMessage);
      setCopied(true);
      toast.success('Credentials copied to clipboard!');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Unable to copy to clipboard.');
    }
  };

  const handleShareWhatsApp = () => {
    if (!shareMessage) return;
    const targetWa = createdUser?.whatsappPhone || createdUser?.phone || '';
    void openWhatsApp({
      phone: targetWa,
      message: shareMessage,
      recipientName: createdUser?.name,
    });
  };

  const handleResetToCreateAnother = () => {
    setCreatedUser(null);
    setName('');
    setEmail('');
    setPin(generateRandomPin(knownUsers));
    setCustomPassword('');
    setClassId('');
    setFormError('');
    setCopied(false);
  };

  const handleSafeClose = () => {
    if (!isSubmitting) onClose();
  };

  const modalFooter = !createdUser ? (
    <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={isSubmitting}
        onClick={handleSafeClose}
        className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-bold whitespace-normal text-center leading-tight"
      >
        Cancel
      </Button>
      <Button
        type="submit"
        form={createFormId}
        disabled={
          isSubmitting ||
          !name.trim() ||
          !isEmailFormatValid ||
          isDuplicateEmail ||
          !isPinValid ||
          !isPasswordValid
        }
        className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold px-4 flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
      >
        <UserPlus className="h-4 w-4 shrink-0" />
        <span>{isSubmitting ? 'Creating Account...' : 'Create Account & Generate PIN'}</span>
      </Button>
    </div>
  ) : (
    <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
      {!initialUserToShare ? (
        <Button
          type="button"
          variant="ghost"
          onClick={handleResetToCreateAnother}
          className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-bold text-indigo-600 dark:text-indigo-400 whitespace-normal text-center leading-tight"
        >
          <RotateCcw className="h-3.5 w-3.5 mr-1.5 shrink-0" />
          Create Another Account
        </Button>
      ) : (
        <span className="hidden sm:inline" />
      )}
      <Button
        type="button"
        onClick={handleSafeClose}
        className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 rounded-xl text-xs font-bold px-5 sm:ml-auto whitespace-normal text-center leading-tight"
      >
        Done
      </Button>
    </div>
  );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={handleSafeClose}
      title={createdUser ? 'Send Access Instructions' : 'Quick Account & PIN Generator'}
      subtitle={
        createdUser
          ? `Share login access with ${createdUser.name}.`
          : 'Create a staff account with Email & 4-digit PIN.'
      }
      maxWidth="lg"
      footer={modalFooter}
    >
      {!createdUser ? (
        <form id={createFormId} onSubmit={handleCreateAccount} className="space-y-4">
          {/* Full Name */}
          <div className="space-y-1.5">
            <label
              htmlFor={nameId}
              className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300"
            >
              Full Name <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <UserIcon className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                id={nameId}
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setFormError('');
                }}
                placeholder="e.g. Mr. Usama Khan"
                className="w-full min-h-[44px] h-11 pl-9 pr-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-base sm:text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
              />
            </div>
          </div>

          {/* Email Address with Live Duplicate Check */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <label
                htmlFor={emailId}
                className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300"
              >
                Email Address <span className="text-rose-500">*</span>
              </label>
              {cleanEmail.length > 0 && (
                <span
                  className={cn(
                    'text-[11px] font-semibold flex items-center gap-1',
                    isDuplicateEmail
                      ? 'text-rose-500'
                      : isEmailFormatValid
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-500'
                  )}
                >
                  {isDuplicateEmail ? (
                    <>
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" /> Email already registered
                    </>
                  ) : isEmailFormatValid ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Available
                    </>
                  ) : (
                    'Enter a valid email'
                  )}
                </span>
              )}
            </div>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                id={emailId}
                type="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setFormError('');
                }}
                placeholder="e.g. usama@blsschool.edu.pk"
                className={cn(
                  'w-full min-h-[44px] h-11 pl-9 pr-3 rounded-xl border bg-white dark:bg-slate-950 text-base sm:text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2',
                  isDuplicateEmail
                    ? 'border-rose-400 focus:ring-rose-500/30 focus:border-rose-500'
                    : 'border-slate-200 dark:border-slate-700 focus:ring-indigo-500/40 focus:border-indigo-500'
                )}
              />
            </div>
          </div>

          {/* System Role Selector */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              System Role
            </label>
            <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2">
              {SYSTEM_ROLES.map((item) => {
                const selected = role === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => {
                      setRole(item.value);
                      if (item.value !== 'teacher' && item.value !== 'student') {
                        setClassId('');
                      }
                    }}
                    className={cn(
                      'px-3 py-2 min-h-[44px] rounded-xl border text-left transition-all',
                      selected
                        ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-500 text-indigo-700 dark:text-indigo-300 shadow-sm'
                        : 'bg-slate-50/70 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                    )}
                  >
                    <div className="text-xs font-bold flex items-center justify-between">
                      <span>{item.label}</span>
                      {selected && <Check className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />}
                    </div>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">
                      {item.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4-Digit Numeric PIN + Optional Custom Password */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1.5 min-w-0">
              <label
                htmlFor={pinId}
                className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300"
              >
                4-Digit Secret PIN <span className="text-rose-500">*</span>
              </label>
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <div className="relative flex-1 min-w-[120px]">
                  <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-indigo-500" />
                  <input
                    id={pinId}
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    required
                    value={pin}
                    onChange={(e) => handlePinChange(e.target.value)}
                    placeholder="1000–9999"
                    className="w-full min-h-[44px] h-11 pl-9 pr-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-base sm:text-sm font-mono tabular-nums font-extrabold tracking-[0.25em] text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleRegeneratePin}
                  className="min-h-[44px] h-auto py-2 px-3 rounded-xl text-xs font-bold shrink-0 w-full min-[360px]:w-auto whitespace-normal text-center leading-tight"
                  title="Regenerate 4-digit PIN"
                >
                  <RefreshCw className="h-3.5 w-3.5 mr-1.5 shrink-0" />
                  Regenerate
                </Button>
              </div>
              {pin.length > 0 && !pinValidation.valid && pinValidation.reason && (
                <p className="text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                  {pinValidation.reason}
                </p>
              )}
            </div>

            <div className="space-y-1.5 min-w-0">
              <label
                htmlFor={passwordId}
                className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300"
              >
                Custom Password <span className="text-[10px] font-normal normal-case text-slate-500 dark:text-slate-400">(optional)</span>
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  id={passwordId}
                  type="text"
                  value={customPassword}
                  onChange={(e) => {
                    setCustomPassword(e.target.value);
                    setFormError('');
                  }}
                  placeholder="Auto-generated if blank"
                  className="w-full min-h-[44px] h-11 pl-9 pr-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-base sm:text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                />
              </div>
              {trimmedCustomPassword.length > 0 && !passwordValidation.valid && passwordValidation.reason && (
                <p className="text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                  {passwordValidation.reason}
                </p>
              )}
            </div>
          </div>

          {/* Optional Class Assignment for Teachers / Students */}
          {supportsClassAssignment && (
            <div className="space-y-1.5">
              <label
                htmlFor={classSelectId}
                className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5"
              >
                <GraduationCap className="h-3.5 w-3.5 text-indigo-500" />
                Class Assignment <span className="text-[10px] font-normal normal-case text-slate-500 dark:text-slate-400">(optional)</span>
              </label>
              <select
                id={classSelectId}
                value={classId}
                onChange={(e) => setClassId(e.target.value)}
                className="w-full min-h-[44px] h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-base sm:text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
              >
                <option value="">No class assigned yet</option>
                {availableClasses.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.name} {cls.section}
                  </option>
                ))}
              </select>
            </div>
          )}

          {formError && (
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-semibold">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span className="min-w-0 break-words">{formError}</span>
            </div>
          )}
        </form>
      ) : (
        /* Share Credentials View (ported from ShareCredentialsDialog) */
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="h-9 w-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-extrabold text-emerald-900 dark:text-emerald-200">
                  Account Active
                </p>
                <p className="text-[11px] text-emerald-700 dark:text-emerald-400 break-words">
                  {createdUser.name} can sign in with Email or School ID + PIN.
                </p>
              </div>
            </div>
            <span className="px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase bg-emerald-600 text-white shrink-0">
              {formatRoleLabel(createdUser.role)}
            </span>
          </div>

          {/* Highlighted Credential Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
              <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">School ID</span>
              <span className="text-xs font-mono tabular-nums font-bold text-slate-900 dark:text-white select-all break-all mt-0.5 block">
                {createdUser.schoolId}
              </span>
            </div>
            <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
              <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Registered Email</span>
              <span className="text-xs font-semibold text-slate-900 dark:text-white select-all break-all sm:truncate mt-0.5 block">
                {createdUser.email || 'N/A'}
              </span>
            </div>
            <div className="p-3 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 shadow-sm min-w-0">
              <span className="text-[10px] font-bold uppercase text-indigo-600 dark:text-indigo-400 block">
                4-Digit Secret PIN
              </span>
              <span className="text-sm font-mono tabular-nums font-extrabold tracking-[0.2em] text-indigo-700 dark:text-indigo-300 select-all mt-0.5 block">
                {createdUser.pin || (hasConfiguredPin ? '••••' : '----')}
              </span>
            </div>
          </div>

          {/* Formatted WhatsApp / Email Message Box */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Access Instructions
            </label>
            <pre className="w-full p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] leading-relaxed font-mono text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-all max-h-56 overflow-y-auto shadow-sm">
              {shareMessage}
            </pre>
          </div>

          {/* Primary Share Actions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Button
              type="button"
              onClick={handleShareWhatsApp}
              className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center justify-center gap-2 whitespace-normal text-center leading-tight"
            >
              <Share2 className="h-4 w-4 shrink-0" />
              Send via WhatsApp
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={handleCopyCredentials}
              className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-bold flex items-center justify-center gap-2 whitespace-normal text-center leading-tight"
            >
              {copied ? <Check className="h-4 w-4 text-emerald-500 shrink-0" /> : <Copy className="h-4 w-4 text-indigo-500 shrink-0" />}
              {copied ? 'Copied Credentials!' : '1-Click Copy'}
            </Button>
          </div>
        </div>
      )}
    </AppModal>
  );
}
