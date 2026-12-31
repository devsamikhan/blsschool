import React, { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import type { User } from '@/types';
import { Button } from '@/components/ui/button';
import { changeOwnPassword, recordActivityLog } from '@/lib/api';
import { changePasswordOnServer, isServerAuthEnabled } from '@/lib/security/serverAuthClient';
import { setSupabaseAccessToken } from '@/lib/supabase/client';
import { createSealedSessionToken } from '@/contexts/AuthContext';
import { Cookies } from '@/lib/CookieManager';
import { dispatchCustomEvent, EVENTS } from '@/lib/events';
import { MIN_PASSWORD_LENGTH, validatePasswordStrength } from '@/lib/security/credentialCrypto';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { CheckCircle2, Eye, EyeOff, KeyRound, Lock, LogOut, ShieldAlert } from 'lucide-react';

export interface ForcePasswordChangeModalProps {
  isOpen?: boolean;
  user: User | null;
  onPasswordUpdated?: (updatedUser: User) => void;
  onLogout?: () => void;
}

export function ForcePasswordChangeModal({
  isOpen,
  user,
  onPasswordUpdated,
  onLogout,
}: ForcePasswordChangeModalProps) {
  const titleId = useId();
  const shouldShow = Boolean(user && (isOpen ?? user.mustChangePassword === true));

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!shouldShow) {
      setNewPassword('');
      setConfirmPassword('');
      return;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [shouldShow]);

  if (!shouldShow || !user) return null;

  const strength = validatePasswordStrength(newPassword, 'password');
  const trimmedNew = newPassword.trim();
  const trimmedConfirm = confirmPassword.trim();
  const hasMinLength = trimmedNew.length >= MIN_PASSWORD_LENGTH;
  const notDefault = trimmedNew.length > 0 && trimmedNew.toLowerCase() !== 'welcome123';
  const passwordsMatch = trimmedNew.length > 0 && trimmedNew === trimmedConfirm;
  const canSubmit = strength.valid && passwordsMatch && !isSubmitting;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!strength.valid) {
      toast.error(strength.reason || 'Please enter a stronger personal password.');
      return;
    }
    if (!passwordsMatch) {
      toast.error('Password confirmation does not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (isServerAuthEnabled()) {
        const serverResult = await changePasswordOnServer(trimmedNew);
        if (!serverResult.ok) {
          throw new Error(
            serverResult.error ||
              'Failed to update password on server. Please sign in again and retry.'
          );
        }
        if (serverResult.token) {
          setSupabaseAccessToken(serverResult.token);
        }
      }

      const updated = await changeOwnPassword(user.id, trimmedNew, { deferEvent: true });

      // Rotate the active tab's sealed session token so sessionRevokedBefore invalidates
      // prior sessions while keeping this newly secured session active.
      if (typeof localStorage !== 'undefined') {
        const rotatedIat = Math.max(Date.now(), Number(updated.sessionRevokedBefore || 0));
        const rotatedToken = createSealedSessionToken(updated, undefined, rotatedIat);
        localStorage.setItem('bls_session', rotatedToken);
        Cookies.set('bls_session', rotatedToken, 7);
        const userStr = JSON.stringify(updated);
        localStorage.setItem('bls_user', userStr);
        Cookies.set('bls_user', userStr, 7);
      }
      dispatchCustomEvent(EVENTS.USER_CHANGE);

      try {
        await recordActivityLog({
          action: `${user.name} completed mandatory personal password update`,
          user: user.name,
          role: user.role,
          type: 'security',
        });
      } catch {
        // Non-blocking audit write
      }

      toast.success('Personal password saved. Your account is now secured.');
      setNewPassword('');
      setConfirmPassword('');
      onPasswordUpdated?.(updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update password.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-[100000] flex items-end sm:items-center justify-center bg-slate-950/80 backdrop-blur-sm p-0 sm:p-4 overflow-y-auto"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="bg-white dark:bg-slate-900 w-full max-w-md rounded-t-2xl sm:rounded-2xl border-t sm:border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col"
      >
        {/* Header (no close button — non-dismissible security gate) */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-amber-50/80 dark:bg-amber-950/30 flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="text-base font-bold text-slate-900 dark:text-white leading-snug"
            >
              Personal Password Required
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 leading-snug break-words">
              <span className="font-semibold">{user.name}</span>{' '}
              <span className="tabular-nums">({user.schoolId})</span> — replace your temporary password to continue.
            </p>
          </div>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4 overflow-y-auto flex-1 min-h-0">
          <div className="space-y-1.5">
            <label
              htmlFor="force-new-password"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              New Personal Password
            </label>
            <div className="relative">
              <input
                id="force-new-password"
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                required
                className="w-full min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 pr-12 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                type="button"
                onClick={() => setShowPasswords((prev) => !prev)}
                aria-label={showPasswords ? 'Hide passwords' : 'Show passwords'}
                className="absolute right-0.5 top-1/2 -translate-y-1/2 h-11 w-11 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              >
                {showPasswords ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="force-confirm-password"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Confirm Personal Password
            </label>
            <input
              id="force-confirm-password"
              type={showPasswords ? 'text' : 'password'}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter your new password"
              required
              className="w-full min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          {/* Live Security Checklist */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-1.5 text-xs">
            <div
              className={cn(
                'flex items-center gap-2',
                hasMinLength ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
              )}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>At least {MIN_PASSWORD_LENGTH} characters</span>
            </div>
            <div
              className={cn(
                'flex items-center gap-2',
                notDefault ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
              )}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>Not default &ldquo;welcome123&rdquo;</span>
            </div>
            <div
              className={cn(
                'flex items-center gap-2',
                passwordsMatch ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
              )}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span>Passwords match</span>
            </div>
          </div>

          {!strength.valid && newPassword.length > 0 && (
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 shrink-0" />
              {strength.reason}
            </p>
          )}

          <div className="flex flex-col sm:flex-row gap-2 pt-2">
            {onLogout && (
              <Button
                type="button"
                variant="outline"
                onClick={onLogout}
                disabled={isSubmitting}
                className="min-h-[44px] gap-2 sm:w-auto"
              >
                <LogOut className="h-4 w-4" />
                Sign Out
              </Button>
            )}
            <Button
              type="submit"
              disabled={!canSubmit}
              className="min-h-[44px] flex-1 gap-2"
            >
              <KeyRound className="h-4 w-4" />
              {isSubmitting ? 'Securing Account...' : 'Save Personal Password'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
