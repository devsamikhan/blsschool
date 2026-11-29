import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Button } from '../../components/ui/button';
import {
  AlertCircle,
  ArrowRight,
  Lock,
  User,
  Eye,
  EyeOff,
  ShieldCheck,
  CheckCircle2,
  QrCode,
  KeyRound,
  Copy,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { toast } from 'sonner';

export function Login() {
  const [authMode, setAuthMode] = useState<'credentials' | 'token'>('credentials');
  
  // Credentials Mode State
  const [schoolId, setSchoolId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  
  // Token Mode State
  const [tokenInput, setTokenInput] = useState('');
  const [tokenPreview, setTokenPreview] = useState<{ name?: string; role?: string; schoolId?: string } | null>(null);

  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [cooldown, setCooldown] = useState<number | null>(null);

  const { login, loginWithToken } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const from = location.state?.from?.pathname || null;

  // Inspect token as user types or pastes
  const handleTokenChange = (text: string) => {
    setTokenInput(text);
    setError('');
    const clean = text.trim();
    if (!clean) {
      setTokenPreview(null);
      return;
    }
    try {
      let parsed: any;
      try {
        parsed = JSON.parse(clean);
        if (parsed.payload_b64) parsed = JSON.parse(atob(parsed.payload_b64));
      } catch {
        parsed = JSON.parse(atob(clean));
      }
      if (parsed && (parsed.school_id || parsed.user_id || parsed.schoolId || parsed.userId)) {
        const rawRole = String(parsed.role || 'student').toLowerCase();
        setTokenPreview({
          name: parsed.name || parsed.userName || 'Member',
          role: rawRole === 'student' ? 'PARENT PORTAL (STUDENT PASS)' : rawRole.toUpperCase(),
          schoolId: parsed.school_id || parsed.schoolId || parsed.user_id || parsed.userId,
        });
      } else {
        setTokenPreview(null);
      }
    } catch {
      setTokenPreview(null);
    }
  };

  const handlePasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        handleTokenChange(text);
        toast.success('Token pasted from clipboard');
      }
    } catch {
      toast.error('Please paste manually using Ctrl + V');
    }
  };

  // Standard Credentials Submit
  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const sanitizedId = schoolId.trim().toUpperCase();
    const sanitizedPassword = password.trim();

    if (!sanitizedId || !sanitizedPassword) {
      setError('Please enter a valid School ID / Registration No and Password or PIN.');
      return;
    }

    if (cooldown && Date.now() < cooldown) {
      const remaining = Math.ceil((cooldown - Date.now()) / 1000);
      setError(`Too many attempts. Please wait ${remaining}s.`);
      return;
    }

    setError('');
    setIsLoading(true);

    try {
      await login(sanitizedId, sanitizedPassword);
      const storedUser = localStorage.getItem('bls_user');
      if (storedUser) {
        const user = JSON.parse(storedUser);
        if (from && from !== '/' && from !== '/login') {
          navigate(from, { replace: true });
        } else {
          navigate(`/${user.role}/dashboard`, { replace: true });
        }
      }
    } catch (err: unknown) {
      const newAttempts = attempts + 1;
      setAttempts(newAttempts);

      const errorMessage = err instanceof Error ? err.message : 'Invalid School ID or Password';

      if (newAttempts >= 5) {
        const cooldownTime = Date.now() + 30000;
        setCooldown(cooldownTime);
        setAttempts(0);
        setError('Security cooldown active. Please wait 30 seconds.');
      } else {
        setError(errorMessage);
      }
    } finally {
      setIsLoading(false);
    }
  };

  // Token Bundle Instant Login
  const handleTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenInput.trim()) {
      setError('Please enter or paste your Token Bundle.');
      return;
    }

    setError('');
    setIsLoading(true);

    try {
      const user = await loginWithToken(tokenInput);
      toast.success(`Welcome back, ${user.name}`, {
        description: `Signed in to ${user.role.toUpperCase()} portal`,
      });
      if (from && from !== '/' && from !== '/login') {
        navigate(from, { replace: true });
      } else {
        navigate(`/${user.role}/dashboard`, { replace: true });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Invalid or expired Access Pass.';
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 px-4 py-10 font-sans">
      <div className="w-full max-w-[400px] space-y-6">
        {/* Minimal Brand Header */}
        <div className="text-center space-y-2.5">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs p-2 flex items-center justify-center">
            <img
              src="/assets/logo.png"
              alt="BLS Esakhel"
              className="h-full w-full object-contain"
            />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
              BLS Esakhel
            </h1>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
              Blended Learning School Portal
            </p>
          </div>
        </div>

        {/* Main Card */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-sm p-6 sm:p-7 space-y-5">
          {/* Minimal Segmented Toggle */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800/70 rounded-xl">
            <button
              type="button"
              onClick={() => {
                setAuthMode('credentials');
                setError('');
              }}
              className={cn(
                'h-8 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5',
                authMode === 'credentials'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              )}
            >
              <KeyRound className="h-3.5 w-3.5" />
              Credentials
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('token');
                setError('');
              }}
              className={cn(
                'h-8 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5',
                authMode === 'token'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              )}
            >
              <QrCode className="h-3.5 w-3.5" />
              Access Pass
            </button>
          </div>

          {/* MODE 1: Credentials */}
          {authMode === 'credentials' && (
            <form onSubmit={handleCredentialsSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                  ID, Child RegNo or Email
                </label>
                <div className="relative">
                  <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    required
                    value={schoolId}
                    onChange={(e) => setSchoolId(e.target.value)}
                    className="w-full h-10 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-9 pr-3 text-slate-900 dark:text-white text-xs font-medium placeholder-slate-400 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                    placeholder="e.g. BLS-25-0001 or email"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                  Password or 4-Digit PIN
                </label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full h-10 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-9 pr-9 text-slate-900 dark:text-white text-xs font-medium placeholder-slate-400 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                    placeholder="Enter password or PIN"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 transition-colors"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 px-3 py-2 rounded-xl flex items-start gap-2 text-rose-600 dark:text-rose-400 text-xs font-medium">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <Button
                type="submit"
                disabled={isLoading}
                className="w-full h-10 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-semibold text-xs shadow-xs transition-all flex items-center justify-center gap-2"
              >
                {isLoading ? 'Signing in...' : 'Sign In'}
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>

              <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center leading-relaxed pt-1">
                Parents can sign in with their child&apos;s RegNo (<span className="font-mono">BLS-25-0001</span>) &amp; PIN, or use Access Pass.
              </p>
            </form>
          )}

          {/* MODE 2: Token / Access Pass */}
          {authMode === 'token' && (
            <form onSubmit={handleTokenSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Access Token Bundle
                  </label>
                  <button
                    type="button"
                    onClick={handlePasteFromClipboard}
                    className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline font-semibold flex items-center gap-1"
                  >
                    <Copy className="h-3 w-3" /> Paste
                  </button>
                </div>

                <textarea
                  rows={4}
                  required
                  value={tokenInput}
                  onChange={(e) => handleTokenChange(e.target.value)}
                  placeholder="Paste your Welcome Slip Access Token..."
                  className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-3 text-slate-900 dark:text-white text-xs font-mono placeholder-slate-400 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none resize-none"
                />
              </div>

              {tokenPreview && (
                <div className="px-3 py-2.5 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 rounded-xl flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                      {tokenPreview.role}
                    </span>
                    <span className="text-xs font-semibold text-slate-900 dark:text-white block mt-0.5 truncate">
                      {tokenPreview.name} ({tokenPreview.schoolId})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setTokenInput('');
                      setTokenPreview(null);
                      setError('');
                    }}
                    className="px-2 py-1 rounded-lg text-[10px] font-semibold bg-white dark:bg-slate-900 hover:bg-slate-100 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shrink-0 transition-colors"
                  >
                    Clear
                  </button>
                </div>
              )}

              {error && (
                <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 px-3 py-2 rounded-xl flex items-start gap-2 text-rose-600 dark:text-rose-400 text-xs font-medium">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <Button
                type="submit"
                disabled={isLoading}
                className="w-full h-10 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-semibold text-xs shadow-xs transition-all flex items-center justify-center gap-2"
              >
                {isLoading ? 'Verifying...' : 'Verify & Sign In'}
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </form>
          )}
        </div>

        {/* Quiet Institutional Footer */}
        <div className="flex items-center justify-center gap-1.5 text-[11px] font-medium text-slate-400 dark:text-slate-500">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
          <span>Blended Learning School &bull; Secure Cloud Portal</span>
        </div>
      </div>
    </div>
  );
}