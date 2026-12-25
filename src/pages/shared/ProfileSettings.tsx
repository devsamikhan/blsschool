import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import * as api from '../../lib/api';
import { changeOwnPassword, sanitizeUrl, updateUser } from '../../lib/api';
import { reactiveStore } from '../../lib/reactiveStore';
import { dispatchCustomEvent, EVENTS } from '../../lib/events';
import { SUPERADMIN_TENANT_ID } from '../../lib/saas/tenantManager';
import { User as UserType } from '../../types';
import { Button } from '../../components/ui/button';
import {
  User,
  Lock,
  Save,
  Moon,
  Sun,
  ShieldCheck,
  Eye,
  EyeOff,
  Info,
  AlertCircle,
  Laptop,
  Smartphone,
  Globe,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTheme } from 'next-themes';
import { cn } from '../../lib/utils';
import { formatPkPhone, formatPkPhoneInput } from '@/lib/phoneUtils';
import {
  MIN_PASSWORD_LENGTH,
  validatePasswordStrength,
  verifyCredentialSecret,
} from '@/lib/security/credentialCrypto';
import {
  CURRENT_APP_VERSION,
  CURRENT_BUILD_NUMBER,
  detectRuntimePlatform,
  getUpdateChannel,
  setUpdateChannel,
  type UpdateChannel,
} from '@/lib/updater/updateService';

interface ProfileSettingsProps {
  embedded?: boolean;
}

const ROLE_LABELS: Record<string, string> = {
  superadmin: 'Super Admin',
  principal: 'Principal',
  vice_principal: 'Vice Principal',
  admin: 'Admin',
  accountant: 'Accountant',
  teacher: 'Teacher',
  parent: 'Parent',
  student: 'Student',
};

function formatRoleLabel(role?: string): string {
  if (!role) return 'User';
  return ROLE_LABELS[role] || role.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function ProfileSettings({ embedded = false }: ProfileSettingsProps = {}) {
  const { user } = useAuth();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const [activeTab, setActiveTab] = useState<'profile' | 'security'>('profile');
  const isParent = user?.role === 'parent';
  const currentTheme = resolvedTheme || theme || 'light';
  const userBucketTenantId = user?.role === 'superadmin' ? SUPERADMIN_TENANT_ID : undefined;

  // Detect virtual child-pass guardian session (e.g. `parent-<studentId>` with no persisted parent row)
  const persistedUser = useMemo(() => {
    if (!user) return undefined;
    const rawUsers = reactiveStore.getCollection<UserType>('users', userBucketTenantId);
    return rawUsers.find(
      (u) => u.id === user.id || (user.schoolId && u.role === user.role && u.schoolId === user.schoolId)
    );
  }, [user, userBucketTenantId]);

  const isVirtualParentSession = Boolean(
    user?.id?.startsWith('parent-') && !persistedUser
  );

  // Profile State
  const [profileName, setProfileName] = useState(user?.name || '');
  const [profileEmail, setProfileEmail] = useState(user?.email || '');
  const [profilePhone, setProfilePhone] = useState(() => formatPkPhone(user?.phone));
  const [profileWhatsappPhone, setProfileWhatsappPhone] = useState(() =>
    formatPkPhone(user?.whatsappPhone || user?.phone)
  );
  const [profilePic, setProfilePic] = useState(user?.profilePic || '');
  const [isProfileDirty, setIsProfileDirty] = useState(false);
  const lastSyncedUserIdRef = useRef<string | undefined>(user?.id);
  const [avatarError, setAvatarError] = useState(false);
  const [isUpdatingProfile, setIsUpdatingProfile] = useState(false);

  useEffect(() => {
    if (!user) return;
    const userChanged = lastSyncedUserIdRef.current !== user.id;
    if (userChanged) {
      lastSyncedUserIdRef.current = user.id;
      setIsProfileDirty(false);
    }
    if (userChanged || !isProfileDirty) {
      setProfileName(user.name || '');
      setProfileEmail(user.email || '');
      setProfilePhone(formatPkPhone(user.phone));
      setProfileWhatsappPhone(formatPkPhone(user.whatsappPhone || user.phone));
      setProfilePic(user.profilePic || '');
    }
  }, [user, isProfileDirty]);

  // Password State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);

  // Software Updates & Platform Info State
  const runtimePlatform = useMemo(() => detectRuntimePlatform(), []);
  const [updateChannel, setUpdateChannelState] = useState<UpdateChannel>(() => getUpdateChannel());

  useEffect(() => {
    const onChannelChanged = (ev: Event) => {
      const custom = ev as CustomEvent<{ channel?: UpdateChannel }>;
      if (custom.detail?.channel) {
        setUpdateChannelState(custom.detail.channel);
      } else {
        setUpdateChannelState(getUpdateChannel());
      }
    };
    window.addEventListener('bls-update-channel-changed', onChannelChanged);
    return () => window.removeEventListener('bls-update-channel-changed', onChannelChanged);
  }, []);

  const handleChannelSelect = (channel: UpdateChannel) => {
    setUpdateChannelState(channel);
    setUpdateChannel(channel);
    toast.success(`Update channel switched to ${channel === 'beta' ? 'Beta' : 'Stable'}.`);
  };

  const handleOpenUpdater = () => {
    window.dispatchEvent(new CustomEvent('bls-open-updater'));
    window.dispatchEvent(new CustomEvent('bls-open-update-modal'));
  };

  const platformBadge = useMemo(() => {
    if (runtimePlatform === 'windows') {
      return {
        label: 'Windows Desktop',
        icon: Laptop,
        badgeClass:
          'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-800',
      };
    }
    if (runtimePlatform === 'android') {
      return {
        label: 'Android App',
        icon: Smartphone,
        badgeClass:
          'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
      };
    }
    return {
      label: 'Web PWA',
      icon: Globe,
      badgeClass:
        'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
    };
  }, [runtimePlatform]);

  useEffect(() => {
    setAvatarError(false);
  }, [profilePic]);

  const passwordsMismatch = Boolean(confirmPassword && newPassword !== confirmPassword);

  const getStrongPasswordError = (pwd: string, currentPwd?: string): string | null => {
    const trimmed = pwd.trim();
    if (!trimmed) return null;
    const strength = validatePasswordStrength(trimmed, 'password');
    if (!strength.valid) {
      return strength.reason || `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
    }
    if (currentPwd && trimmed === currentPwd.trim()) {
      return 'New password must be different from your current password.';
    }
    return null;
  };

  const newPasswordPolicyError = newPassword
    ? getStrongPasswordError(newPassword, currentPassword)
    : null;

  const handleProfileUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    if (isVirtualParentSession) {
      toast.info(
        'Virtual child-pass sessions cannot overwrite school registry rows. Please contact the school office to update guardian details.'
      );
      return;
    }

    if (!profileName.trim()) {
      toast.error('Full Name is required.');
      return;
    }

    if (!isParent && !profileEmail.trim()) {
      toast.error('Email Address is required.');
      return;
    }

    if (profileEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(profileEmail.trim())) {
      toast.error('Please enter a valid email address.');
      return;
    }

    try {
      setIsUpdatingProfile(true);
      const normalizedPhone = formatPkPhone(profilePhone);
      const normalizedWhatsapp = formatPkPhone(profileWhatsappPhone) || normalizedPhone;
      setProfilePhone(normalizedPhone);
      setProfileWhatsappPhone(normalizedWhatsapp);
      const rawPic = profilePic.trim();
      if (/^data:image\/svg/i.test(rawPic) || /\.svg(\?|$)/i.test(rawPic)) {
        toast.error('SVG profile pictures are not allowed. Use a PNG, JPEG, or WebP image.');
        setIsUpdatingProfile(false);
        return;
      }
      const safeProfilePic = sanitizeUrl(rawPic);
      if (rawPic && !safeProfilePic) {
        toast.error('Invalid profile picture URL. Use an https:// link or raster image.');
        setIsUpdatingProfile(false);
        return;
      }
      const profileUpdates: Partial<UserType> = {
        name: profileName.trim(),
        email: profileEmail.trim(),
        phone: normalizedPhone,
        whatsappPhone: normalizedWhatsapp,
        profilePic: safeProfilePic,
      };
      const targetUserId = persistedUser?.id || user.id;
      const updateOwnProfileFn = (
        api as { updateOwnProfile?: (id: string, data: Partial<UserType>) => Promise<UserType> }
      ).updateOwnProfile;
      const canUseAdminUserUpdate = ['superadmin', 'admin', 'principal', 'vice_principal'].includes(
        user.role
      );

      if (typeof updateOwnProfileFn === 'function') {
        await updateOwnProfileFn(targetUserId, profileUpdates);
      } else if (user.role === 'superadmin') {
        reactiveStore.mutate(
          'users',
          'UPDATE',
          {
            ...(persistedUser ?? {}),
            ...profileUpdates,
            id: targetUserId,
            tenantId: SUPERADMIN_TENANT_ID,
          },
          { superadminContext: true }
        );
        dispatchCustomEvent(EVENTS.USER_CHANGE);
      } else if (canUseAdminUserUpdate) {
        await updateUser(targetUserId, profileUpdates);
      } else {
        // Self-service fallback strictly scoped to authenticated user's own safe profile fields
        reactiveStore.mutate(
          'users',
          'UPDATE',
          {
            ...(persistedUser ?? {}),
            name: profileUpdates.name,
            email: profileUpdates.email,
            phone: profileUpdates.phone,
            whatsappPhone: profileUpdates.whatsappPhone,
            profilePic: profileUpdates.profilePic,
            id: targetUserId,
            tenantId: user.tenantId || persistedUser?.tenantId,
          },
          { targetTenantId: user.tenantId || persistedUser?.tenantId }
        );
        dispatchCustomEvent(EVENTS.USER_CHANGE);
      }
      setIsProfileDirty(false);
      toast.success('Profile updated successfully.');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Failed to update profile. Please try again.'
      );
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  const handlePasswordUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    if (isVirtualParentSession) {
      toast.info(
        'You are signed in via your child Registration No or Mobile PIN. Contact the school office to reset the portal PIN.'
      );
      return;
    }

    const trimmedCurrent = currentPassword.trim();
    const trimmedNew = newPassword.trim();
    const trimmedConfirm = confirmPassword.trim();

    if (!trimmedCurrent) {
      toast.error('Please enter your current password or PIN.');
      return;
    }
    if (trimmedNew !== trimmedConfirm) {
      toast.error('Passwords do not match. Please verify your new password.');
      return;
    }
    const policyErr = getStrongPasswordError(trimmedNew, trimmedCurrent);
    if (policyErr) {
      toast.error(policyErr);
      return;
    }

    const rawUsers = reactiveStore.getCollection<UserType>('users', userBucketTenantId);
    const freshUser = rawUsers.find(
      (u) => u.id === user.id || (user.schoolId && u.role === user.role && u.schoolId === user.schoolId)
    );

    if (freshUser) {
      const hasStoredSecret = Boolean(
        freshUser.passwordHash ||
          freshUser.pinHash ||
          (freshUser.password && String(freshUser.password).trim() !== '') ||
          (freshUser.pin && String(freshUser.pin).trim() !== '')
      );

      if (hasStoredSecret) {
        const passCheck = await verifyCredentialSecret(
          trimmedCurrent,
          freshUser.passwordHash,
          freshUser.password
        );
        const pinCheck = await verifyCredentialSecret(
          trimmedCurrent,
          freshUser.pinHash,
          freshUser.pin
        );
        if (!passCheck.matched && !pinCheck.matched) {
          toast.error('Current password or PIN is incorrect.');
          return;
        }
      } else if (!user.mustChangePassword) {
        toast.error('Cannot verify current password. Please contact the school administrator.');
        return;
      }
    } else if (!user.mustChangePassword) {
      toast.error('Cannot verify current password. Please contact the school administrator.');
      return;
    }

    try {
      setIsUpdatingPassword(true);
      const targetUserId = freshUser?.id || user.id;
      await changeOwnPassword(targetUserId, trimmedNew);
      toast.success('Account password updated successfully.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update password.');
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-4 lg:pb-8">
      {/* Clean Page Header Card (hidden when embedded in AdminSettings) */}
      {!embedded && (
        <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Account Settings
            </h1>
            <p className="text-slate-600 dark:text-slate-300 font-medium text-xs sm:text-sm mt-1">
              Update your profile, password, and theme.
            </p>
          </div>

          {/* Quick Theme Switcher */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setTheme('light')}
              className={cn(
                'min-h-[44px] flex-1 sm:flex-initial justify-center px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all',
                currentTheme === 'light'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <Sun className="h-3.5 w-3.5 text-amber-500" /> Light
            </button>
            <button
              type="button"
              onClick={() => setTheme('dark')}
              className={cn(
                'min-h-[44px] flex-1 sm:flex-initial justify-center px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all',
                currentTheme === 'dark'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <Moon className="h-3.5 w-3.5 text-indigo-400" /> Dark
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        {/* Responsive 2-Col Pills (mobile) -> Vertical Sidebar (desktop) */}
        <div className="md:col-span-1 grid grid-cols-2 md:flex md:flex-col gap-2">
          {[
            { id: 'profile', label: 'Profile Details', icon: User },
            { id: 'security', label: 'Security & Password', icon: Lock },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as 'profile' | 'security')}
              className={cn(
                'min-h-[44px] w-full flex items-center justify-center md:justify-start gap-2 px-3 sm:px-4 py-2.5 rounded-xl text-xs font-semibold transition-all text-center md:text-start border min-w-0',
                activeTab === tab.id
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 border-slate-200 dark:border-slate-800 shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 border-transparent bg-slate-100/70 dark:bg-slate-800/40 md:bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              <tab.icon
                className={cn(
                  'h-4 w-4 shrink-0',
                  activeTab === tab.id
                    ? 'text-indigo-600 dark:text-indigo-400'
                    : 'text-slate-500 dark:text-slate-400'
                )}
              />
              <span className="truncate">{tab.label}</span>
            </button>
          ))}
        </div>

        {/* Content Area Card */}
        <div className="md:col-span-3 min-w-0">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 sm:p-8 space-y-5">
            {isVirtualParentSession && (
              <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 flex items-start gap-3">
                <Info className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-900 dark:text-amber-200 space-y-1 leading-relaxed">
                  <p className="font-bold">Read-Only Guardian Session</p>
                  <p>
                    Signed in with your child&apos;s Registration No or PIN. Contact the school office to update contact details or reset your PIN.
                  </p>
                </div>
              </div>
            )}

            {activeTab === 'profile' && (
              <form onSubmit={handleProfileUpdate} className="space-y-6">
                {/* User Summary Card */}
                <div className="flex items-center gap-4 border-b border-slate-100 dark:border-slate-800 pb-6">
                  <div className="h-16 w-16 rounded-2xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 flex items-center justify-center font-extrabold text-xl border border-indigo-100 dark:border-indigo-800 shadow-sm shrink-0 overflow-hidden">
                    {profilePic && !avatarError ? (
                      <img
                        src={profilePic}
                        alt={user?.name || 'Profile Avatar'}
                        onError={() => setAvatarError(true)}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      user?.name?.charAt(0)?.toUpperCase() || 'U'
                    )}
                  </div>
                  <div className="min-w-0 max-w-full flex-1">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white flex flex-wrap items-center gap-2 min-w-0">
                      <span className="truncate">{user?.name}</span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0">
                        {formatRoleLabel(user?.role)}
                      </span>
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 min-w-0 max-w-full break-all">
                      School ID:{' '}
                      <span className="font-mono font-semibold break-all">
                        {user?.schoolId || '—'}
                      </span>
                    </p>
                  </div>
                </div>

                {/* Form Fields */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="profile-name"
                      className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1.5"
                    >
                      Full Name *
                    </label>
                    <input
                      id="profile-name"
                      required
                      type="text"
                      value={profileName}
                      onChange={(e) => {
                        setIsProfileDirty(true);
                        setProfileName(e.target.value);
                      }}
                      readOnly={isVirtualParentSession}
                      className={cn(
                        'w-full h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500',
                        isVirtualParentSession && 'opacity-70 cursor-not-allowed'
                      )}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="profile-email"
                      className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1.5"
                    >
                      {isParent ? 'Email Address (Optional)' : 'Email Address *'}
                    </label>
                    <input
                      id="profile-email"
                      required={!isParent}
                      type="email"
                      placeholder={isParent ? 'Optional guardian email' : 'name@blsschool.edu.pk'}
                      value={profileEmail}
                      onChange={(e) => {
                        setIsProfileDirty(true);
                        setProfileEmail(e.target.value);
                      }}
                      readOnly={isVirtualParentSession}
                      className={cn(
                        'w-full h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500',
                        isVirtualParentSession && 'opacity-70 cursor-not-allowed'
                      )}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="profile-phone"
                      className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1.5"
                    >
                      Call Phone Number
                    </label>
                    <input
                      id="profile-phone"
                      type="tel"
                      inputMode="tel"
                      placeholder="+923001234567"
                      value={profilePhone}
                      onChange={(e) => {
                        setIsProfileDirty(true);
                        setProfilePhone(formatPkPhoneInput(e.target.value));
                      }}
                      onBlur={() => setProfilePhone((prev) => formatPkPhone(prev))}
                      readOnly={isVirtualParentSession}
                      className={cn(
                        'w-full h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500',
                        isVirtualParentSession && 'opacity-70 cursor-not-allowed'
                      )}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="profile-whatsapp"
                      className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1.5"
                    >
                      WhatsApp Number
                    </label>
                    <input
                      id="profile-whatsapp"
                      type="tel"
                      inputMode="tel"
                      placeholder="+923001234567"
                      value={profileWhatsappPhone}
                      onChange={(e) => {
                        setIsProfileDirty(true);
                        setProfileWhatsappPhone(formatPkPhoneInput(e.target.value));
                      }}
                      onBlur={() => setProfileWhatsappPhone((prev) => formatPkPhone(prev))}
                      readOnly={isVirtualParentSession}
                      className={cn(
                        'w-full h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm font-mono text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500',
                        isVirtualParentSession && 'opacity-70 cursor-not-allowed'
                      )}
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="profile-pic"
                      className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1.5"
                    >
                      Profile Picture URL
                    </label>
                    <input
                      id="profile-pic"
                      type="url"
                      placeholder="https://..."
                      value={profilePic}
                      onChange={(e) => {
                        setIsProfileDirty(true);
                        setProfilePic(e.target.value);
                      }}
                      readOnly={isVirtualParentSession}
                      className={cn(
                        'w-full h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500',
                        isVirtualParentSession && 'opacity-70 cursor-not-allowed'
                      )}
                    />
                  </div>
                </div>

                <div className="pt-4 flex justify-end border-t border-slate-100 dark:border-slate-800">
                  <Button
                    type="submit"
                    disabled={isUpdatingProfile || isVirtualParentSession}
                    className="w-full sm:w-auto min-h-[44px] h-11 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    <Save className="h-4 w-4" />
                    {isUpdatingProfile ? 'Saving...' : 'Save Profile Changes'}
                  </Button>
                </div>
              </form>
            )}

            {activeTab === 'security' && (
              <form onSubmit={handlePasswordUpdate} className="space-y-6">
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 flex items-start gap-3">
                  <ShieldCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">Password Security</h4>
                    <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                      Choose a strong password of at least {MIN_PASSWORD_LENGTH} characters. 4-digit PINs and common sequences are not allowed.
                    </p>
                  </div>
                </div>

                <div className="space-y-4 max-w-md">
                  <div>
                    <label
                      htmlFor="current-password"
                      className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1.5"
                    >
                      Current Password or PIN *
                    </label>
                    <div className="relative">
                      <input
                        id="current-password"
                        required
                        type={showCurrentPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        placeholder="Enter current password or PIN"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        readOnly={isVirtualParentSession}
                        className={cn(
                          'w-full h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 ps-3 pe-12 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500',
                          isVirtualParentSession && 'opacity-70 cursor-not-allowed'
                        )}
                      />
                      <button
                        type="button"
                        data-compact="true"
                        onClick={() => setShowCurrentPassword((v) => !v)}
                        aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                        className="absolute end-0 top-1/2 -translate-y-1/2 h-11 w-11 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                      >
                        {showCurrentPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="new-password"
                      className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1.5"
                    >
                      New Password *
                    </label>
                    <div className="relative">
                      <input
                        id="new-password"
                        required
                        type={showNewPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        minLength={MIN_PASSWORD_LENGTH}
                        placeholder={`Enter new password (min. ${MIN_PASSWORD_LENGTH} chars)`}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        readOnly={isVirtualParentSession}
                        className={cn(
                          'w-full h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border ps-3 pe-12 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2',
                          newPasswordPolicyError
                            ? 'border-rose-400 dark:border-rose-700 focus:ring-rose-500'
                            : 'border-slate-200 dark:border-slate-700 focus:ring-indigo-500',
                          isVirtualParentSession && 'opacity-70 cursor-not-allowed'
                        )}
                      />
                      <button
                        type="button"
                        data-compact="true"
                        onClick={() => setShowNewPassword((v) => !v)}
                        aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                        className="absolute end-0 top-1/2 -translate-y-1/2 h-11 w-11 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                      >
                        {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    {newPasswordPolicyError && (
                      <p className="mt-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 flex items-center gap-1">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        {newPasswordPolicyError}
                      </p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="confirm-password"
                      className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 block mb-1.5"
                    >
                      Confirm New Password *
                    </label>
                    <div className="relative">
                      <input
                        id="confirm-password"
                        required
                        type={showConfirmPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        minLength={MIN_PASSWORD_LENGTH}
                        placeholder="Re-enter new password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        readOnly={isVirtualParentSession}
                        className={cn(
                          'w-full h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border ps-3 pe-12 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2',
                          passwordsMismatch
                            ? 'border-rose-400 dark:border-rose-700 focus:ring-rose-500'
                            : 'border-slate-200 dark:border-slate-700 focus:ring-indigo-500',
                          isVirtualParentSession && 'opacity-70 cursor-not-allowed'
                        )}
                      />
                      <button
                        type="button"
                        data-compact="true"
                        onClick={() => setShowConfirmPassword((v) => !v)}
                        aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                        className="absolute end-0 top-1/2 -translate-y-1/2 h-11 w-11 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                      >
                        {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    {passwordsMismatch && (
                      <p className="mt-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 flex items-center gap-1">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        New password and confirmation do not match.
                      </p>
                    )}
                  </div>
                </div>

                <div className="pt-4 flex justify-end border-t border-slate-100 dark:border-slate-800">
                  <Button
                    type="submit"
                    disabled={
                      isUpdatingPassword ||
                      isVirtualParentSession ||
                      passwordsMismatch ||
                      Boolean(newPasswordPolicyError)
                    }
                    className="w-full sm:w-auto min-h-[44px] h-11 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    <Lock className="h-4 w-4" />
                    {isUpdatingPassword ? 'Updating...' : 'Update Password'}
                  </Button>
                </div>
              </form>
            )}
          </div>

          {/* Software Updates & Platform Info Card */}
          <div className="mt-6 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-4 sm:p-8 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    App Updates
                  </h2>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border shrink-0',
                      platformBadge.badgeClass
                    )}
                  >
                    <platformBadge.icon className="h-3.5 w-3.5" />
                    {platformBadge.label}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Check for updates and pick a release channel.
                </p>
              </div>

              <Button
                type="button"
                onClick={handleOpenUpdater}
                className="w-full sm:w-auto min-h-[44px] h-11 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-xs font-semibold flex items-center justify-center gap-2 shrink-0"
              >
                <RefreshCw className="h-4 w-4" />
                Check for Updates
              </Button>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4 text-xs">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  App Version
                </p>
                <p className="text-sm font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-1 truncate">
                  v{CURRENT_APP_VERSION}
                </p>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Build Number
                </p>
                <p className="text-sm font-extrabold font-mono tabular-nums text-slate-900 dark:text-white mt-1 truncate">
                  #{CURRENT_BUILD_NUMBER}
                </p>
              </div>

              <div className="col-span-2 lg:col-span-1 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                  Update Channel
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleChannelSelect('stable')}
                    className={cn(
                      'min-h-[44px] rounded-lg text-xs font-semibold border transition-all',
                      updateChannel === 'stable'
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    )}
                  >
                    Stable
                  </button>
                  <button
                    type="button"
                    onClick={() => handleChannelSelect('beta')}
                    className={cn(
                      'min-h-[44px] rounded-lg text-xs font-semibold border transition-all',
                      updateChannel === 'beta'
                        ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    )}
                  >
                    Beta
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
