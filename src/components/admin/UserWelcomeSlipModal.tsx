import React, { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import {
  Check, Copy, Printer, Share2, ShieldCheck, QrCode, Shield
} from 'lucide-react';
import { toast } from 'sonner';
import { User } from '@/types';
import { cn } from '@/lib/utils';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
import { getActiveTenantRecord } from '@/lib/saas/tenantManager';

interface UserWelcomeSlipModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  tokenBundle: string;
  password?: string;
  schoolName?: string;
  classNameTitle?: string;
  onOpenSecurity?: (user: User) => void;
}

export function UserWelcomeSlipModal({
  isOpen,
  onClose,
  user,
  tokenBundle,
  password = '',
  schoolName,
  classNameTitle,
  onOpenSecurity,
}: UserWelcomeSlipModalProps) {
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);

  if (!user) return null;

  const resolvedSchoolName = (schoolName || getActiveTenantRecord().schoolName || 'BLS School').trim();
  const roleTitle = user.role.charAt(0).toUpperCase() + user.role.slice(1);
  const rawPass = (password || '').trim();
  const hasPlaintextPassword =
    Boolean(rawPass) &&
    rawPass !== '(Configured Password)' &&
    rawPass !== 'Set via Security Reset' &&
    rawPass !== 'Protected & Encrypted (Set)';
  const hasPlaintextPin = Boolean(user.pin && user.pin.trim());
  const hasRecoverableCredential = hasPlaintextPassword || hasPlaintextPin;

  const flaggedUser = user as User & {
    hasPassword?: boolean;
    hasPin?: boolean;
    hasParentPin?: boolean;
  };
  const hasConfiguredCredentials = Boolean(
    hasRecoverableCredential ||
      flaggedUser.hasPassword ||
      flaggedUser.hasPin ||
      flaggedUser.hasParentPin ||
      user.passwordHash ||
      user.pinHash ||
      user.parentAccessPassword
  );
  const isParentPortalRole = user.role === 'student' || user.role === 'parent';

  const displayPassword = hasPlaintextPassword
    ? rawPass
    : hasPlaintextPin
      ? `PIN: ${user.pin!.trim()}`
      : hasConfiguredCredentials
        ? 'Protected & Encrypted (Set)'
        : 'Set via Security Reset';
  const contactPhone = formatPkPhone(user.whatsappPhone || user.phone || '');
  const displayLoginId =
    user.role === 'student' ? (user.regNo || user.schoolId) : user.schoolId;

  const displayPin = hasPlaintextPin
    ? user.pin!.trim()
    : hasPlaintextPassword
      ? rawPass
      : hasConfiguredCredentials
        ? 'Protected & Encrypted (Set)'
        : 'Set via Security Reset';

  const shareCredentialLine = hasRecoverableCredential
    ? `🔑 Password / PIN: ${displayPin}`
    : hasConfiguredCredentials
      ? '🔑 Password / PIN: Protected & Encrypted (Set) — use your saved password/PIN, or contact school admin if you forgot it'
      : '🔑 Password / PIN: Set via Security Reset (contact school admin if needed)';
  const parentEasyLoginNote = isParentPortalRole
    ? `\n✨ *Easy Login:* Sign in directly on Parent Portal using Registered Phone${contactPhone ? ` (${contactPhone})` : ''} + Child RegNo${user.regNo ? ` (${user.regNo})` : ''}.`
    : '';

  // Clean WhatsApp & Share Text (Credentials-only, zero confusing token dumps)
  const shareMessage = `🏫 *${resolvedSchoolName} — Official Login Credentials*
👤 Name: ${user.name}
🏷️ Role: ${roleTitle}
🆔 Login ID: ${displayLoginId}
${contactPhone ? `📱 Phone: ${contactPhone}\n` : ''}${shareCredentialLine}
${classNameTitle ? `📚 Class: ${classNameTitle}\n` : ''}
📲 *How to Login:* Open ${resolvedSchoolName} App, pick ${roleTitle === 'Student' || roleTitle === 'Parent' ? 'Parent Portal' : 'Staff & Admin'}, and enter your Login ID / Phone with Password or PIN.${parentEasyLoginNote}`;

  const handleCopyAll = async () => {
    try {
      await navigator.clipboard.writeText(shareMessage);
      setCopiedAll(true);
      toast.success('Login details copied to clipboard!');
      setTimeout(() => setCopiedAll(false), 2000);
    } catch {
      toast.error('Failed to copy');
    }
  };

  const handleCopyToken = async () => {
    try {
      const quickCred = `${displayLoginId} | ${displayPin}`;
      await navigator.clipboard.writeText(quickCred);
      setCopiedToken(true);
      toast.success('ID & PIN copied!');
      setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      toast.error('Failed to copy credentials');
    }
  };

  const handleWhatsApp = () => {
    const waDigits = normalizeWaDigits(contactPhone);
    const encoded = encodeURIComponent(shareMessage);
    const targetUrl = waDigits
      ? `https://api.whatsapp.com/send?phone=${waDigits}&text=${encoded}`
      : `https://api.whatsapp.com/send?text=${encoded}`;
    window.open(targetUrl, '_blank', 'noopener,noreferrer');
  };

  const handlePrintSlip = () => {
    const printEl = document.getElementById('printable-slip-card');
    if (!printEl) return;
    const win = window.open('', '_blank');
    if (!win) {
      toast.error('Please allow pop-ups in your browser to print the Joining Slip.');
      return;
    }

    const safeName = (user.name || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const safeId = (displayLoginId || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    win.document.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <base href="${window.location.origin}/" />
          <title>Access Pass - ${safeName} (${safeId})</title>
          <style>
            @page { size: A5 landscape; margin: 10mm; }
            * { box-sizing: border-box; }
            body {
              margin: 0;
              padding: 16px;
              background: #ffffff;
              color: #0f172a;
              font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            }
            #printable-slip-card {
              max-width: 560px;
              margin: 0 auto;
              background: #ffffff !important;
              color: #0f172a !important;
              border: 1.5px solid #cbd5e1;
              border-radius: 16px;
              padding: 20px;
            }
            .flex { display: flex; }
            .grid { display: grid; }
            .grid-cols-1 { grid-template-columns: repeat(12, minmax(0, 1fr)); }
            .sm\\:col-span-7 { grid-column: span 7 / span 7; }
            .sm\\:col-span-5 { grid-column: span 5 / span 5; }
            .items-center { align-items: center; }
            .justify-between { justify-content: space-between; }
            .justify-center { justify-content: center; }
            .flex-col { flex-direction: column; }
            .flex-wrap { flex-wrap: wrap; }
            .gap-1 { gap: 4px; }
            .gap-1\\.5 { gap: 6px; }
            .gap-3 { gap: 12px; }
            .gap-4, .sm\\:gap-5 { gap: 16px; }
            .gap-x-4 { column-gap: 16px; }
            .gap-y-1 { row-gap: 4px; }
            .space-y-4 > * + * { margin-top: 16px; }
            .space-y-3 > * + * { margin-top: 12px; }
            .space-y-2 > * + * { margin-top: 8px; }
            .p-1 { padding: 4px; }
            .p-2 { padding: 8px; }
            .p-2\\.5 { padding: 10px; }
            .p-3\\.5 { padding: 14px; }
            .px-2\\.5 { padding-left: 10px; padding-right: 10px; }
            .py-1 { padding-top: 4px; padding-bottom: 4px; }
            .pb-3 { padding-bottom: 12px; }
            .pt-2\\.5 { padding-top: 10px; }
            .mt-0\\.5 { margin-top: 2px; }
            .mt-2 { margin-top: 8px; }
            .h-10 { height: 40px; }
            .w-10 { width: 40px; }
            .h-full { height: 100%; }
            .w-full { width: 100%; }
            .object-contain { object-fit: contain; }
            .rounded-xl { border-radius: 12px; }
            .rounded-lg { border-radius: 8px; }
            .border { border: 1px solid #e2e8f0; }
            .border-b { border-bottom: 1px solid #e2e8f0; }
            .border-t { border-top: 1px solid #e2e8f0; }
            .bg-slate-50 { background: #f8fafc !important; }
            .bg-emerald-50\\/70 { background: #ecfdf5 !important; }
            .bg-white { background: #ffffff !important; }
            .border-emerald-200\\/80 { border-color: #a7f3d0 !important; }
            .text-slate-900 { color: #0f172a !important; }
            .text-slate-800 { color: #1e293b !important; }
            .text-slate-700 { color: #334155 !important; }
            .text-slate-600 { color: #475569 !important; }
            .text-slate-500 { color: #64748b !important; }
            .text-slate-400 { color: #64748b !important; }
            .text-emerald-900 { color: #064e3b !important; }
            .text-emerald-700 { color: #047857 !important; }
            .text-emerald-600 { color: #059669 !important; }
            .text-amber-700 { color: #b45309 !important; }
            .text-base { font-size: 16px; }
            .text-sm { font-size: 14px; }
            .text-xs { font-size: 12px; }
            .text-\\[11px\\] { font-size: 11px; }
            .text-\\[10px\\] { font-size: 10px; }
            .text-\\[9px\\] { font-size: 9px; }
            .font-extrabold { font-weight: 800; }
            .font-bold { font-weight: 700; }
            .font-semibold { font-weight: 600; }
            .font-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
            .uppercase { text-transform: uppercase; }
            .capitalize { text-transform: capitalize; }
            .tracking-wider { letter-spacing: 0.05em; }
            .block { display: block; }
            .text-center { text-align: center; }
            button { display: none !important; }
            h4, p { margin: 0; }
            @media print {
              body { margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            }
          </style>
        </head>
        <body>
          <div id="printable-slip-card">${printEl.innerHTML}</div>
          <script>setTimeout(() => { window.print(); window.close(); }, 300);</script>
        </body>
      </html>
    `);
    win.document.close();
  };

  const roleBadgeStyle = {
    admin: 'bg-purple-50 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300 border-purple-200 dark:border-purple-800',
    teacher: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
    student: 'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 border-blue-200 dark:border-blue-800',
    principal: 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    accountant: 'bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300 border-teal-200 dark:border-teal-800',
    parent: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700',
  }[user.role] || 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';

  const modalFooter = (
    <div className="space-y-2">
      {/* Primary WhatsApp Share (Full Width) */}
      <Button
        type="button"
        onClick={handleWhatsApp}
        className="w-full min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-2 whitespace-normal text-center leading-tight"
      >
        <Share2 className="h-4 w-4 shrink-0" /> Send Login Pass via WhatsApp
      </Button>

      {/* Secondary Actions: Copy & Print */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <Button
          type="button"
          onClick={handleCopyAll}
          variant="outline"
          className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
        >
          {copiedAll ? <Check className="h-4 w-4 text-emerald-500 shrink-0" /> : <Copy className="h-4 w-4 text-indigo-500 shrink-0" />}
          {copiedAll ? 'Copied Details!' : 'Copy Full Details'}
        </Button>

        <Button
          type="button"
          onClick={handlePrintSlip}
          variant="outline"
          className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight"
        >
          <Printer className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" /> Print Joining Slip
        </Button>
      </div>
    </div>
  );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title="Official Access Pass & Login Slip"
      subtitle="Signed credentials ready for student or staff login."
      maxWidth="lg"
      footer={modalFooter}
    >
      <div className="space-y-4 pt-1">
        {/* Printable Pass Card */}
        <div
          id="printable-slip-card"
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-5 shadow-xs space-y-4 text-slate-900 dark:text-white"
        >
          {/* Card Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-10 w-10 rounded-xl bg-white p-1 border border-slate-200 dark:border-slate-700 shadow-xs flex items-center justify-center shrink-0">
                <img src="/assets/logo.png" alt={`${resolvedSchoolName} Logo`} className="h-full w-full object-contain" />
              </div>
              <div className="min-w-0">
                <h4 className="font-extrabold text-sm text-slate-900 dark:text-white flex items-center gap-1.5 leading-tight">
                  <span className="truncate">{resolvedSchoolName}</span> <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                </h4>
                <p className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider mt-0.5">
                  21st Century Skills &bull; Access Pass
                </p>
              </div>
            </div>
            <span className={cn("text-[10px] font-extrabold uppercase px-2.5 py-1 rounded-lg border shrink-0", roleBadgeStyle)}>
              {user.role}
            </span>
          </div>

          {/* Card Content (Details on Left + Compact QR on Right) */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-5 items-center">

            {/* User Credentials (Left 7 Cols) */}
            <div className="sm:col-span-7 space-y-3 min-w-0">
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Full Name
                </span>
                <p className="text-base font-extrabold text-slate-900 dark:text-white capitalize mt-0.5 break-words">
                  {user.name}
                </p>
              </div>

              <div className="space-y-2">
                {/* Full School ID Box without truncation */}
                <div className="bg-slate-50 dark:bg-slate-950 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 min-w-0">
                  <span className="text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                    School ID / Username
                  </span>
                  <span className="text-xs font-mono font-bold text-slate-900 dark:text-slate-100 block mt-0.5 select-all break-all">
                    {displayLoginId}
                  </span>
                </div>

                {/* Password Box */}
                <div className="bg-slate-50 dark:bg-slate-950 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800 min-w-0">
                  <span className="text-[9px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                    Account Password / PIN
                  </span>
                  <span
                    className={cn(
                      'text-xs font-mono font-bold block mt-0.5 select-all break-all',
                      hasConfiguredCredentials
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    )}
                  >
                    {displayPassword}
                  </span>
                </div>
              </div>

              {isParentPortalRole && (
                <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/70 px-3 py-2 text-[11px] text-emerald-900 dark:text-emerald-200 leading-snug">
                  <span className="font-bold">Easy Login (Registered Phone + Child RegNo):</span>{' '}
                  Parents can sign in anytime on the Parent Portal using their registered phone
                  {contactPhone ? ` (${contactPhone})` : ''} and Child RegNo
                  {user.regNo ? ` (${user.regNo})` : ''} without needing a plaintext password.
                </div>
              )}

              {/* Extra Info */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300 pt-0.5">
                {classNameTitle && (
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-500 dark:text-slate-400">Class: </span>
                    <span className="font-bold text-slate-800 dark:text-slate-200 break-words">{classNameTitle}</span>
                  </div>
                )}
                {contactPhone && (
                  <div className="min-w-0">
                    <span className="font-semibold text-slate-500 dark:text-slate-400">Contact: </span>
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 break-all">{contactPhone}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Compact High-Tech QR Code Frame (Right 5 Cols) */}
            <div className="sm:col-span-5 w-full flex flex-col items-center justify-center p-3.5 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-center min-w-0">
              <div className="bg-white p-2 rounded-xl shadow-xs border border-slate-100 max-w-full">
                <QRCodeSVG
                  value={tokenBundle}
                  size={112}
                  level="M"
                  includeMargin={false}
                  className="max-w-full h-auto"
                />
              </div>
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mt-2 flex items-center gap-1">
                <QrCode className="h-3.5 w-3.5 text-indigo-500 shrink-0" /> Scan in App
              </span>
            </div>

          </div>

          {/* Quick Credentials Copy Footer */}
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all min-w-0 flex-1">
              Login ID: {displayLoginId} &bull; PIN: {displayPin}
            </span>
            <button
              type="button"
              onClick={handleCopyToken}
              className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-bold inline-flex items-center gap-1 shrink-0 min-h-[44px] px-2.5 rounded-lg hover:bg-indigo-50 dark:hover:bg-indigo-950/30 transition-colors"
            >
              {copiedToken ? <Check className="h-3.5 w-3.5 text-emerald-500 shrink-0" /> : <Copy className="h-3.5 w-3.5 shrink-0" />}
              {copiedToken ? 'Copied' : hasRecoverableCredential ? 'Copy ID & PIN' : 'Copy Login ID'}
            </button>
          </div>
        </div>

        {/* Hashed Credential Notice + Link to Security Modal */}
        {!hasRecoverableCredential && (
          <div
            className={cn(
              'rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs',
              hasConfiguredCredentials
                ? 'border-emerald-200/90 dark:border-emerald-800/70 bg-emerald-50/60 dark:bg-emerald-950/25'
                : 'border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30'
            )}
          >
            <p
              className={cn(
                'leading-snug',
                hasConfiguredCredentials
                  ? 'text-slate-700 dark:text-slate-200'
                  : 'text-amber-900 dark:text-amber-200'
              )}
            >
              {hasConfiguredCredentials
                ? "This user's password/PIN is already configured and stored securely via one-way encryption. Plaintext passwords are only shown immediately at creation time. Issue a new temporary password via Security Reset only if the user forgot theirs."
                : 'No password or PIN is currently configured for this user. Set initial login credentials via Security Reset before sharing this slip.'}
            </p>
            {onOpenSecurity && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onClose();
                  onOpenSecurity(user);
                }}
                className={cn(
                  'w-full sm:w-auto min-h-[44px] h-auto py-2 px-3 rounded-xl bg-white dark:bg-slate-900 font-bold text-xs shrink-0 flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight',
                  hasConfiguredCredentials
                    ? 'border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
                    : 'border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200'
                )}
              >
                <Shield className="h-3.5 w-3.5 shrink-0" />
                Open Security Reset
              </Button>
            )}
          </div>
        )}
      </div>
    </AppModal>
  );
}
