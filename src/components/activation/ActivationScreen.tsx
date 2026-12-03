import React, { useState } from 'react';
import { useActivation } from '@/contexts/ActivationContext';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  ShieldCheck, KeyRound, Cpu, Lock,
  Sparkles, CheckCircle2, ArrowRight, Laptop, Smartphone, AlertCircle, Crown, ClipboardPaste,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useNavigate } from 'react-router-dom';
import { ILLUSTRATION_ASSETS } from '@/components/ui/RoleIllustration';
import { toast } from 'sonner';

type QuickActivationRole = 'admin' | 'teacher' | 'parent' | 'principal' | 'accountant';

export function ActivationScreen() {
  const { activateDevice, generateToken } = useActivation();
  const { login } = useAuth();
  const navigate = useNavigate();
  const [tokenInput, setTokenInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedRole, setSelectedRole] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleActivate = async (tokenToUse?: string) => {
    const raw = tokenToUse || tokenInput;
    if (!raw.trim()) {
      const msg = 'Please paste a valid provisioning token bundle before unlocking.';
      setErrorMessage(msg);
      toast.error(msg);
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const success = await activateDevice(raw.trim());
      if (success) {
        navigate('/login');
      } else {
        const msg = 'Activation failed. Please verify the provisioning token bundle and try again.';
        setErrorMessage(msg);
        toast.error(msg);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Unable to verify activation token.';
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleQuickActivate = async (role: QuickActivationRole) => {
    setErrorMessage(null);
    setIsSubmitting(true);
    setSelectedRole(role);
    const mockNames: Record<QuickActivationRole, string> = {
      admin: 'Institutional Root Administrator',
      teacher: 'Senior Faculty Member',
      parent: 'Parent Guardian',
      principal: 'School Principal',
      accountant: 'Senior Accountant',
    };
    const mockIds: Record<QuickActivationRole, string> = {
      admin: 'ADM001',
      teacher: 'TCH001',
      parent: 'PAR001',
      principal: 'PRN001',
      accountant: 'ACC001',
    };

    try {
      const token = await generateToken({
        schoolId: 'BLS-ESAKHEL-01',
        userId: mockIds[role],
        name: mockNames[role],
        role,
        permissions: ['all'],
        validityDays: 365,
      });

      setTokenInput(token);
      const activated = await activateDevice(token);
      if (activated) {
        try {
          await login(mockIds[role], 'welcome123');
          navigate(`/${role}/dashboard`, { replace: true });
        } catch {
          navigate('/login');
        }
      } else {
        const msg = `Quick provisioning failed for ${role} node.`;
        setErrorMessage(msg);
        toast.error(msg);
      }
    } catch (e) {
      console.error('Quick activation failed:', e);
      const msg = e instanceof Error ? e.message : 'Quick node provisioning failed.';
      setErrorMessage(msg);
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
      setSelectedRole(null);
    }
  };

  const handlePasteToken = async () => {
    setErrorMessage(null);
    try {
      const clip = await navigator.clipboard.readText();
      if (clip && clip.trim()) {
        setTokenInput(clip.trim());
        toast.success('Provisioning token pasted from clipboard.');
      } else {
        const msg = 'Clipboard is empty. Copy your activation bundle first or paste manually.';
        setErrorMessage(msg);
        toast.error(msg);
      }
    } catch {
      const msg = 'Clipboard access denied. Please paste manually using Ctrl + V.';
      setErrorMessage(msg);
      toast.error(msg);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col justify-center items-center overflow-x-clip py-6 pt-safe pb-safe p-3 sm:p-6 relative">
      {/* Background Ambience */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-indigo-600/15 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-10 right-10 w-72 h-72 bg-blue-600/10 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-xl bg-slate-900/90 border border-slate-800 rounded-2xl sm:rounded-3xl p-4 sm:p-8 shadow-2xl backdrop-blur-xl relative z-10 space-y-4 sm:space-y-6">
        {/* Device Activation Visual Strip */}
        <div className="relative h-24 sm:h-28 w-full rounded-2xl overflow-hidden border border-slate-800 bg-slate-950">
          <img
            src={ILLUSTRATION_ASSETS.auth}
            alt="BLS Esakhel Device Provisioning"
            className="w-full h-full object-cover opacity-85"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-900 via-slate-900/45 to-transparent" />
          <div className="absolute bottom-2.5 left-3 right-3 flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-slate-950/80 backdrop-blur-md border border-slate-700/70 text-[10px] font-bold uppercase tracking-wider text-indigo-300">
              <Lock className="h-3 w-3 text-emerald-400 shrink-0" /> Hardware Key Provisioning
            </span>
            <span className="text-[10px] font-mono text-emerald-300 bg-slate-950/75 px-2 py-0.5 rounded-md border border-emerald-800/60">
              Ed25519 Ready
            </span>
          </div>
        </div>

        {/* Official School Emblem Header */}
        <div className="text-center space-y-3">
          <div className="relative inline-block">
            <div className="h-20 w-20 sm:h-24 sm:w-24 rounded-2xl bg-white p-2.5 shadow-xl border-2 border-indigo-500/40 mx-auto flex items-center justify-center">
              <img 
                src="/assets/logo.png" 
                alt="BLS School Emblem" 
                className="h-full w-full object-contain"
                onError={(e) => {
                  (e.target as HTMLElement).style.display = 'none';
                }}
              />
            </div>
            <span className="absolute -bottom-1 -right-1 bg-indigo-600 text-[10px] font-extrabold px-2 py-0.5 rounded-full text-white border border-slate-900 shadow-xs">
              OFFICIAL
            </span>
          </div>

          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              BLS ESAKHEL
            </h1>
            <p className="text-xs sm:text-sm font-semibold text-indigo-400 uppercase tracking-wider mt-0.5">
              21st Century Skills & LMS Ecosystem
            </p>
            <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
              Zero-Trust Local-First Node &bull; Authenticate below to initialize this device.
            </p>
          </div>
        </div>

        {/* PROMINENT ROOT ADMIN ONE-CLICK LOGIN BUTTON */}
        <div className="p-4 rounded-2xl bg-gradient-to-r from-indigo-950/80 via-slate-900 to-indigo-950/80 border border-indigo-500/50 shadow-lg space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-2">
              <Crown className="h-5 w-5 text-amber-400 animate-pulse shrink-0" />
              <span className="text-xs font-bold uppercase tracking-wider text-amber-300">
                Master Node Access
              </span>
            </div>
            <span className="text-[10px] font-mono text-slate-400">ID: ADM001</span>
          </div>
          <Button
            type="button"
            onClick={() => handleQuickActivate('admin')}
            disabled={isSubmitting}
            className="w-full min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-500 hover:to-blue-500 text-white font-extrabold text-sm shadow-md flex items-center justify-center gap-2 whitespace-normal text-center leading-tight active:scale-[0.99] transition-all"
          >
            <Sparkles className="h-4 w-4 text-amber-300 shrink-0" />
            <span>{isSubmitting && selectedRole === 'admin' ? 'Booting Master Admin Node...' : 'Boot / Login as Root Admin (Master)'}</span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </Button>
        </div>

        {/* Inline Error Feedback */}
        {errorMessage && (
          <div
            role="alert"
            className="rounded-xl bg-rose-950/60 border border-rose-500/40 px-3.5 py-2.5 flex items-start gap-2.5 text-rose-200 text-xs font-medium"
          >
            <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
            <span className="min-w-0 break-words">{errorMessage}</span>
          </div>
        )}

        {/* Token Input Card */}
        <div className="space-y-3 bg-slate-950/60 p-4 rounded-2xl border border-slate-800/80">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <label
              htmlFor="activation-token-input"
              className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5"
            >
              <KeyRound className="h-3.5 w-3.5 text-indigo-400 shrink-0" /> Or Paste Provisioning Token
            </label>
            <button
              type="button"
              onClick={handlePasteToken}
              className="min-h-[44px] h-auto py-2.5 px-3 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/30 text-xs text-indigo-300 hover:text-indigo-200 font-semibold inline-flex items-center justify-center gap-1.5 whitespace-normal text-center leading-tight transition-colors w-full min-[360px]:w-auto"
            >
              <ClipboardPaste className="h-3.5 w-3.5 shrink-0" />
              Paste from Clipboard
            </button>
          </div>

          <textarea
            id="activation-token-input"
            rows={3}
            value={tokenInput}
            onChange={(e) => {
              setTokenInput(e.target.value);
              if (errorMessage) setErrorMessage(null);
            }}
            spellCheck={false}
            placeholder='Paste Ed25519 or JSON activation bundle provided by School Admin (e.g. {"payload_b64":"...","signature":"..."})'
            className="w-full bg-slate-900 border border-slate-700/80 rounded-xl p-3 text-sm font-mono text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 resize-none transition-colors"
          />

          <Button
            type="button"
            onClick={() => handleActivate()}
            disabled={isSubmitting || !tokenInput.trim()}
            className="w-full min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-2 whitespace-normal text-center leading-tight"
          >
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>{isSubmitting && !selectedRole ? 'Verifying Ed25519 Signature...' : 'Verify Signature & Unlock Node'}</span>
          </Button>
        </div>

        {/* Other Role Nodes Quick Provisioning */}
        <div className="space-y-2.5 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
              Provision other device roles:
            </span>
            <span className="text-[10px] text-emerald-400 font-mono flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3 shrink-0" /> Ed25519 Signed
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => handleQuickActivate('teacher')}
              disabled={isSubmitting}
              className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl bg-slate-950/60 border border-slate-800 hover:border-indigo-500/50 hover:bg-slate-800/40 whitespace-normal text-center transition-all group active:scale-[0.98]"
            >
              <div className="flex items-center justify-center gap-1.5">
                <span className="text-xs font-bold text-slate-100 group-hover:text-white">Teacher Node</span>
                <Laptop className="h-3.5 w-3.5 text-slate-400 group-hover:text-indigo-400 shrink-0" />
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">Attendance &amp; Class Diary</p>
            </button>

            <button
              type="button"
              onClick={() => handleQuickActivate('parent')}
              disabled={isSubmitting}
              className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl bg-slate-950/60 border border-slate-800 hover:border-indigo-500/50 hover:bg-slate-800/40 whitespace-normal text-center transition-all group active:scale-[0.98]"
            >
              <div className="flex items-center justify-center gap-1.5">
                <span className="text-xs font-bold text-slate-100 group-hover:text-white">Parent Node</span>
                <Smartphone className="h-3.5 w-3.5 text-slate-400 group-hover:text-indigo-400 shrink-0" />
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">Diary, Fees &amp; Alerts</p>
            </button>

            <button
              type="button"
              onClick={() => handleQuickActivate('principal')}
              disabled={isSubmitting}
              className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl bg-slate-950/60 border border-slate-800 hover:border-indigo-500/50 hover:bg-slate-800/40 whitespace-normal text-center transition-all group active:scale-[0.98]"
            >
              <div className="flex items-center justify-center gap-1.5">
                <span className="text-xs font-bold text-slate-100 group-hover:text-white">Principal Node</span>
                <ShieldCheck className="h-3.5 w-3.5 text-slate-400 group-hover:text-indigo-400 shrink-0" />
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">Academic Oversight</p>
            </button>

            <button
              type="button"
              onClick={() => handleQuickActivate('accountant')}
              disabled={isSubmitting}
              className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl bg-slate-950/60 border border-slate-800 hover:border-indigo-500/50 hover:bg-slate-800/40 whitespace-normal text-center transition-all group active:scale-[0.98]"
            >
              <div className="flex items-center justify-center gap-1.5">
                <span className="text-xs font-bold text-slate-100 group-hover:text-white">Accountant Node</span>
                <Cpu className="h-3.5 w-3.5 text-slate-400 group-hover:text-indigo-400 shrink-0" />
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">Fee Ledger &amp; Cash</p>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
