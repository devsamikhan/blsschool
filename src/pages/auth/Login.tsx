import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  HelpCircle,
  Lock,
  MessageCircle,
  Phone,
  ShieldCheck,
  User,
  Users,
  Briefcase,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Button } from '../../components/ui/button';
import { cn } from '../../lib/utils';
import { formatPkPhone, normalizeWaDigits } from '../../lib/phoneUtils';
import { SaaSTenant } from '../../types';
import {
  DEFAULT_SCHOOL_CODE,
  DEFAULT_TENANT_ID,
  fetchAllSaasTenants,
  getDefaultTenantRecord,
} from '../../lib/saas/tenantManager';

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

const LAST_CAMPUS_STORAGE_KEY = 'bls_last_login_campus';

type LoginPortalTab = 'parent' | 'staff';

export function Login() {
  const [portalTab, setPortalTab] = useState<LoginPortalTab>('parent');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pinKeypadOnly, setPinKeypadOnly] = useState(true);

  const [tenants, setTenants] = useState<SaaSTenant[]>(() => [getDefaultTenantRecord(DEFAULT_TENANT_ID)]);
  const [tenantCode, setTenantCode] = useState<string>(() => {
    try {
      return localStorage.getItem(LAST_CAMPUS_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [showCustomCampusInput, setShowCustomCampusInput] = useState(false);
  const [showHelpBox, setShowHelpBox] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = location.state?.from?.pathname || null;

  useEffect(() => {
    let mounted = true;
    fetchAllSaasTenants()
      .then((list) => {
        if (!mounted || !Array.isArray(list) || list.length === 0) return;
        const visible = list.filter((t) => t.status !== 'archived');
        if (visible.length > 0) {
          setTenants(visible);
        }
      })
      .catch(() => {
        /* keep default campus fallback */
      });
    return () => {
      mounted = false;
    };
  }, []);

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

  const trimmedUpperId = identifier.trim().toUpperCase();
  const isSuperAdminId =
    trimmedUpperId === 'SUP001' ||
    trimmedUpperId === 'SUPERADMIN@BLSSCHOOL.EDU.PK' ||
    trimmedUpperId === 'USER-SUPERADMIN';

  const activeCampus = useMemo(() => {
    const clean = tenantCode.trim().toLowerCase();
    if (!clean) {
      return tenants.find((t) => t.id === DEFAULT_TENANT_ID) || tenants[0];
    }
    return (
      tenants.find(
        (t) =>
          t.schoolCode.trim().toLowerCase() === clean ||
          t.id.trim().toLowerCase() === clean
      ) || null
    );
  }, [tenantCode, tenants]);

  const headerSchoolName = isSuperAdminId
    ? 'BLS SaaS Platform'
    : activeCampus?.schoolName || (tenantCode.trim() ? tenantCode.trim().toUpperCase() : 'BLS Esakhel');

  const officePhone = formatPkPhone(activeCampus?.phone || '03000136840');
  const officeWaDigits = normalizeWaDigits(officePhone);

  const handleSelectCampus = (nextCode: string) => {
    setTenantCode(nextCode);
    setError('');
    try {
      if (nextCode.trim()) {
        localStorage.setItem(LAST_CAMPUS_STORAGE_KEY, nextCode.trim());
      } else {
        localStorage.removeItem(LAST_CAMPUS_STORAGE_KEY);
      }
    } catch {
      /* ignore storage errors */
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (cooldownUntil && Date.now() < cooldownUntil) {
      const remaining = Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setError(`Too many attempts. Please wait ${remaining}s.`);
      return;
    }

    const cleanIdentifier = identifier.trim();
    const cleanPassword = password.trim();
    const cleanTenantCode = isSuperAdminId ? undefined : tenantCode.trim().toUpperCase() || undefined;

    if (!cleanIdentifier || !cleanPassword) {
      setError(
        portalTab === 'parent'
          ? 'Please enter your Child RegNo (or Mobile Number) and 4-Digit PIN.'
          : 'Please enter your Staff ID (or Email) and Password.'
      );
      return;
    }

    setError('');
    setIsLoading(true);

    try {
      await login(cleanIdentifier, cleanPassword, cleanTenantCode);
      setAttempts(0);
      if (cleanTenantCode) {
        try {
          localStorage.setItem(LAST_CAMPUS_STORAGE_KEY, cleanTenantCode);
        } catch {
          /* ignore */
        }
      }
      const storedUser = localStorage.getItem('bls_user');
      if (storedUser) {
        const loggedUser = JSON.parse(storedUser);
        navigate(getSafeRedirectPath(from, loggedUser.role), { replace: true });
      }
    } catch (err: unknown) {
      const errorMessage =
        err instanceof Error
          ? err.message
          : 'Invalid credentials. Please check your ID/Phone and Password/PIN.';
      recordFailedAttempt(errorMessage);
    } finally {
      setIsLoading(false);
    }
  };

  const hasMultipleCampuses = tenants.length > 1;

  return (
    <div className="min-h-[100dvh] pt-safe pb-safe pl-safe pr-safe overflow-y-auto flex flex-col items-center justify-start sm:justify-center bg-slate-50 dark:bg-slate-950 px-4 py-6 sm:py-10 font-sans">
      <div className="w-full max-w-[420px] space-y-5 sm:my-auto">
        {/* Minimal Brand Header */}
        <div className="text-center space-y-2">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm p-2 flex items-center justify-center overflow-hidden">
            {!logoError ? (
              <img
                src="/assets/logo.png"
                alt={headerSchoolName}
                onError={() => setLogoError(true)}
                className="h-full w-full object-contain"
              />
            ) : (
              <div
                className="h-full w-full rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center"
                aria-hidden="true"
              >
                <Building2 className="h-6 w-6" />
              </div>
            )}
          </div>
          <div className="px-2">
            <h1 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight truncate">
              {headerSchoolName}
            </h1>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
              {isSuperAdminId
                ? 'SaaS Platform Control Plane'
                : 'Sign in with your School Credentials'}
            </p>
          </div>
        </div>

        {/* Main Card */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/90 dark:border-slate-800 shadow-sm p-4 sm:p-6 space-y-4">
          {/* Role-Guided Switcher (Clarifies labels & mobile keypad cleanly) */}
          <div
            role="tablist"
            aria-label="Select portal login type"
            className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-slate-800/70 rounded-xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={portalTab === 'parent'}
              onClick={() => {
                setPortalTab('parent');
                setPinKeypadOnly(true);
                setError('');
              }}
              className={cn(
                'min-h-[44px] rounded-lg text-[11px] sm:text-xs whitespace-nowrap font-semibold transition-all flex items-center justify-center gap-1.5 px-2',
                portalTab === 'parent'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              )}
            >
              <Users className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Parent Portal</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={portalTab === 'staff'}
              onClick={() => {
                setPortalTab('staff');
                setPinKeypadOnly(false);
                setError('');
              }}
              className={cn(
                'min-h-[44px] rounded-lg text-[11px] sm:text-xs whitespace-nowrap font-semibold transition-all flex items-center justify-center gap-1.5 px-2',
                portalTab === 'staff'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              )}
            >
              <Briefcase className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>Staff &amp; Admin</span>
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Smart School / Campus Picker */}
            {isSuperAdminId ? (
              <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                <ShieldCheck className="h-4 w-4 shrink-0" />
                <span>Platform SuperAdmin detected — Global Access active</span>
              </div>
            ) : hasMultipleCampuses && !showCustomCampusInput ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="login-campus-select"
                    className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5"
                  >
                    <Building2 className="h-3.5 w-3.5 text-indigo-500" />
                    Select Your School
                  </label>
                  <button
                    type="button"
                    data-compact="true"
                    onClick={() => setShowCustomCampusInput(true)}
                    className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline px-2.5 py-1.5 -my-1 rounded-lg"
                  >
                    Enter Code
                  </button>
                </div>
                <select
                  id="login-campus-select"
                  value={activeCampus?.schoolCode || DEFAULT_SCHOOL_CODE}
                  onChange={(e) => handleSelectCampus(e.target.value)}
                  className="w-full h-11 min-h-[44px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 text-slate-900 dark:text-white text-xs sm:text-sm font-medium focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 outline-none"
                >
                  {tenants.map((t) => (
                    <option key={t.id} value={t.schoolCode}>
                      {t.schoolName} ({t.schoolCode})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 text-[11px]">
                  <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 font-medium min-w-0 truncate">
                    <Building2 className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                    <span className="truncate">
                      School:{' '}
                      <strong className="text-slate-900 dark:text-white font-semibold">
                        {activeCampus
                          ? `${activeCampus.schoolName} (${activeCampus.schoolCode})`
                          : tenantCode.trim()
                          ? tenantCode.trim().toUpperCase()
                          : `BLS Esakhel (${DEFAULT_SCHOOL_CODE})`}
                      </strong>
                    </span>
                  </span>
                  <button
                    type="button"
                    data-compact="true"
                    onClick={() => setShowCustomCampusInput((v) => !v)}
                    className="shrink-0 font-semibold text-indigo-600 dark:text-indigo-400 hover:underline px-2.5 py-1.5 -my-1 rounded-lg"
                  >
                    {showCustomCampusInput ? 'Done' : 'Change'}
                  </button>
                </div>

                {showCustomCampusInput && (
                  <div className="space-y-1.5 animate-in fade-in duration-150">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor="login-tenant-code"
                        className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        School / Campus Code
                      </label>
                      {tenantCode && (
                        <button
                          type="button"
                          data-compact="true"
                          onClick={() => handleSelectCampus('')}
                          className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 px-2.5 py-1.5 -my-1 rounded-lg"
                        >
                          Use Default
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <Building2 className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                      <input
                        id="login-tenant-code"
                        type="text"
                        spellCheck={false}
                        autoCapitalize="characters"
                        enterKeyHint="next"
                        value={tenantCode}
                        onChange={(e) => handleSelectCampus(e.target.value)}
                        className="w-full h-11 min-h-[44px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl ps-9 pe-3 text-slate-900 dark:text-white text-sm font-mono font-medium placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                        placeholder={DEFAULT_SCHOOL_CODE}
                      />
                    </div>
                    {tenantCode.trim() && (
                      <p
                        className={cn(
                          'text-[11px] font-medium flex items-center gap-1.5',
                          activeCampus
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        )}
                      >
                        <span
                          className={cn(
                            'h-1.5 w-1.5 rounded-full shrink-0',
                            activeCampus ? 'bg-emerald-500' : 'bg-amber-500'
                          )}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {activeCampus
                            ? `Campus matched: ${activeCampus.schoolName}`
                            : 'Code not cached locally — will verify on sign in'}
                        </span>
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Step 1: Role-tailored ID / Phone Field */}
            <div className="space-y-1.5">
              <label
                htmlFor="login-school-id"
                className="text-xs font-semibold text-slate-700 dark:text-slate-300 block"
              >
                {portalTab === 'parent'
                  ? 'Child RegNo or Registered Phone'
                  : 'Staff ID or Email'}
              </label>
              <div className="relative">
                {portalTab === 'parent' ? (
                  <Phone className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                ) : (
                  <User className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                )}
                <input
                  id="login-school-id"
                  type="text"
                  required
                  autoComplete="username"
                  enterKeyHint="next"
                  spellCheck={false}
                  autoCapitalize={portalTab === 'parent' ? 'characters' : 'off'}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="w-full h-11 min-h-[44px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl ps-9 pe-3 text-slate-900 dark:text-white text-sm font-medium placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                  placeholder={
                    portalTab === 'parent'
                      ? 'e.g. BLS-26-1-0001 or 03001234567'
                      : 'e.g. TCH001, ADM001 or email'
                  }
                />
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {portalTab === 'parent'
                  ? 'Enter your child RegNo or mobile number from your admission slip.'
                  : 'For Teachers, Principals, Accountants, School Admins & SUP001.'}
              </p>
            </div>

            {/* Step 2: Role-tailored PIN / Password Field */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 gap-y-1">
                <label
                  htmlFor="login-password"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  {portalTab === 'parent' ? '4-Digit PIN or Password' : 'Password or PIN'}
                </label>
                {portalTab === 'parent' && (
                  <button
                    type="button"
                    data-compact="true"
                    onClick={() => {
                      setPinKeypadOnly((v) => !v);
                      window.requestAnimationFrame(() => passwordInputRef.current?.focus());
                    }}
                    className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline px-2 py-1 -my-1 rounded-lg"
                  >
                    {pinKeypadOnly ? 'Use Text Keyboard' : 'Use Number Keypad'}
                  </button>
                )}
              </div>
              <div className="relative">
                <Lock className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                <input
                  ref={passwordInputRef}
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  inputMode={portalTab === 'parent' && pinKeypadOnly ? 'numeric' : 'text'}
                  enterKeyHint="go"
                  required
                  autoComplete="current-password"
                  spellCheck={false}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-11 min-h-[44px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl ps-9 pe-12 text-slate-900 dark:text-white text-sm font-medium placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                  placeholder={
                    portalTab === 'parent'
                      ? 'Enter 4-digit PIN or password'
                      : 'Enter your account password'
                  }
                />
                <button
                  type="button"
                  data-compact="true"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute end-0 top-1/2 -translate-y-1/2 h-11 w-11 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 transition-colors"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {portalTab === 'parent' && pinKeypadOnly && (
                <div className="flex items-center justify-between pt-1 px-0.5" aria-hidden="true">
                  <div className="flex items-center gap-2">
                    {[0, 1, 2, 3].map((dotIdx) => {
                      const filled = password.length > dotIdx;
                      return (
                        <span
                          key={dotIdx}
                          className={cn(
                            'h-2.5 w-2.5 rounded-full border transition-all duration-150',
                            filled
                              ? 'bg-emerald-500 border-emerald-500 scale-110'
                              : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700'
                          )}
                        />
                      );
                    })}
                  </div>
                  <span className="text-[11px] font-mono font-medium text-slate-500 dark:text-slate-400">
                    {Math.min(password.length, 4)}/4 digits
                  </span>
                </div>
              )}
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
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-semibold text-sm shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {isCooldownActive
                ? `Locked (${cooldownSeconds}s)`
                : isLoading
                ? 'Signing in...'
                : portalTab === 'parent'
                ? 'Sign In to Parent Portal'
                : 'Sign In as Staff / Admin'}
              <ArrowRight className="h-4 w-4" />
            </Button>

            {/* Quick Non-Confusing Help Drawer */}
            <div className="pt-1 border-t border-slate-100 dark:border-slate-800/80">
              <button
                type="button"
                onClick={() => setShowHelpBox((v) => !v)}
                className="w-full min-h-[44px] flex items-center justify-between gap-2 text-start text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white py-1.5"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <HelpCircle className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                  <span>Forgot ID, PIN or Password?</span>
                </span>
                {showHelpBox ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                )}
              </button>

              {showHelpBox && (
                <div className="mt-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300 space-y-1.5 leading-relaxed">
                  <p>
                    <strong className="text-slate-900 dark:text-white">Parents:</strong> Sign in with your child&apos;s{' '}
                    <span className="font-mono">RegNo</span> or registered mobile number + <span className="font-mono">4-Digit PIN</span> from your admission slip.
                  </p>
                  <p>
                    <strong className="text-slate-900 dark:text-white">Teachers &amp; Staff:</strong> Use your assigned{' '}
                    <span className="font-mono">Staff ID</span> or email address + password.
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Need a reset? Contact your School Admin or Principal office to resend your login credentials slip.
                  </p>
                  {officePhone && (
                    <div className="pt-2 mt-1.5 border-t border-slate-200/80 dark:border-slate-800 space-y-1.5">
                      <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                        Contact School Office (Call / WhatsApp)
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={`tel:${officePhone}`}
                          className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400 font-mono text-[11px] font-semibold transition-colors"
                        >
                          <Phone className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                          <span>Call {officePhone}</span>
                        </a>
                        {officeWaDigits && (
                          <a
                            href={`https://wa.me/${officeWaDigits}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-[11px] font-semibold transition-colors"
                          >
                            <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                            <span>WhatsApp Office</span>
                          </a>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </form>
        </div>

        {/* Quiet Institutional Footer */}
        <div className="flex flex-wrap items-center justify-center gap-1.5 text-center text-xs font-medium text-slate-600 dark:text-slate-400 px-2">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <span>Blended Learning School &bull; Secure Cloud Portal</span>
        </div>
      </div>
    </div>
  );
}
