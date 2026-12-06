import React, { useEffect, useMemo, useState } from 'react';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import type { User, UserPermissionKey, UserRole, UserSessionRecord } from '@/types';
import { updateUser, recordActivityLog } from '@/lib/api';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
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
  actorName?: string;
  actorRole?: UserRole;
  onUserUpdated?: (updated?: User) => void;
}

type ModalTab = 'permissions' | 'credentials' | 'sessions';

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
  actorName = 'Administrator',
  actorRole = 'admin',
  onUserUpdated,
}: UserSecurityRbacModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('permissions');

  // Tab 1: Permissions Matrix state
  const [selectedPermissions, setSelectedPermissions] = useState<UserPermissionKey[]>([]);
  const [isSavingPermissions, setIsSavingPermissions] = useState(false);

  // Tab 2: Credential Reset state
  const [newPassword, setNewPassword] = useState('');
  const [newPin, setNewPin] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(true);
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

    setActiveTab('permissions');
    setSelectedPermissions(getEffectivePermissions(targetUser));
    setMustChangePassword(true);
    setNewPassword('');
    setNewPin('');
    setOneTimeSecretCard(null);
    setCopiedKey(null);

    const revokedCutoff = targetUser.sessionRevokedBefore ?? 0;
    setEffectiveRevokedBefore(revokedCutoff);
    setSessions(getUserTrackedSessions(targetUser.id, revokedCutoff, targetUser.tenantId));
  }, [isOpen, targetUser]);

  const groupedPermissions = useMemo(() => {
    return PERMISSION_GROUPS.map((group) => ({
      group,
      items: ALL_PERMISSION_DEFINITIONS.filter((def) => def.group === group),
    }));
  }, []);

  if (!targetUser) return null;

  const isPrivilegedRoot = targetUser.role === 'superadmin' || targetUser.role === 'admin';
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

    const url = `https://wa.me/${waDigits}?text=${encodeURIComponent(messageLines.join('\n'))}`;
    window.open(url, '_blank', 'noopener,noreferrer');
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

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="2xl"
      title={`Security & RBAC • ${targetUser.name}`}
      subtitle={`${targetUser.role.toUpperCase()} • ID: ${targetUser.schoolId || targetUser.id}${normalizedPhone ? ` • ${normalizedPhone}` : ''}`}
    >
      <div className="space-y-4">
        {/* Tab Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-xl bg-slate-100 dark:bg-slate-800/80 p-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('permissions')}
            className={cn(
              'min-h-[44px] px-3 py-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors',
              activeTab === 'permissions'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <Shield className="h-4 w-4 shrink-0" />
            <span>Permissions Matrix</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('credentials')}
            className={cn(
              'min-h-[44px] px-3 py-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors',
              activeTab === 'credentials'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <KeyRound className="h-4 w-4 shrink-0" />
            <span>Credential Reset</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('sessions')}
            className={cn(
              'min-h-[44px] px-3 py-2 rounded-lg text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors',
              activeTab === 'sessions'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <LogOut className="h-4 w-4 shrink-0" />
            <span>Devices & Force Logout</span>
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

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={handleResetToRoleDefaults}
                disabled={isPrivilegedRoot || isSavingPermissions}
                className="min-h-[44px] gap-2"
              >
                <RotateCcw className="h-4 w-4" />
                Reset to Role Defaults
              </Button>
              <Button
                type="button"
                onClick={handleSavePermissions}
                disabled={isSavingPermissions}
                className="min-h-[44px] gap-2"
              >
                <ShieldCheck className="h-4 w-4" />
                {isSavingPermissions ? 'Saving Permissions...' : 'Save Permissions'}
              </Button>
            </div>
          </div>
        )}

        {/* TAB 2: CREDENTIAL RESET & FIRST-LOGIN POLICY */}
        {activeTab === 'credentials' && (
          <form onSubmit={handleResetCredentials} className="space-y-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 text-xs text-slate-600 dark:text-slate-300 flex items-start gap-2.5">
              <Lock className="h-4 w-4 text-indigo-500 shrink-0 mt-0.5" />
              <div>
                Credentials are salted and hashed with PBKDF2-SHA256 before saving. Plaintext
                secrets are never stored in the user directory table and are shown only once below.
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Password Field */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    New Password (optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setNewPassword(generateTempPassword());
                      setShowPassword(true);
                    }}
                    className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1 min-h-[32px]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Generate Strong
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Min 6 chars (not welcome123)"
                    className="w-full min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 pr-11 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 h-10 w-10 flex items-center justify-center text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {/* PIN Field */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    New 4–6 Digit PIN (optional)
                  </label>
                  <button
                    type="button"
                    onClick={() => setNewPin(generateStrongPin())}
                    className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline inline-flex items-center gap-1 min-h-[32px]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Generate PIN
                  </button>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="e.g. 4829"
                  className="w-full min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm font-mono tracking-widest text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            {/* First-login policy toggle */}
            <label className="min-h-[44px] flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={mustChangePassword}
                onChange={(e) => setMustChangePassword(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <div className="text-xs sm:text-sm">
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  Require password change on next login
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Enforces a personal password prompt before dashboard access when logging in with
                  the temporary password.
                </div>
              </div>
            </label>

            <div className="flex justify-end">
              <Button
                type="submit"
                disabled={isResettingCredentials || (!newPassword.trim() && !newPin.trim())}
                className="min-h-[44px] gap-2"
              >
                <KeyRound className="h-4 w-4" />
                {isResettingCredentials ? 'Hashing & Saving...' : 'Hash & Save Reset Credentials'}
              </Button>
            </div>

            {/* One-Time Temporary Credential Display Card */}
            {oneTimeSecretCard && (
              <div className="rounded-xl border-2 border-emerald-300 dark:border-emerald-700 bg-emerald-50/90 dark:bg-emerald-950/30 p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-bold text-sm">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>One-Time Temporary Credentials</span>
                  </div>
                  <span className="text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-emerald-200/80 dark:bg-emerald-900 text-emerald-900 dark:text-emerald-200">
                    Shown Once Only
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm">
                  {oneTimeSecretCard.password && (
                    <div className="rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 p-2.5">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Temporary Password
                      </div>
                      <div className="font-mono font-bold text-slate-900 dark:text-white select-all">
                        {oneTimeSecretCard.password}
                      </div>
                    </div>
                  )}
                  {oneTimeSecretCard.pin && (
                    <div className="rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 p-2.5">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Security PIN
                      </div>
                      <div className="font-mono font-bold text-slate-900 dark:text-white select-all">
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
                    className="min-h-[44px] flex-1 gap-2 bg-white dark:bg-slate-900"
                  >
                    {copiedKey === 'card' ? (
                      <Check className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                    {copiedKey === 'card' ? 'Copied' : 'Copy Credentials'}
                  </Button>
                  <Button
                    type="button"
                    onClick={handleShareWhatsApp}
                    disabled={!waDigits}
                    className="min-h-[44px] flex-1 gap-2 bg-emerald-600 hover:bg-emerald-700 text-white"
                  >
                    <MessageCircle className="h-4 w-4" />
                    {waDigits ? `WhatsApp (${normalizedPhone})` : 'No WhatsApp Number'}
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
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-slate-800 dark:text-slate-100">
                  Last Login:{' '}
                  <span className="font-normal text-slate-600 dark:text-slate-300">
                    {formatDateTime(targetUser.lastLoginAt)}
                    {targetUser.lastLoginDevice ? ` • ${targetUser.lastLoginDevice}` : ''}
                  </span>
                </div>
                <div className="text-slate-500 dark:text-slate-400">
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
                className="min-h-[44px] gap-2 shrink-0"
              >
                <RefreshCw className="h-4 w-4" />
                Refresh
              </Button>
            </div>

            {sessions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                No tracked device sessions recorded yet for this account.
              </div>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {sessions.map((session) => (
                  <div
                    key={session.sessionId}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="mt-0.5 h-9 w-9 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0">
                        {renderPlatformIcon(session.platform)}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {session.deviceLabel}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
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
              <div className="flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-300">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Revoking all sessions sets a new <code>sessionRevokedBefore</code> epoch so every
                  other Windows, Android, or Web session is forced to sign out.
                </span>
              </div>
              <Button
                type="button"
                variant="destructive"
                onClick={handleRevokeAllSessions}
                disabled={isRevokingSessions}
                className="min-h-[44px] gap-2 shrink-0"
              >
                <LogOut className="h-4 w-4" />
                {isRevokingSessions
                  ? 'Revoking...'
                  : 'Revoke All Active Sessions (Force Logout)'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </AppModal>
  );
}
