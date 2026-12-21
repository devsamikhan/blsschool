import React, { useEffect, useId, useMemo, useState } from 'react';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import type { User, UserPermissionKey, UserRole, UserSessionRecord } from '@/types';
import { updateUser, recordActivityLog } from '@/lib/api';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
import { openWhatsApp } from '@/lib/whatsapp';
import { hashCredentialSecret, validatePasswordStrength } from '@/lib/security/credentialCrypto';
import {
  ALL_PERMISSION_DEFINITIONS,
  DEFAULT_ROLE_PERMISSIONS,
  getEffectivePermissions,
  getUserTrackedSessions,
  revokeAllUserSessions,
  type PermissionGroup,
} from '@/lib/security/rbacEngine';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  MessageCircle,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';

export interface UserSecurityRbacModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetUser: User | null;
  initialTab?: ModalTab;
  actorName?: string;
  actorRole?: UserRole;
  onUserUpdated?: (updated?: User) => void;
}

type ModalTab = 'permissions' | 'credentials' | 'sessions';

type UserWithCredentialFlags = User & {
  hasPassword?: boolean;
  hasPin?: boolean;
  hasParentPin?: boolean;
};

const PERMISSION_GROUPS: PermissionGroup[] = [
  'Users & Access',
  'Finance & Payroll',
  'Academics & Reports',
];

function getSecureRandomInt(maxExclusive: number): number {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    return arr[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

function generateTempPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const chars = [
    upper[getSecureRandomInt(upper.length)],
    lower[getSecureRandomInt(lower.length)],
    digits[getSecureRandomInt(digits.length)],
  ];
  for (let i = 0; i < 7; i++) {
    chars.push(all[getSecureRandomInt(all.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = getSecureRandomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function generateStrongPin(): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    const candidate = String(1000 + getSecureRandomInt(9000));
    if (validatePasswordStrength(candidate, 'pin').valid) {
      return candidate;
    }
  }
  return '4829';
}

function formatDateTime(value?: string | number | null): string {
  if (!value) return 'Never';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function UserSecurityRbacModal({
  isOpen,
  onClose,
  targetUser,
  initialTab = 'permissions',
  actorName = 'Administrator',
  actorRole = 'admin',
  onUserUpdated,
}: UserSecurityRbacModalProps) {
  const credentialsFormId = useId();
  const passwordInputId = useId();
  const pinInputId = useId();

  const [activeTab, setActiveTab] = useState<ModalTab>('permissions');

  // Tab 1: Permissions Matrix state
  const [selectedPermissions, setSelectedPermissions] = useState<UserPermissionKey[]>([]);
  const [isSavingPermissions, setIsSavingPermissions] = useState(false);

  // Tab 2: Credential Reset state
  const [newPassword, setNewPassword] = useState('');
  const [newPin, setNewPin] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [isResettingCredentials, setIsResettingCredentials] = useState(false);
  const [oneTimeSecretCard, setOneTimeSecretCard] = useState<{
    password?: string;
    pin?: string;
    mustChangePassword: boolean;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Tab 3: Sessions & Force Logout state
  const [sessions, setSessions] = useState<UserSessionRecord[]>([]);
  const [effectiveRevokedBefore, setEffectiveRevokedBefore] = useState<number>(0);
  const [isRevokingSessions, setIsRevokingSessions] = useState(false);

  useEffect(() => {
    if (!isOpen || !targetUser) {
      setOneTimeSecretCard(null);
      setNewPassword('');
      setNewPin('');
      setCopiedKey(null);
      return;
    }

    setActiveTab(initialTab);
    setSelectedPermissions(getEffectivePermissions(targetUser));
    setMustChangePassword(false);
    setNewPassword('');
    setNewPin('');
    setOneTimeSecretCard(null);
    setCopiedKey(null);

    const revokedCutoff = targetUser.sessionRevokedBefore ?? 0;
    setEffectiveRevokedBefore(revokedCutoff);
    setSessions(getUserTrackedSessions(targetUser.id, revokedCutoff, targetUser.tenantId));
  }, [isOpen, targetUser, initialTab]);

  const groupedPermissions = useMemo(() => {
    return PERMISSION_GROUPS.map((group) => ({
      group,
      items: ALL_PERMISSION_DEFINITIONS.filter((def) => def.group === group),
    }));
  }, []);

  if (!targetUser) return null;

  const isPrivilegedRoot = targetUser.role === 'superadmin' || targetUser.role === 'admin';
  const isMutating = isSavingPermissions || isResettingCredentials || isRevokingSessions;
  const flaggedTarget = targetUser as UserWithCredentialFlags;
  const hasConfiguredPassword = Boolean(
    oneTimeSecretCard?.password ||
      flaggedTarget.hasPassword ||
      targetUser.passwordHash ||
      targetUser.password
  );
  const hasConfiguredPin = Boolean(
    oneTimeSecretCard?.pin ||
      flaggedTarget.hasPin ||
      targetUser.pinHash ||
      targetUser.pin
  );
  const hasConfiguredParentPin = Boolean(
    flaggedTarget.hasParentPin || targetUser.parentAccessPassword
  );
  const showParentStatus =
    hasConfiguredParentPin ||
    targetUser.role === 'student' ||
    targetUser.role === 'parent';
  const handleSafeClose = () => {
    if (!isMutating) onClose();
  };
  const normalizedPhone = formatPkPhone(targetUser.whatsappPhone || targetUser.phone);
  const waDigits = normalizeWaDigits(targetUser.whatsappPhone || targetUser.phone);

  const togglePermission = (key: UserPermissionKey) => {
    setSelectedPermissions((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  };

  const handleResetToRoleDefaults = () => {
    setSelectedPermissions([...(DEFAULT_ROLE_PERMISSIONS[targetUser.role] ?? [])]);
    toast.info(`Loaded default permissions for ${targetUser.role} role.`);
  };

  const handleSavePermissions = async () => {
    setIsSavingPermissions(true);
    try {
      const updated = await updateUser(targetUser.id, { permissions: selectedPermissions });
      try {
        await recordActivityLog({
          action: `Updated RBAC permissions (${selectedPermissions.length} active) for ${targetUser.name} (${targetUser.schoolId})`,
          user: actorName,
          role: actorRole,
          type: 'security',
        });
      } catch {
        // Non-blocking audit write
      }
      toast.success(`Permissions saved for ${targetUser.name}.`);
      onUserUpdated?.(updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save permissions.');
    } finally {
      setIsSavingPermissions(false);
    }
  };

  const handleResetCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedPassword = newPassword.trim();
    const trimmedPin = newPin.trim();

    if (!trimmedPassword && !trimmedPin) {
      toast.error('Enter or generate a new password and/or 4-digit PIN first.');
      return;
    }

    if (trimmedPassword) {
      const pwdCheck = validatePasswordStrength(trimmedPassword, 'password');
      if (!pwdCheck.valid) {
        toast.error(pwdCheck.reason || 'Invalid password.');
        return;
      }
    }

    if (trimmedPin) {
      const pinCheck = validatePasswordStrength(trimmedPin, 'pin');
      if (!pinCheck.valid) {
        toast.error(pinCheck.reason || 'Invalid PIN.');
        return;
      }
    }

    setIsResettingCredentials(true);
    try {
      const updates: Partial<User> = {
        passwordUpdatedAt: new Date().toISOString(),
        mustChangePassword: trimmedPassword ? mustChangePassword : targetUser.mustChangePassword,
      };

      if (trimmedPassword) {
        updates.passwordHash = await hashCredentialSecret(trimmedPassword);
        // Never leave plaintext password readable in directory state after salted reset
        updates.password = '';
      }

      if (trimmedPin) {
        updates.pinHash = await hashCredentialSecret(trimmedPin);
        updates.pin = '';
      }

      const updated = await updateUser(targetUser.id, updates);

      try {
        await recordActivityLog({
          action: `Reset ${[trimmedPassword && 'Password', trimmedPin && 'PIN']
            .filter(Boolean)
            .join(' & ')} for ${targetUser.name} (${targetUser.schoolId})`,
          user: actorName,
          role: actorRole,
          type: 'security',
        });
      } catch {
        // Non-blocking audit write
      }

      setOneTimeSecretCard({
        password: trimmedPassword || undefined,
        pin: trimmedPin || undefined,
        mustChangePassword: Boolean(trimmedPassword && mustChangePassword),
      });
      setNewPassword('');
      setNewPin('');
      toast.success('Credentials hashed and updated. Copy or share the one-time notice below.');
      onUserUpdated?.(updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reset credentials.');
    } finally {
      setIsResettingCredentials(false);
    }
  };

  const handleCopyOneTimeCredentials = async () => {
    if (!oneTimeSecretCard) return;
    const lines = [
      `BLS School Portal Security Reset`,
      `Name: ${targetUser.name}`,
      `Login ID: ${targetUser.schoolId || targetUser.regNo || targetUser.email}`,
    ];
    if (oneTimeSecretCard.password) {
      lines.push(`Temporary Password: ${oneTimeSecretCard.password}`);
    }
    if (oneTimeSecretCard.pin) {
      lines.push(`4-Digit PIN: ${oneTimeSecretCard.pin}`);
    }
    if (oneTimeSecretCard.mustChangePassword) {
      lines.push(`Note: You will be required to set a personal password on next login.`);
    }

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedKey('card');
      toast.success('Temporary credential summary copied to clipboard.');
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      toast.error('Clipboard access denied by browser.');
    }
  };

  const handleShareWhatsApp = () => {
    if (!oneTimeSecretCard || !waDigits) {
      toast.error('No valid Pakistani WhatsApp number found on this user profile.');
      return;
    }
    const messageLines = [
      `*BLS School Security Notice*`,
      `Assalam-o-Alaikum ${targetUser.name},`,
      `Your campus account credentials have been reset:`,
      `• Login ID: *${targetUser.schoolId || targetUser.regNo || targetUser.email}*`,
      oneTimeSecretCard.password ? `• Temporary Password: *${oneTimeSecretCard.password}*` : '',
      oneTimeSecretCard.pin ? `• Security PIN: *${oneTimeSecretCard.pin}*` : '',
      oneTimeSecretCard.mustChangePassword
        ? `Please change your password immediately after signing in.`
        : '',
    ].filter(Boolean);

    void openWhatsApp({
      phone: waDigits,
      message: messageLines.join('\n'),
      recipientName: targetUser.name,
      requirePhone: true,
    });
  };

  const handleRevokeAllSessions = async () => {
    setIsRevokingSessions(true);
    try {
      const cutoff = revokeAllUserSessions(targetUser.id, actorName, targetUser.tenantId);
      const updated = await updateUser(targetUser.id, { sessionRevokedBefore: cutoff });
      setEffectiveRevokedBefore(cutoff);
      setSessions(getUserTrackedSessions(targetUser.id, cutoff, targetUser.tenantId));
      toast.success(
        `All active Windows, Android, and Web sessions revoked for ${targetUser.name}.`
      );
      onUserUpdated?.(updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to revoke sessions.');
    } finally {
      setIsRevokingSessions(false);
    }
  };

  const refreshSessions = () => {
    setSessions(
      getUserTrackedSessions(targetUser.id, effectiveRevokedBefore, targetUser.tenantId)
    );
  };

  const renderPlatformIcon = (platform: UserSessionRecord['platform']) => {
    if (platform === 'windows') return <Laptop className="h-4 w-4 text-indigo-500 shrink-0" />;
    if (platform === 'android') return <Smartphone className="h-4 w-4 text-emerald-500 shrink-0" />;
    return <Globe className="h-4 w-4 text-sky-500 shrink-0" />;
  };

  const modalFooter =
    activeTab === 'permissions' ? (
      <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5">
        <Button
          type="button"
          variant="outline"
          onClick={handleResetToRoleDefaults}
          disabled={isPrivilegedRoot || isSavingPermissions}
          className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 gap-2 whitespace-normal text-center leading-tight"
        >
          <RotateCcw className="h-4 w-4 shrink-0" />
          <span>Reset to Role Defaults</span>
        </Button>
        <Button
          type="button"
          onClick={handleSavePermissions}
          disabled={isSavingPermissions}
          className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 gap-2 whitespace-normal text-center leading-tight"
        >
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>{isSavingPermissions ? 'Saving Permissions...' : 'Save Permissions'}</span>
        </Button>
      </div>
    ) : activeTab === 'credentials' ? (
      <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5">
        <Button
          type="button"
          variant="outline"
          disabled={isResettingCredentials}
          onClick={handleSafeClose}
          className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 whitespace-normal text-center leading-tight"
        >
          Close
        </Button>
        <Button
          type="submit"
          form={credentialsFormId}
          disabled={isResettingCredentials || (!newPassword.trim() && !newPin.trim())}
          className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 gap-2 whitespace-normal text-center leading-tight"
        >
          <KeyRound className="h-4 w-4 shrink-0" />
          <span>{isResettingCredentials ? 'Hashing & Saving...' : 'Hash & Save Reset Credentials'}</span>
        </Button>
      </div>
    ) : (
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          disabled={isRevokingSessions}
          onClick={handleSafeClose}
          className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-5 whitespace-normal text-center leading-tight"
        >
          Close
        </Button>
      </div>
    );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={handleSafeClose}
      maxWidth="2xl"
      title={`Security & RBAC • ${targetUser.name}`}
      subtitle={`${targetUser.role.toUpperCase()} • ID: ${targetUser.schoolId || targetUser.id}${normalizedPhone ? ` • ${normalizedPhone}` : ''}`}
      footer={modalFooter}
    >
      <div className="space-y-4">
        {/* Tab Bar */}
        <div
          role="tablist"
          aria-label="Security and RBAC sections"
          className="grid grid-cols-3 gap-1 sm:gap-2 rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'permissions'}
            onClick={() => setActiveTab('permissions')}
            className={cn(
              'min-h-[44px] px-1.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-sm font-semibold flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 text-center leading-tight min-w-0 transition-colors',
              activeTab === 'permissions'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <Shield className="h-4 w-4 shrink-0" />
            <span className="truncate max-w-full sm:hidden">Permissions</span>
            <span className="hidden sm:inline">Permissions Matrix</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'credentials'}
            onClick={() => setActiveTab('credentials')}
            className={cn(
              'min-h-[44px] px-1.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-sm font-semibold flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 text-center leading-tight min-w-0 transition-colors',
              activeTab === 'credentials'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <KeyRound className="h-4 w-4 shrink-0" />
            <span className="truncate max-w-full sm:hidden">Credentials</span>
            <span className="hidden sm:inline">Credential Reset</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sessions'}
            onClick={() => setActiveTab('sessions')}
            className={cn(
              'min-h-[44px] px-1.5 sm:px-3 py-2 rounded-lg text-[11px] sm:text-sm font-semibold flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 text-center leading-tight min-w-0 transition-colors',
              activeTab === 'sessions'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span className="truncate max-w-full sm:hidden">Sessions</span>
            <span className="hidden sm:inline">Devices &amp; Force Logout</span>
          </button>
        </div>

        {/* TAB 1: GRANULAR PERMISSIONS MATRIX */}
        {activeTab === 'permissions' && (
          <div className="space-y-4">
            {isPrivilegedRoot && (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-300">
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Root Admin & SuperAdmin accounts retain all core administrative safeguards so
                  campus governance cannot be locked out.
                </span>
              </div>
            )}

            <div className="space-y-3">
              {groupedPermissions.map(({ group, items }) => (
                <div
                  key={group}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50 p-3.5"
                >
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5">
                    {group}
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {items.map((perm) => {
                      const checked = selectedPermissions.includes(perm.key);
                      return (
                        <label
                          key={perm.key}
                          className={cn(
                            'min-h-[44px] flex items-start gap-3 rounded-lg border p-2.5 cursor-pointer transition-colors',
                            checked
                              ? 'border-indigo-300 dark:border-indigo-700 bg-indigo-50/70 dark:bg-indigo-950/30'
                              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isPrivilegedRoot}
                            onChange={() => togglePermission(perm.key)}
                            className="mt-1 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 leading-tight">
                              {perm.label}
                            </div>
                            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                              {perm.description}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 2: CREDENTIAL RESET & FIRST-LOGIN POLICY */}
        {activeTab === 'credentials' && (
          <form id={credentialsFormId} onSubmit={handleResetCredentials} className="space-y-4">
            {/* Current Credential Status Card */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>Current Credential Status</span>
                </div>
                {targetUser.passwordUpdatedAt && (
                  <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Updated: {formatDateTime(targetUser.passwordUpdatedAt)}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-2 text-xs">
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border font-semibold',
                    hasConfiguredPassword
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/80'
                      : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/80'
                  )}
                >
                  {hasConfiguredPassword ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>
                    {hasConfiguredPassword ? 'Password: Already Configured' : 'Password: Not Set'}
                  </span>
                </span>

                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border font-semibold',
                    hasConfiguredPin
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/80'
                      : 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/80'
                  )}
                >
                  {hasConfiguredPin ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{hasConfiguredPin ? 'PIN: 4-Digit PIN Set' : 'PIN: Not Set'}</span>
                </span>

                {showParentStatus && (
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border font-semibold',
                      hasConfiguredParentPin
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/80'
                        : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
                    )}
                  >
                    <Shield className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {hasConfiguredParentPin
                        ? 'Parent Key: Configured'
                        : 'Parent Key: Not Set (Easy Login Active)'}
                    </span>
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 text-xs text-slate-600 dark:text-slate-300 flex items-start gap-2.5">
              <Lock className="h-4 w-4 text-indigo-500 shrink-0 mt-0.5" />
              <div className="min-w-0 break-words">
                Credentials are salted and hashed with PBKDF2-SHA256 before saving. Plaintext
                secrets are never stored in the user directory table and are shown only once below.
                Leave fields blank if you only want to update one credential — existing credentials
                remain intact.
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Password Field */}
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={passwordInputId}
                    className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                  >
                    New Password (optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setNewPassword(generateTempPassword());
                      setShowPassword(true);
                    }}
                    className="min-h-[44px] px-2 -mr-2 rounded-lg text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1 shrink-0"
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                    Generate Strong
                  </button>
                </div>
                <div className="relative">
                  <input
                    id={passwordInputId}
                    type={showPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Min 6 chars (not welcome123)"
                    className="w-full min-h-[44px] h-11 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 pr-12 text-base sm:text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-0.5 top-1/2 -translate-y-1/2 h-11 w-11 min-h-[44px] min-w-[44px] flex items-center justify-center text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 rounded-lg"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {/* PIN Field */}
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={pinInputId}
                    className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                  >
                    New 4–6 Digit PIN (optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => setNewPin(generateStrongPin())}
                    className="min-h-[44px] px-2 -mr-2 rounded-lg text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1 shrink-0"
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                    Generate PIN
                  </button>
                </div>
                <input
                  id={pinInputId}
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="e.g. 4829"
                  className="w-full min-h-[44px] h-11 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-base sm:text-sm font-mono tracking-widest text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            {/* First-login policy toggle */}
            <label className="min-h-[44px] flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={mustChangePassword}
                onChange={(e) => setMustChangePassword(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0"
              />
              <div className="text-xs sm:text-sm min-w-0">
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  Require user to change this password on their next login (recommended only for
                  temporary reset passwords)
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  Leave unchecked for normal admin updates. When checked, the user must set a new
                  personal password before accessing the dashboard.
                </div>
              </div>
            </label>

            {/* One-Time Temporary Credential Display Card */}
            {oneTimeSecretCard && (
              <div className="rounded-xl border-2 border-emerald-300 dark:border-emerald-700 bg-emerald-50/90 dark:bg-emerald-950/30 p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-bold text-sm">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>One-Time Temporary Credentials</span>
                  </div>
                  <span className="text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-emerald-200/80 dark:bg-emerald-900 text-emerald-900 dark:text-emerald-200 shrink-0">
                    Shown Once Only
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm">
                  {oneTimeSecretCard.password && (
                    <div className="rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 p-2.5 min-w-0">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Temporary Password
                      </div>
                      <div className="font-mono font-bold text-slate-900 dark:text-white select-all break-all">
                        {oneTimeSecretCard.password}
                      </div>
                    </div>
                  )}
                  {oneTimeSecretCard.pin && (
                    <div className="rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 p-2.5 min-w-0">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Security PIN
                      </div>
                      <div className="font-mono font-bold text-slate-900 dark:text-white select-all break-all">
                        {oneTimeSecretCard.pin}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleCopyOneTimeCredentials}
                    className="w-full sm:w-auto sm:flex-1 min-h-[44px] h-auto py-2.5 gap-2 bg-white dark:bg-slate-900 whitespace-normal text-center leading-tight"
                  >
                    {copiedKey === 'card' ? (
                      <Check className="h-4 w-4 text-emerald-600 shrink-0" />
                    ) : (
                      <Copy className="h-4 w-4 shrink-0" />
                    )}
                    <span>{copiedKey === 'card' ? 'Copied' : 'Copy Credentials'}</span>
                  </Button>
                  <Button
                    type="button"
                    onClick={handleShareWhatsApp}
                    disabled={!waDigits}
                    className="w-full sm:w-auto sm:flex-1 min-h-[44px] h-auto py-2.5 gap-2 bg-emerald-600 hover:bg-emerald-700 text-white whitespace-normal text-center leading-tight"
                  >
                    <MessageCircle className="h-4 w-4 shrink-0" />
                    <span>{waDigits ? `WhatsApp (${normalizedPhone})` : 'No WhatsApp Number'}</span>
                  </Button>
                </div>
              </div>
            )}
          </form>
        )}

        {/* TAB 3: DEVICES & FORCE LOGOUT */}
        {activeTab === 'sessions' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 text-xs min-w-0">
                <div className="font-semibold text-slate-800 dark:text-slate-100 break-words">
                  Last Login:{' '}
                  <span className="font-normal text-slate-600 dark:text-slate-300">
                    {formatDateTime(targetUser.lastLoginAt)}
                    {targetUser.lastLoginDevice ? ` • ${targetUser.lastLoginDevice}` : ''}
                  </span>
                </div>
                <div className="text-slate-500 dark:text-slate-400 break-words">
                  Revocation Cutoff:{' '}
                  {effectiveRevokedBefore > 0
                    ? formatDateTime(effectiveRevokedBefore)
                    : 'No forced logout issued'}
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={refreshSessions}
                className="w-full sm:w-auto min-h-[44px] gap-2 shrink-0"
              >
                <RefreshCw className="h-4 w-4 shrink-0" />
                Refresh
              </Button>
            </div>

            {sessions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                No tracked device sessions recorded yet for this account.
              </div>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto overscroll-contain pr-1">
                {sessions.map((session) => (
                  <div
                    key={session.sessionId}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 min-w-0"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="mt-0.5 h-9 w-9 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                        {renderPlatformIcon(session.platform)}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white break-words">
                          {session.deviceLabel}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 break-words">
                          Signed in: {formatDateTime(session.issuedAt)} • Last seen:{' '}
                          {formatDateTime(session.lastSeenAt)}
                        </div>
                      </div>
                    </div>
                    <span
                      className={cn(
                        'inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 self-start sm:self-center',
                        session.revoked
                          ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                      )}
                    >
                      {session.revoked ? 'Revoked' : 'Active'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/70 dark:bg-rose-950/30 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-300 min-w-0">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span className="min-w-0 break-words">
                  Revoking all sessions sets a new <code>sessionRevokedBefore</code> epoch so every
                  other Windows, Android, or Web session is forced to sign out.
                </span>
              </div>
              <Button
                type="button"
                variant="destructive"
                onClick={handleRevokeAllSessions}
                disabled={isRevokingSessions}
                className="min-h-[44px] h-auto py-2.5 px-4 gap-2 w-full sm:w-auto sm:shrink-0 whitespace-normal text-center leading-tight"
              >
                <LogOut className="h-4 w-4 shrink-0" />
                <span>
                  {isRevokingSessions
                    ? 'Revoking...'
                    : 'Revoke All Active Sessions (Force Logout)'}
                </span>
              </Button>
            </div>
          </div>
        )}
      </div>
    </AppModal>
  );
}
