import React, { useState, useEffect } from 'react';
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
  Building2,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { toast } from 'sonner';

function decodeBase64Json(input: string): Record<string, unknown> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4;
  const padded = padding === 0 ? normalized : normalized + '='.repeat(4 - padding);
  return JSON.parse(atob(padded)) as Record<string, unknown>;
}

function getSafeRedirectPath(target: string | null, role: string): string {
  const normalizedRole = String(role || '').toLowerCase();
  const fallback =
    normalizedRole === 'superadmin' ? '/superadmin/dashboard' : `/${normalizedRole}/dashboard`;
  if (!target) return fallback;
  if (target.startsWith('/student/') || target === '/admin/provisioning') return fallback;
  if (normalizedRole === 'superadmin') {
    if (target.startsWith('/superadmin/') || target === '/settings') return target;
    return '/superadmin/dashboard';
  }
  if (target.startsWith(`/${normalizedRole}/`) || target === '/settings') return target;
  return fallback;
}

const DEFAULT_CAMPUS_CODE = 'BLS-ESAKHEL-01';

export function Login() {
  const [authMode, setAuthMode] = useState<'credentials' | 'token'>('credentials');
  
  // Credentials Mode State
  const [schoolId, setSchoolId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [tenantCode, setTenantCode] = useState('');
  const [showCampusSelector, setShowCampusSelector] = useState(false);
  
  // Token Mode State
  const [tokenInput, setTokenInput] = useState('');
  const [tokenPreview, setTokenPreview] = useState<{ name?: string; role?: string; schoolId?: string } | null>(null);

  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  const { login, loginWithToken } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const from = location.state?.from?.pathname || null;

  useEffect(() => {
    if (!cooldownUntil) {
      setCooldownSeconds(0);
      return;
    }

    const updateRemaining = () => {
      const remaining = Math.ceil((cooldownUntil - Date.now()) / 1000);
      if (remaining <= 0) {
        setCooldownUntil(null);
        setCooldownSeconds(0);
        setError('');
      } else {
        setCooldownSeconds(remaining);
      }
    };

    updateRemaining();
    const timer = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);

  const isCooldownActive = cooldownSeconds > 0;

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
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(clean) as Record<string, unknown>;
        if (parsed.payload_b64) parsed = decodeBase64Json(String(parsed.payload_b64));
      } catch {
        parsed = decodeBase64Json(clean);
      }
      if (parsed && (parsed.school_id || parsed.user_id || parsed.schoolId || parsed.userId)) {
        const rawRole = String(parsed.role || 'student').toLowerCase();
        setTokenPreview({
          name: String(parsed.name || parsed.userName || 'Member'),
          role: rawRole === 'student' ? 'PARENT PORTAL (STUDENT PASS)' : rawRole.toUpperCase(),
          schoolId: String(parsed.school_id || parsed.schoolId || parsed.user_id || parsed.userId),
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
      if (text && text.trim()) {
        handleTokenChange(text);
        toast.success('Token pasted from clipboard');
      } else {
        toast.error('Clipboard is empty');
      }
    } catch {
      toast.error('Please paste manually using Ctrl + V');
    }
  };

  const recordFailedAttempt = (fallbackMessage: string) => {
    const newAttempts = attempts + 1;
    if (newAttempts >= 5) {
      const target = Date.now() + 30000;
      setCooldownUntil(target);
      setCooldownSeconds(30);
      setAttempts(0);
      setError('Security cooldown active. Please wait 30 seconds before trying again.');
    } else {
      setAttempts(newAttempts);
      setError(fallbackMessage);
    }
  };

  // Standard Credentials Submit
  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (cooldownUntil && Date.now() < cooldownUntil) {
      const remaining = Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setError(`Too many attempts. Please wait ${remaining}s.`);
      return;
    }

    const sanitizedId = schoolId.trim().toUpperCase();
    const sanitizedPassword = password.trim();
    const isSuperAdminId =
      sanitizedId === 'SUP001' ||
      sanitizedId === 'SUPERADMIN@BLSSCHOOL.EDU.PK' ||
      sanitizedId === 'USER-SUPERADMIN';
    const cleanTenantCode = isSuperAdminId ? undefined : tenantCode.trim().toUpperCase() || undefined;

    if (!sanitizedId || !sanitizedPassword) {
      setError('Please enter a valid School ID / Registration No and Password or PIN.');
      return;
    }

    setError('');
    setIsLoading(true);

    try {
      await login(sanitizedId, sanitizedPassword, cleanTenantCode);
      setAttempts(0);
      const storedUser = localStorage.getItem('bls_user');
      if (storedUser) {
        const user = JSON.parse(storedUser);
        navigate(getSafeRedirectPath(from, user.role), { replace: true });
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : 'Invalid School ID or Password';
      recordFailedAttempt(errorMessage);
    } finally {
      setIsLoading(false);
    }
  };

  // Token Bundle Instant Login
  const handleTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (cooldownUntil && Date.now() < cooldownUntil) {
      const remaining = Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setError(`Too many attempts. Please wait ${remaining}s.`);
      return;
    }

    if (!tokenInput.trim()) {
      setError('Please enter or paste your Token Bundle.');
      return;
    }

    setError('');
    setIsLoading(true);

    try {
      const user = await loginWithToken(tokenInput);
      setAttempts(0);
      toast.success(`Welcome back, ${user.name}`, {
        description: `Signed in to ${user.role.toUpperCase()} portal`,
      });
      navigate(getSafeRedirectPath(from, user.role), { replace: true });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Invalid or expired Access Pass.';
      recordFailedAttempt(msg);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] pt-safe pb-safe flex items-center justify-center bg-slate-50 dark:bg-slate-950 px-4 py-8 sm:py-10 font-sans">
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
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-sm p-5 sm:p-7 space-y-5">
          {/* Minimal Segmented Toggle */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800/70 rounded-xl">
            <button
              type="button"
              onClick={() => {
                setAuthMode('credentials');
                setError('');
              }}
              className={cn(
                'min-h-[44px] rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5',
                authMode === 'credentials'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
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
                'min-h-[44px] rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5',
                authMode === 'token'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              )}
            >
              <QrCode className="h-3.5 w-3.5" />
              Access Pass
            </button>
          </div>

          {/* MODE 1: Credentials */}
          {authMode === 'credentials' && (
            <form onSubmit={handleCredentialsSubmit} className="space-y-4">
              {/* Sleek Collapsible Campus / School Code Pill */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 text-[11px]">
                  <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 font-medium min-w-0 truncate">
                    <Building2 className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                    <span className="truncate">
                      School:{' '}
                      <strong className="text-slate-900 dark:text-white font-semibold">
                        {tenantCode.trim()
                          ? tenantCode.trim().toUpperCase()
                          : `BLS Esakhel (${DEFAULT_CAMPUS_CODE})`}
                      </strong>
                    </span>
                  </span>
                  <button
                    type="button"
                    data-compact="true"
                    onClick={() => setShowCampusSelector((v) => !v)}
                    className="shrink-0 font-semibold text-indigo-600 dark:text-indigo-400 hover:underline px-1.5 py-1"
                  >
                    {showCampusSelector ? 'Done' : 'Change'}
                  </button>
                </div>

                {showCampusSelector && (
                  <div className="space-y-1.5 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="login-tenant-code"
                        className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        Campus / School Code
                      </label>
                      {tenantCode && (
                        <button
                          type="button"
                          data-compact="true"
                          onClick={() => setTenantCode('')}
                          className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                        >
                          Use Default
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <Building2 className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                      <input
                        id="login-tenant-code"
                        type="text"
                        spellCheck={false}
                        autoCapitalize="characters"
                        value={tenantCode}
                        onChange={(e) => setTenantCode(e.target.value)}
                        className="w-full h-11 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-9 pr-3 text-slate-900 dark:text-white text-sm font-mono font-medium placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                        placeholder={DEFAULT_CAMPUS_CODE}
                      />
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Leave blank for BLS Esakhel or global SuperAdmin (<span className="font-mono">SUP001</span>) sign-in.
                    </p>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="login-school-id"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-300 block"
                >
                  ID, Child RegNo or Email
                </label>
                <div className="relative">
                  <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                  <input
                    id="login-school-id"
                    type="text"
                    required
                    autoComplete="username"
                    spellCheck={false}
                    autoCapitalize="characters"
                    value={schoolId}
                    onChange={(e) => setSchoolId(e.target.value)}
                    className="w-full h-11 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-9 pr-3 text-slate-900 dark:text-white text-sm font-medium placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                    placeholder="e.g. BLS-25-0001 or email"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="login-password"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-300 block"
                >
                  Password or 4-Digit PIN
                </label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    spellCheck={false}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full h-11 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-9 pr-12 text-slate-900 dark:text-white text-sm font-medium placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                    placeholder="Enter password or PIN"
                  />
                  <button
                    type="button"
                    data-compact="true"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-0 top-1/2 -translate-y-1/2 h-11 w-11 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 transition-colors"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {(error || isCooldownActive) && (
                <div
                  role="alert"
                  className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 px-3 py-2.5 rounded-xl flex items-start gap-2 text-rose-700 dark:text-rose-300 text-xs font-medium"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    {isCooldownActive
                      ? `Security cooldown active. Please wait ${cooldownSeconds}s before trying again.`
                      : error}
                  </span>
                </div>
              )}

              <Button
                type="submit"
                disabled={isLoading || isCooldownActive}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-semibold text-sm shadow-xs transition-all flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {isCooldownActive
                  ? `Locked (${cooldownSeconds}s)`
                  : isLoading
                  ? 'Signing in...'
                  : 'Sign In'}
                <ArrowRight className="h-4 w-4" />
              </Button>

              <p className="text-[11px] text-slate-600 dark:text-slate-400 text-center leading-relaxed pt-1">
                Parents can sign in with their child&apos;s RegNo (<span className="font-mono font-semibold">BLS-25-0001</span>) &amp; PIN, or use Access Pass.
              </p>
            </form>
          )}

          {/* MODE 2: Token / Access Pass */}
          {authMode === 'token' && (
            <form onSubmit={handleTokenSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="login-token-input"
                    className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                  >
                    Access Token Bundle
                  </label>
                  <button
                    type="button"
                    onClick={handlePasteFromClipboard}
                    className="min-h-[44px] px-3 rounded-lg text-xs text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 font-semibold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Copy className="h-3.5 w-3.5" /> Paste
                  </button>
                </div>

                <textarea
                  id="login-token-input"
                  rows={4}
                  required
                  spellCheck={false}
                  value={tokenInput}
                  onChange={(e) => handleTokenChange(e.target.value)}
                  placeholder="Paste your Welcome Slip Access Token..."
                  className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-3 text-slate-900 dark:text-white text-sm font-mono placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none resize-none"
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
                    className="min-h-[44px] px-3.5 rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 shrink-0 transition-colors"
                  >
                    Clear
                  </button>
                </div>
              )}

              {(error || isCooldownActive) && (
                <div
                  role="alert"
                  className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 px-3 py-2.5 rounded-xl flex items-start gap-2 text-rose-700 dark:text-rose-300 text-xs font-medium"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    {isCooldownActive
                      ? `Security cooldown active. Please wait ${cooldownSeconds}s before trying again.`
                      : error}
                  </span>
                </div>
              )}

              <Button
                type="submit"
                disabled={isLoading || isCooldownActive}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-semibold text-sm shadow-xs transition-all flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {isCooldownActive
                  ? `Locked (${cooldownSeconds}s)`
                  : isLoading
                  ? 'Verifying...'
                  : 'Verify & Sign In'}
                <ArrowRight className="h-4 w-4" />
              </Button>
            </form>
          )}
        </div>

        {/* Quiet Institutional Footer */}
        <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
          <span>Blended Learning School &bull; Secure Cloud Portal</span>
        </div>
      </div>
    </div>
  );
}