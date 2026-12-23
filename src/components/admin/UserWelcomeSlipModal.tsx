import { useEffect, useState } from 'react';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  Lock,
  Phone,
  Printer,
  Share2,
  Shield,
  ShieldCheck,
  Calendar,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { User } from '@/types';
import { cn } from '@/lib/utils';
import { formatPkPhone } from '@/lib/phoneUtils';
import { openWhatsApp } from '@/lib/whatsapp';
import { getActiveTenantRecord } from '@/lib/saas/tenantManager';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { formatRoleLabel, resolveCurrentPrintActor } from '@/lib/pdf/pythonPrintClient';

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

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatIssuedDate(dateInput?: string): string {
  const parsed = dateInput ? new Date(dateInput) : new Date();
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function getRolePrintColors(role: string): { bg: string; fg: string; border: string } {
  switch (role) {
    case 'admin':
      return { bg: '#f5f3ff', fg: '#6d28d9', border: '#ddd6fe' };
    case 'teacher':
      return { bg: '#ecfdf5', fg: '#047857', border: '#a7f3d0' };
    case 'student':
      return { bg: '#eff6ff', fg: '#1d4ed8', border: '#bfdbfe' };
    case 'principal':
      return { bg: '#fffbeb', fg: '#b45309', border: '#fde68a' };
    case 'vice_principal':
      return { bg: '#f0fdfa', fg: '#0f766e', border: '#99f6e4' };
    case 'accountant':
      return { bg: '#f0fdfa', fg: '#0f766e', border: '#99f6e4' };
    default:
      return { bg: '#f1f5f9', fg: '#334155', border: '#cbd5e1' };
  }
}

export function UserWelcomeSlipModal({
  isOpen,
  onClose,
  user,
  password = '',
  schoolName,
  classNameTitle,
  onOpenSecurity,
}: UserWelcomeSlipModalProps) {
  const [copiedId, setCopiedId] = useState(false);
  const [copiedPass, setCopiedPass] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);
  const [showPassword, setShowPassword] = useState(true);
  const [logoFailed, setLogoFailed] = useState(false);

  useEffect(() => {
    setCopiedId(false);
    setCopiedPass(false);
    setCopiedToken(false);
    setCopiedAll(false);
    setShowPassword(true);
    setLogoFailed(false);
  }, [isOpen, user?.id]);

  if (!user) return null;

  const resolvedSchoolName = (schoolName || getActiveTenantRecord().schoolName || 'BLS School').trim();
  const roleTitle = formatRoleLabel(user.role);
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
      ? user.pin!.trim()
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

  const issuedDateLabel = formatIssuedDate();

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
📲 *How to Login:* Open ${resolvedSchoolName} App, pick ${isParentPortalRole ? 'Parent Portal' : 'Staff & Admin'}, and enter your Login ID / Phone with Password or PIN.${parentEasyLoginNote}`;

  const copyText = async (
    value: string,
    setFlag: (v: boolean) => void,
    successMessage: string
  ) => {
    try {
      await navigator.clipboard.writeText(value);
      setFlag(true);
      toast.success(successMessage);
      setTimeout(() => setFlag(false), 2000);
    } catch {
      toast.error('Failed to copy');
    }
  };

  const handleCopyId = () => copyText(displayLoginId, setCopiedId, 'Login ID copied!');
  const handleCopyPass = () => copyText(displayPassword, setCopiedPass, 'Password / PIN copied!');
  const handleCopyAll = () => copyText(shareMessage, setCopiedAll, 'Login details copied to clipboard!');
  const handleCopyQuickCredentials = () =>
    copyText(
      hasRecoverableCredential ? `${displayLoginId} | ${displayPin}` : displayLoginId,
      setCopiedToken,
      hasRecoverableCredential ? 'ID & PIN copied!' : 'Login ID copied!'
    );

  const handleWhatsApp = () => {
    void openWhatsApp({
      phone: contactPhone,
      message: shareMessage,
      recipientName: user.name,
    });
  };

  const handlePrintSlip = () => {
    const actor = resolveCurrentPrintActor();
    const issuedByLabel =
      actor?.name && actor.name !== 'BLS Staff'
        ? `${actor.name} (${actor.roleLabel})`
        : 'School Administration';

    const rawOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    const safeBaseTag = /^https?:\/\//i.test(rawOrigin)
      ? `<base href="${escapeHtml(rawOrigin)}/" />`
      : '';
    const safeSchool = escapeHtml(resolvedSchoolName);
    const safeSchoolInitials = escapeHtml(
      resolvedSchoolName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() || '')
        .join('') || 'BL'
    );
    const safeName = escapeHtml(user.name);
    const safeRoleTitle = escapeHtml(roleTitle);
    const safeId = escapeHtml(displayLoginId);
    const safePass = escapeHtml(displayPassword);
    const safePhone = escapeHtml(contactPhone);
    const safeClass = escapeHtml(classNameTitle || '');
    const safeRegNo = escapeHtml(user.regNo || '');
    const safeIssuedDate = escapeHtml(issuedDateLabel);
    const safeIssuedBy = escapeHtml(issuedByLabel);
    const portalLabel = isParentPortalRole ? 'Parent Portal' : 'Staff & Admin';
    const roleColors = getRolePrintColors(user.role);

    const passBoxStyle = hasRecoverableCredential
      ? 'background:#ecfdf5;border:1px solid #a7f3d0;'
      : hasConfiguredCredentials
        ? 'background:#f8fafc;border:1px solid #cbd5e1;'
        : 'background:#fffbeb;border:1px solid #fcd34d;';
    const passTextColor = hasRecoverableCredential
      ? '#065f46'
      : hasConfiguredCredentials
        ? '#334155'
        : '#92400e';
    const passTag = !hasPlaintextPassword && hasPlaintextPin
      ? '<span class="pin-chip">PIN</span>'
      : '';

    const parentEasyLoginHtml = isParentPortalRole
      ? `
        <div class="easy-login">
          <strong>Easy Login (Parent Portal):</strong>
          Parents can sign in anytime using Registered Phone${safePhone ? ` (<strong>${safePhone}</strong>)` : ''}
          and Child RegNo${safeRegNo ? ` (<strong>${safeRegNo}</strong>)` : ''} without needing a plaintext password.
        </div>`
      : '';

    const metaItems: string[] = [];
    if (safePhone) {
      metaItems.push(`<div class="meta-item"><span class="meta-label">Contact</span><span class="meta-value mono">${safePhone}</span></div>`);
    }
    if (safeClass) {
      metaItems.push(`<div class="meta-item"><span class="meta-label">Class</span><span class="meta-value">${safeClass}</span></div>`);
    }
    metaItems.push(`<div class="meta-item"><span class="meta-label">Issued</span><span class="meta-value mono">${safeIssuedDate}</span></div>`);

    const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    ${safeBaseTag}
    <title>Official Access Pass - ${safeName} (${safeId})</title>
    <style>
      @page { size: A4 portrait; margin: 14mm; }
      * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      body {
        margin: 0;
        padding: 24px 16px;
        background: #f8fafc;
        color: #0f172a;
        font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        line-height: 1.4;
      }
      .slip-card {
        max-width: 680px;
        margin: 0 auto;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 14px;
        overflow: hidden;
      }
      .accent-bar {
        height: 6px;
        width: 100%;
        background: linear-gradient(90deg, #059669 0%, #10b981 50%, #334155 100%);
      }
      .slip-body {
        padding: 24px 28px;
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        padding-bottom: 18px;
        border-bottom: 1px solid #e2e8f0;
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
      }
      .logo-box {
        width: 48px;
        height: 48px;
        border-radius: 10px;
        border: 1px solid #e2e8f0;
        background: #ffffff;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 4px;
        flex-shrink: 0;
        font-weight: 800;
        font-size: 14px;
        color: #047857;
      }
      .logo-box img {
        width: 100%;
        height: 100%;
        object-fit: contain;
        display: block;
      }
      .school-name {
        font-size: 18px;
        font-weight: 800;
        color: #0f172a;
        letter-spacing: -0.02em;
        margin: 0;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .verified-badge {
        display: inline-block;
        font-size: 9px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: #047857;
        background: #ecfdf5;
        border: 1px solid #a7f3d0;
        padding: 2px 6px;
        border-radius: 999px;
      }
      .subtitle {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.14em;
        color: #059669;
        margin: 3px 0 0;
      }
      .badges {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        justify-content: flex-end;
      }
      .role-pill {
        font-size: 10px;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        padding: 5px 11px;
        border-radius: 999px;
        border: 1px solid ${roleColors.border};
        background: ${roleColors.bg};
        color: ${roleColors.fg};
        white-space: nowrap;
      }
      .class-pill {
        font-size: 10px;
        font-weight: 700;
        padding: 5px 10px;
        border-radius: 999px;
        border: 1px solid #e2e8f0;
        background: #f8fafc;
        color: #334155;
        white-space: nowrap;
      }
      .identity {
        padding: 18px 0;
        border-bottom: 1px solid #f1f5f9;
      }
      .field-label {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.1em;
        color: #64748b;
        margin-bottom: 4px;
      }
      .full-name {
        font-size: 24px;
        font-weight: 800;
        color: #0f172a;
        letter-spacing: -0.025em;
        margin: 0;
        text-transform: capitalize;
      }
      .meta-row {
        display: flex;
        flex-wrap: wrap;
        gap: 10px 24px;
        margin-top: 12px;
      }
      .meta-item {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
      }
      .meta-label {
        color: #64748b;
        font-weight: 600;
      }
      .meta-value {
        color: #1e293b;
        font-weight: 700;
      }
      .mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-variant-numeric: tabular-nums;
      }
      .cred-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 14px;
        margin-top: 18px;
      }
      .cred-box {
        border-radius: 10px;
        padding: 14px 16px;
        min-width: 0;
      }
      .cred-id {
        background: #f8fafc;
        border: 1px solid #cbd5e1;
      }
      .cred-value {
        font-size: 16px;
        font-weight: 800;
        letter-spacing: 0.01em;
        word-break: break-all;
        margin-top: 2px;
      }
      .pin-chip {
        display: inline-block;
        font-size: 9px;
        font-weight: 800;
        letter-spacing: 0.06em;
        background: #d1fae5;
        color: #065f46;
        padding: 1px 5px;
        border-radius: 4px;
        margin-left: 6px;
        vertical-align: middle;
      }
      .easy-login {
        margin-top: 14px;
        padding: 10px 14px;
        border-radius: 10px;
        background: #ecfdf5;
        border: 1px solid #a7f3d0;
        font-size: 11px;
        color: #065f46;
        line-height: 1.45;
      }
      .steps-strip {
        margin-top: 18px;
        padding: 12px 14px;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 10px;
      }
      .steps-title {
        font-size: 10px;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: #475569;
        margin-bottom: 8px;
      }
      .steps-grid {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 12px;
      }
      .step {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        font-size: 11px;
        color: #334155;
      }
      .step-num {
        width: 18px;
        height: 18px;
        border-radius: 999px;
        background: #0f172a;
        color: #ffffff;
        font-size: 10px;
        font-weight: 800;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        margin-top: 1px;
      }
      .step strong {
        display: block;
        color: #0f172a;
        font-size: 11px;
      }
      .security-note {
        margin-top: 14px;
        font-size: 10.5px;
        color: #475569;
        background: #ffffff;
        border-left: 3px solid #059669;
        padding: 6px 10px;
      }
      .sig-footer {
        display: grid;
        grid-template-columns: 1.2fr 0.8fr 1fr;
        gap: 18px;
        margin-top: 24px;
        padding-top: 16px;
        border-top: 1px dashed #cbd5e1;
        align-items: end;
      }
      .sig-block .meta-label {
        font-size: 9.5px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        display: block;
        margin-bottom: 4px;
      }
      .sig-value {
        font-size: 11.5px;
        font-weight: 700;
        color: #0f172a;
      }
      .sig-line {
        border-top: 1px solid #64748b;
        padding-top: 4px;
        font-size: 9.5px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.08em;
        color: #64748b;
        text-align: center;
        margin-top: 22px;
      }
      @media print {
        body { background: #ffffff; padding: 0; }
        .slip-card { border-color: #94a3b8; }
      }
    </style>
  </head>
  <body>
    <div class="slip-card">
      <div class="accent-bar"></div>
      <div class="slip-body">
        <div class="header">
          <div class="brand">
            <div class="logo-box">
              <img
                src="/assets/logo.png"
                alt="${safeSchool} Logo"
                data-fallback="${safeSchoolInitials}"
                onerror="this.parentElement.textContent=this.getAttribute('data-fallback');"
              />
            </div>
            <div>
              <h1 class="school-name">
                ${safeSchool}
                <span class="verified-badge">&#10003; Verified</span>
              </h1>
              <p class="subtitle">Official Access Pass &bull; ${safeRoleTitle} Login Slip</p>
            </div>
          </div>
          <div class="badges">
            <span class="role-pill">${safeRoleTitle}</span>
            ${safeClass ? `<span class="class-pill">${safeClass}</span>` : ''}
          </div>
        </div>

        <div class="identity">
          <div class="field-label">Full Name</div>
          <h2 class="full-name">${safeName}</h2>
          <div class="meta-row">${metaItems.join('')}</div>
        </div>

        <div class="cred-grid">
          <div class="cred-box cred-id">
            <div class="field-label">Login ID / Username</div>
            <div class="cred-value mono" style="color:#0f172a;">${safeId}</div>
          </div>
          <div class="cred-box" style="${passBoxStyle}">
            <div class="field-label">Account Password / PIN${passTag}</div>
            <div class="cred-value mono" style="color:${passTextColor};">${safePass}</div>
          </div>
        </div>

        ${parentEasyLoginHtml}

        <div class="steps-strip">
          <div class="steps-title">How to Sign In</div>
          <div class="steps-grid">
            <div class="step">
              <span class="step-num">1</span>
              <div><strong>Open Portal</strong>Launch ${safeSchool} app or web portal.</div>
            </div>
            <div class="step">
              <span class="step-num">2</span>
              <div><strong>Select Role</strong>Tap <em>${portalLabel}</em> on the login screen.</div>
            </div>
            <div class="step">
              <span class="step-num">3</span>
              <div><strong>Enter Access</strong>Use your Login ID &amp; Password / PIN above.</div>
            </div>
          </div>
        </div>

        <div class="security-note">
          <strong>Confidential:</strong> Change your temporary password after first login. Do not share these credentials publicly.
        </div>

        <div class="sig-footer">
          <div class="sig-block">
            <span class="meta-label">Issued By</span>
            <span class="sig-value">${safeIssuedBy}</span>
          </div>
          <div class="sig-block">
            <span class="meta-label">Date Issued</span>
            <span class="sig-value mono">${safeIssuedDate}</span>
          </div>
          <div class="sig-block">
            <div class="sig-line">Authorized Signature</div>
          </div>
        </div>
      </div>
    </div>
  </body>
</html>`;

    const result = printHtmlContentSafely(html, {
      title: `Official Access Pass - ${user.name} (${displayLoginId})`,
      downloadFallbackFilename: `access_pass_${displayLoginId}.html`,
    });

    if (result.method === 'download') {
      toast.info('Direct print is unavailable on this device — downloaded printable Access Pass HTML. Open it to print.');
    } else if (!result.ok) {
      toast.error('Unable to start printing on this device. Please save or share the Access Pass details.');
    }
  };

  const roleBadgeStyle =
    {
      admin:
        'bg-purple-50 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300 border-purple-200 dark:border-purple-800',
      teacher:
        'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
      student:
        'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 border-blue-200 dark:border-blue-800',
      principal:
        'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200 dark:border-amber-800',
      vice_principal:
        'bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300 border-teal-200 dark:border-teal-800',
      accountant:
        'bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300 border-teal-200 dark:border-teal-800',
      parent:
        'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700',
    }[user.role] ||
    'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';

  const maskedSecret = '•'.repeat(Math.min(Math.max(displayPassword.length, 6), 12));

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
          {copiedAll ? (
            <Check className="h-4 w-4 text-emerald-500 shrink-0" />
          ) : (
            <Copy className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" />
          )}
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
      <div className="space-y-3.5 pt-1">
        {/* Executive QR-Free Access Pass Card */}
        <div
          id="printable-slip-card"
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden text-slate-900 dark:text-white"
        >
          {/* Subtle Top Accent Bar */}
          <div className="h-1.5 w-full bg-gradient-to-r from-emerald-600 via-emerald-500 to-slate-700" />

          <div className="p-4 sm:p-5 space-y-4">
            {/* Header Band */}
            <div className="flex flex-wrap items-start sm:items-center justify-between gap-2.5 border-b border-slate-100 dark:border-slate-800 pb-3.5">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-11 w-11 rounded-xl bg-white dark:bg-slate-950 p-1.5 border border-slate-200 dark:border-slate-700 shadow-xs flex items-center justify-center shrink-0">
                  {logoFailed ? (
                    <GraduationCap className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <img
                      src="/assets/logo.png"
                      alt={`${resolvedSchoolName} Logo`}
                      onError={() => setLogoFailed(true)}
                      className="h-full w-full object-contain"
                    />
                  )}
                </div>
                <div className="min-w-0">
                  <h4 className="font-extrabold text-sm sm:text-[15px] text-slate-900 dark:text-white flex items-center gap-1.5 leading-tight tracking-tight">
                    <span className="truncate">{resolvedSchoolName}</span>
                    <ShieldCheck
                      className="h-4 w-4 text-emerald-500 shrink-0"
                      aria-label="Verified School"
                    />
                  </h4>
                  <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 uppercase tracking-[0.14em] mt-0.5">
                    Official Access Pass
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <span
                  className={cn(
                    'text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-1 rounded-full border',
                    roleBadgeStyle
                  )}
                >
                  {roleTitle}
                </span>
                {classNameTitle && (
                  <span className="text-[10px] font-bold px-2.5 py-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 max-w-[160px] truncate">
                    {classNameTitle}
                  </span>
                )}
              </div>
            </div>

            {/* Identity Row (Full-Width, Balanced) */}
            <div className="space-y-2.5">
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-[0.1em] text-slate-400 dark:text-slate-500 block">
                  Full Name
                </span>
                <p className="text-xl sm:text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white capitalize leading-tight mt-0.5 break-words">
                  {user.name}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                {contactPhone && (
                  <div className="inline-flex items-center gap-1.5 min-w-0">
                    <Phone className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                    <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-200 break-all">
                      {contactPhone}
                    </span>
                  </div>
                )}
                <div className="inline-flex items-center gap-1.5 min-w-0">
                  <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  <span className="text-slate-500 dark:text-slate-400">Issued:</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-700 dark:text-slate-200">
                    {issuedDateLabel}
                  </span>
                </div>
              </div>
            </div>

            {/* Credential Grid (Full-Width 2-Column) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Login ID / Username */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 p-3.5 flex flex-col justify-between gap-2 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400 truncate">
                    Login ID / Username
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyId}
                    aria-label="Copy Login ID"
                    title="Copy Login ID"
                    className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors shrink-0"
                  >
                    {copiedId ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <span className="text-[15px] font-mono font-extrabold tabular-nums text-slate-900 dark:text-slate-100 select-all break-all leading-snug">
                  {displayLoginId}
                </span>
              </div>

              {/* Account Password / PIN */}
              <div
                className={cn(
                  'rounded-xl border p-3.5 flex flex-col justify-between gap-2 min-w-0',
                  hasRecoverableCredential
                    ? 'border-emerald-200/90 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/20'
                    : hasConfiguredCredentials
                      ? 'border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70'
                      : 'border-amber-200 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/25'
                )}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400 inline-flex items-center gap-1 min-w-0 truncate">
                    {!hasPlaintextPassword && hasPlaintextPin ? (
                      <>
                        Account PIN
                        <span className="px-1 py-0.5 rounded text-[8px] font-extrabold bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 leading-none">
                          PIN
                        </span>
                      </>
                    ) : (
                      'Account Password / PIN'
                    )}
                  </span>

                  <div className="flex items-center gap-0.5 shrink-0">
                    {hasRecoverableCredential ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          title={showPassword ? 'Hide password' : 'Show password'}
                          className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-emerald-700/80 hover:text-emerald-900 dark:text-emerald-400 dark:hover:text-emerald-200 hover:bg-emerald-100/80 dark:hover:bg-emerald-900/40 transition-colors"
                        >
                          {showPassword ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={handleCopyPass}
                          aria-label="Copy Password or PIN"
                          title="Copy Password / PIN"
                          className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-emerald-700/80 hover:text-emerald-900 dark:text-emerald-400 dark:hover:text-emerald-200 hover:bg-emerald-100/80 dark:hover:bg-emerald-900/40 transition-colors"
                        >
                          {copiedPass ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </>
                    ) : hasConfiguredCredentials ? (
                      <Lock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                    ) : onOpenSecurity ? (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenSecurity(user);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold bg-amber-100 hover:bg-amber-200/80 dark:bg-amber-900/50 dark:hover:bg-amber-900 text-amber-900 dark:text-amber-200 transition-colors"
                      >
                        <KeyRound className="h-3 w-3" /> Set PIN
                      </button>
                    ) : null}
                  </div>
                </div>

                <span
                  className={cn(
                    'text-[15px] font-mono font-extrabold break-all leading-snug',
                    hasRecoverableCredential
                      ? 'text-emerald-800 dark:text-emerald-300 select-all tabular-nums'
                      : hasConfiguredCredentials
                        ? 'text-xs font-sans font-semibold text-slate-600 dark:text-slate-300'
                        : 'text-xs font-sans font-bold text-amber-800 dark:text-amber-300'
                  )}
                >
                  {hasRecoverableCredential
                    ? showPassword
                      ? displayPassword
                      : maskedSecret
                    : displayPassword}
                </span>
              </div>
            </div>

            {/* Parent Portal Easy Login Info Bar */}
            {isParentPortalRole && (
              <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/70 px-3.5 py-2.5 flex items-start gap-2 text-[11px] text-emerald-900 dark:text-emerald-200 leading-snug">
                <Sparkles className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold">Parent Portal Easy Login:</span>{' '}
                  Sign in directly using Registered Phone
                  {contactPhone ? ` (${contactPhone})` : ''} + Child RegNo
                  {user.regNo ? ` (${user.regNo})` : ''} — no plaintext password needed.
                </div>
              </div>
            )}

            {/* Security & Utility Footer Inside Card */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 min-w-0">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="leading-snug">
                  Confidential &bull; Change temporary password after first login.
                </span>
              </div>
              <button
                type="button"
                onClick={handleCopyQuickCredentials}
                className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800/70 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors shrink-0"
              >
                {copiedToken ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <Copy className="h-3.5 w-3.5 shrink-0" />
                )}
                {copiedToken
                  ? 'Copied'
                  : hasRecoverableCredential
                    ? 'Copy ID & PIN'
                    : 'Copy Login ID'}
              </button>
            </div>
          </div>
        </div>

        {/* Hashed / Unconfigured Credential Notice + Link to Security Modal */}
        {!hasRecoverableCredential && (
          <div
            className={cn(
              'rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs',
              hasConfiguredCredentials || (isParentPortalRole && contactPhone && user.regNo)
                ? 'border-emerald-200/90 dark:border-emerald-800/70 bg-emerald-50/60 dark:bg-emerald-950/25'
                : 'border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30'
            )}
          >
            <p
              className={cn(
                'leading-snug',
                hasConfiguredCredentials || (isParentPortalRole && contactPhone && user.regNo)
                  ? 'text-slate-700 dark:text-slate-200'
                  : 'text-amber-900 dark:text-amber-200'
              )}
            >
              {hasConfiguredCredentials
                ? "This user's password/PIN is already configured and encrypted safely. Nothing needs to be reset after editing their profile — use Reset Password / PIN only if they forgot their credentials."
                : isParentPortalRole && contactPhone && user.regNo
                  ? `Parents can already sign in with Easy Login (${contactPhone} + ${user.regNo}) without resetting a password. Use Reset Password / PIN only if you want to assign an extra PIN or password.`
                  : 'No password or PIN is currently configured for this user. Set initial login credentials via Reset Password / PIN before sharing this slip.'}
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
                  hasConfiguredCredentials || (isParentPortalRole && contactPhone && user.regNo)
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
