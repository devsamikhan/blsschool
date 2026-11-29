import React, { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import { 
  Check, Copy, Printer, Share2, ShieldCheck, 
  Smartphone, User as UserIcon, Lock, Sparkles, KeyRound, QrCode
} from 'lucide-react';
import { toast } from 'sonner';
import { User } from '@/types';
import { cn } from '@/lib/utils';

interface UserWelcomeSlipModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User | null;
  tokenBundle: string;
  password?: string;
  classNameTitle?: string;
}

export function UserWelcomeSlipModal({
  isOpen,
  onClose,
  user,
  tokenBundle,
  password = 'welcome123',
  classNameTitle,
}: UserWelcomeSlipModalProps) {
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);

  if (!user) return null;

  const roleTitle = user.role.charAt(0).toUpperCase() + user.role.slice(1);
  const displayPassword = password || 'welcome123';

  // Clean WhatsApp & Share Text
  const shareMessage = `🏫 *BLS ESAKHEL — Official Access Pass*
👤 Name: ${user.name}
🏷️ Role: ${roleTitle}
🆔 School ID: ${user.schoolId}
🔑 Password: ${displayPassword}
${classNameTitle ? `📚 Class: ${classNameTitle}\n` : ''}
📲 *Activation Token Bundle:*
${tokenBundle}

📱 *How to Login:* Open BLS School App, scan the QR code or enter School ID & Password.`;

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
      await navigator.clipboard.writeText(tokenBundle);
      setCopiedToken(true);
      toast.success('Token bundle copied!');
      setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      toast.error('Failed to copy token');
    }
  };

  const handleWhatsApp = () => {
    const cleanPhone = user.phone ? user.phone.replace(/[^0-9]/g, '') : '';
    const encoded = encodeURIComponent(shareMessage);
    const targetUrl = cleanPhone && cleanPhone.length >= 10
      ? `https://api.whatsapp.com/send?phone=${cleanPhone.startsWith('92') ? cleanPhone : `92${cleanPhone.replace(/^0/, '')}`}&text=${encoded}`
      : `https://api.whatsapp.com/send?text=${encoded}`;
    window.open(targetUrl, '_blank');
  };

  const roleBadgeStyle = {
    admin: 'bg-purple-50 text-purple-700 dark:bg-purple-950/50 dark:text-purple-300 border-purple-200',
    teacher: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border-emerald-200',
    student: 'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 border-blue-200',
    principal: 'bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200',
    accountant: 'bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300 border-teal-200',
    parent: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200',
  }[user.role] || 'bg-slate-100 text-slate-700 border-slate-200';

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title="Official Access Pass & Login Slip"
      subtitle="Signed credentials ready for student or staff login."
      maxWidth="lg"
    >
      <div className="space-y-4 pt-1">
        {/* Printable Pass Card */}
        <div 
          id="printable-slip-card"
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xs space-y-4 text-slate-900 dark:text-white"
        >
          {/* Card Header */}
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-white p-1 border border-slate-200 dark:border-slate-700 shadow-xs flex items-center justify-center shrink-0">
                <img src="/assets/logo.png" alt="BLS Logo" className="h-full w-full object-contain" />
              </div>
              <div>
                <h4 className="font-extrabold text-sm text-slate-900 dark:text-white flex items-center gap-1.5 leading-tight">
                  BLS Esakhel <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                </h4>
                <p className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider mt-0.5">
                  21st Century Skills &bull; Access Pass
                </p>
              </div>
            </div>
            <span className={cn("text-[10px] font-extrabold uppercase px-2.5 py-1 rounded-lg border", roleBadgeStyle)}>
              {user.role}
            </span>
          </div>

          {/* Card Content (Details on Left + Compact QR on Right) */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 sm:gap-5 items-center">
            
            {/* User Credentials (Left 7 Cols) */}
            <div className="sm:col-span-7 space-y-3">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Full Name
                </span>
                <p className="text-base font-extrabold text-slate-900 dark:text-white capitalize mt-0.5">
                  {user.name}
                </p>
              </div>

              <div className="space-y-2">
                {/* Full School ID Box without truncation */}
                <div className="bg-slate-50 dark:bg-slate-950 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block">
                    School ID / Username
                  </span>
                  <span className="text-xs font-mono font-bold text-slate-900 dark:text-slate-100 block mt-0.5 select-all">
                    {user.schoolId}
                  </span>
                </div>

                {/* Password Box */}
                <div className="bg-slate-50 dark:bg-slate-950 p-2.5 rounded-xl border border-slate-200/80 dark:border-slate-800">
                  <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400 block">
                    Account Password
                  </span>
                  <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400 block mt-0.5 select-all">
                    {displayPassword}
                  </span>
                </div>
              </div>

              {/* Extra Info */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300 pt-0.5">
                {classNameTitle && (
                  <div>
                    <span className="font-semibold text-slate-400">Class: </span>
                    <span className="font-bold text-slate-800 dark:text-slate-200">{classNameTitle}</span>
                  </div>
                )}
                {user.phone && (
                  <div>
                    <span className="font-semibold text-slate-400">Phone: </span>
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">{user.phone}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Compact High-Tech QR Code Frame (Right 5 Cols) */}
            <div className="sm:col-span-5 flex flex-col items-center justify-center p-3.5 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-center">
              <div className="bg-white p-2 rounded-xl shadow-xs border border-slate-100">
                <QRCodeSVG
                  value={tokenBundle}
                  size={112}
                  level="M"
                  includeMargin={false}
                />
              </div>
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mt-2 flex items-center gap-1">
                <QrCode className="h-3.5 w-3.5 text-indigo-500" /> Scan in App
              </span>
            </div>

          </div>

          {/* Quick Token Copy Footer */}
          <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
            <span className="text-[11px] font-mono text-slate-400 truncate max-w-[240px] sm:max-w-[320px]">
              Token: {tokenBundle.substring(0, 28)}...
            </span>
            <button
              type="button"
              onClick={handleCopyToken}
              className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-bold flex items-center gap-1 shrink-0 ml-2"
            >
              {copiedToken ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedToken ? 'Copied' : 'Copy Token'}
            </button>
          </div>
        </div>

        {/* 2-Tier Action Controls Grid (Zero Horizontal Cramping) */}
        <div className="space-y-2 pt-1">
          {/* Primary WhatsApp Share (Full Width) */}
          <Button
            type="button"
            onClick={handleWhatsApp}
            className="w-full h-11 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm flex items-center justify-center gap-2"
          >
            <Share2 className="h-4 w-4" /> Send Login Pass via WhatsApp
          </Button>

          {/* Secondary Actions: Copy & Print */}
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              onClick={handleCopyAll}
              variant="outline"
              className="h-10 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5"
            >
              {copiedAll ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4 text-indigo-500" />}
              {copiedAll ? 'Copied Details!' : 'Copy Full Details'}
            </Button>

            <Button
              type="button"
              onClick={() => window.print()}
              variant="outline"
              className="h-10 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5"
            >
              <Printer className="h-4 w-4 text-slate-500" /> Print Joining Slip
            </Button>
          </div>
        </div>
      </div>
    </AppModal>
  );
}
