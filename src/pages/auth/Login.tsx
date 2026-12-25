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
  IdCard,
  KeyRound,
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
import {
  buildWhatsAppUrls,
  getWhatsAppActionLabel,
  handleWhatsAppLinkClick,
} from '../../lib/whatsapp';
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
  if (!target || !target.startsWith('/') || target.startsWith('//') || target.includes('\\')) {
    return fallback;
  }
  if (target.startsWith('/student/') || target === '/admin/provisioning') return fallback;
  if (normalizedRole === 'superadmin') {
    if (target.startsWith('/superadmin/') || target === '/settings') return target;
    return '/superadmin/dashboard';
  }
  if (target.startsWith(`/${normalizedRole}/`) || target === '/settings') return target;
  return fallback;
}

const LAST_CAMPUS_STORAGE_KEY = 'bls_last_login_campus';
const LAST_PORTAL_TAB_STORAGE_KEY = 'bls_login_last_tab';

/**
 * Formats Pakistani mobile input smoothly into `0300-1234567` (11 local digits)
 * while leaving alphanumeric RegNos/Staff IDs/emails untouched.
 */
export function formatPkMobileLoginInput(raw: string): { formatted: string; localDigits: string } {
  if (!raw || /[a-zA-Z@]/.test(raw)) {
    return { formatted: raw, localDigits: '' };
  }
  if (raw.trim() === '+') {
    return { formatted: '+', localDigits: '' };
  }

  let digits = raw.replace(/\D/g, '');
  if (!digits) {
    return { formatted: '', localDigits: '' };
  }

  if (digits.startsWith('009203')) {
    digits = `03${digits.slice(6)}`;
  } else if (digits.startsWith('00923')) {
    digits = `03${digits.slice(5)}`;
  } else if (digits.startsWith('9203')) {
    digits = `03${digits.slice(4)}`;
  } else if (digits.startsWith('923')) {
    digits = `03${digits.slice(3)}`;
  } else if (digits.startsWith('3') && digits.length === 10) {
    digits = `0${digits}`;
  }

  // Only apply 03xx-xxxxxxx dash spacing for Pakistani 03... mobile numbers
  if (digits.startsWith('03') || digits === '0') {
    const capped = digits.slice(0, 11);
    const formatted = capped.length > 4 ? `${capped.slice(0, 4)}-${capped.slice(4)}` : capped;
    return { formatted, localDigits: capped };
  }

  return { formatted: raw, localDigits: '' };
}

type LoginPortalTab = 'parent' | 'staff';
type ParentLoginMode = 'family' | 'pin';

export function Login() {
  const [portalTab, setPortalTab] = useState<LoginPortalTab>(() => {
    try {
      return localStorage.getItem(LAST_PORTAL_TAB_STORAGE_KEY) === 'staff' ? 'staff' : 'parent';
    } catch {
      return 'parent';
    }
  });
  const [parentLoginMode, setParentLoginMode] = useState<ParentLoginMode>('family');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [pinKeypadOnly, setPinKeypadOnly] = useState(() => {
    try {
      return localStorage.getItem(LAST_PORTAL_TAB_STORAGE_KEY) !== 'staff';
    } catch {
      return true;
    }
  });

  const handleSelectPortalTab = (nextTab: LoginPortalTab) => {
    setPortalTab(nextTab);
    setPinKeypadOnly(nextTab === 'parent');
    setShowPassword(false);
    setError('');
    try {
      localStorage.setItem(LAST_PORTAL_TAB_STORAGE_KEY, nextTab);
    } catch {
      /* ignore storage errors */
    }
  };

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

  const handleIdentifierChange = (nextRaw: string) => {
    if (portalTab !== 'parent') {
      setIdentifier(nextRaw);
      return;
    }

    const prevState = formatPkMobileLoginInput(identifier);
    const nextState = formatPkMobileLoginInput(nextRaw);
    setIdentifier(nextState.formatted);

    if (
      prevState.localDigits.length < 11 &&
      /^03\d{9}$/.test(nextState.localDigits)
    ) {
      window.requestAnimationFrame(() => {
        passwordInputRef.current?.focus();
      });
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
          ? parentLoginMode === 'family'
            ? 'Please enter your Registered Mobile Number and Child Registration No.'
            : 'Please enter your Child RegNo (or Mobile Number) and 4-Digit PIN.'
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
  const activeCampusCode =
    activeCampus?.schoolCode || (tenantCode.trim() ? tenantCode.trim().toUpperCase() : DEFAULT_SCHOOL_CODE);

  return (
    <div className="min-h-[100dvh] pt-safe pb-safe pl-safe pr-safe overflow-y-auto flex flex-col items-center justify-start sm:justify-center bg-slate-50 dark:bg-slate-950 px-4 py-8 sm:py-12 font-sans">
      <div className="w-full max-w-[400px] space-y-6 sm:my-auto">
        {/* Clean Minimal Brand Header */}
        <div className="text-center space-y-2.5">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm p-2 flex items-center justify-center overflow-hidden">
            {!logoError ? (
              <img
                src="/assets/logo.png"
                alt={headerSchoolName}
                onError={() => setLogoError(true)}
                className="h-full w-full object-contain"
              />
            ) : (
              <div
                className="h-full w-full rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center"
                aria-hidden="true"
              >
                <Building2 className="h-6 w-6" />
              </div>
            )}
          </div>

          <div className="space-y-1 px-2">
            <h1 className="text-xl sm:text-[22px] font-bold text-slate-900 dark:text-white tracking-tight truncate">
              {headerSchoolName}
            </h1>

            {isSuperAdminId ? (
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>Platform SuperAdmin Access</span>
              </p>
            ) : (
              <div className="flex items-center justify-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <span>
                  {portalTab === 'parent' ? 'Parent Portal' : 'Staff & Admin Portal'}
                </span>
                <span aria-hidden="true">&middot;</span>
                <button
                  type="button"
                  data-compact="true"
                  onClick={() => setShowCustomCampusInput((v) => !v)}
                  className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors underline-offset-2 hover:underline py-1"
                >
                  <span className="font-mono text-[11px]">{activeCampusCode}</span>
                  <span>{showCustomCampusInput ? 'Hide' : 'Switch'}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Minimalist Auth Card */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm p-5 sm:p-6 space-y-5">
          {/* Primary Portal Switcher (Single Clean Control) */}
          <div
            role="tablist"
            aria-label="Select portal login type"
            className="grid grid-cols-2 gap-1 p-1 bg-slate-100/90 dark:bg-slate-800/80 rounded-xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={portalTab === 'parent'}
              onClick={() => handleSelectPortalTab('parent')}
              className={cn(
                'min-h-[44px] rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 px-2.5',
                portalTab === 'parent'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              )}
            >
              <Users className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Parents</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={portalTab === 'staff'}
              onClick={() => handleSelectPortalTab('staff')}
              className={cn(
                'min-h-[44px] rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 px-2.5',
                portalTab === 'staff'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              )}
            >
              <Briefcase className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>Staff &amp; Admin</span>
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Optional Campus Selector (Only shown when multiple campuses exist or explicitly opened) */}
            {!isSuperAdminId && (hasMultipleCampuses || showCustomCampusInput) && (
              <div className="p-3 rounded-xl bg-slate-50/90 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800 space-y-2 animate-in fade-in duration-150">
                {hasMultipleCampuses && (
                  <div className="space-y-1">
                    <label
                      htmlFor="login-campus-select"
                      className="text-xs font-medium text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2"
                    >
                      <span>Select School Campus</span>
                      {tenantCode && (
                        <button
                          type="button"
                          data-compact="true"
                          onClick={() => handleSelectCampus('')}
                          className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                        >
                          Reset
                        </button>
                      )}
                    </label>
                    <select
                      id="login-campus-select"
                      value={activeCampus?.schoolCode || DEFAULT_SCHOOL_CODE}
                      onChange={(e) => handleSelectCampus(e.target.value)}
                      className="w-full h-11 min-h-[44px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl px-3 text-slate-900 dark:text-white text-base sm:text-sm font-medium focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 outline-none"
                    >
                      {tenants.map((t) => (
                        <option key={t.id} value={t.schoolCode}>
                          {t.schoolName} ({t.schoolCode})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {showCustomCampusInput && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="login-tenant-code"
                        className="text-xs font-medium text-slate-600 dark:text-slate-300"
                      >
                        Campus Code
                      </label>
                      {tenantCode && (
                        <button
                          type="button"
                          data-compact="true"
                          onClick={() => handleSelectCampus('')}
                          className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                        >
                          Use Default
                        </button>
                      )}
                    </div>
                    <input
                      id="login-tenant-code"
                      type="text"
                      spellCheck={false}
                      autoCapitalize="characters"
                      enterKeyHint="next"
                      value={tenantCode}
                      onChange={(e) => handleSelectCampus(e.target.value)}
                      className="w-full h-11 min-h-[44px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl px-3 text-slate-900 dark:text-white text-base sm:text-sm font-mono font-medium placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                      placeholder={DEFAULT_SCHOOL_CODE}
                    />
                    {tenantCode.trim() && (
                      <p
                        className={cn(
                          'text-[11px] font-medium truncate',
                          activeCampus
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        )}
                      >
                        {activeCampus
                          ? `Matched: ${activeCampus.schoolName}`
                          : 'Code not cached locally — will verify on sign in'}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Field 1: Clean Identifier */}
            <div className="space-y-1.5">
              <label
                htmlFor="login-school-id"
                className="text-xs font-semibold text-slate-700 dark:text-slate-300 block"
              >
                {portalTab === 'parent'
                  ? parentLoginMode === 'family'
                    ? 'Registered Mobile Number'
                    : 'Child Reg No or Mobile'
                  : 'Staff ID or Email'}
              </label>
              <div className="relative">
                {portalTab === 'parent' ? (
                  <Phone className="absolute start-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                ) : (
                  <User className="absolute start-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                )}
                <input
                  id="login-school-id"
                  type={portalTab === 'parent' && parentLoginMode === 'family' ? 'tel' : 'text'}
                  inputMode={portalTab === 'parent' && parentLoginMode === 'family' ? 'tel' : 'text'}
                  required
                  autoComplete={portalTab === 'parent' && parentLoginMode === 'family' ? 'tel' : 'username'}
                  enterKeyHint="next"
                  spellCheck={false}
                  autoCapitalize={
                    portalTab === 'parent' && parentLoginMode === 'pin' ? 'characters' : 'off'
                  }
                  value={identifier}
                  onChange={(e) => handleIdentifierChange(e.target.value)}
                  className="w-full h-11 min-h-[44px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl ps-10 pe-3 text-slate-900 dark:text-white text-base sm:text-sm font-medium placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                  placeholder={
                    portalTab === 'parent'
                      ? parentLoginMode === 'family'
                        ? '0300-1234567'
                        : 'BLS-27-0144 or 0300-1234567'
                      : 'TCH001, ADM001 or email'
                  }
                />
              </div>
            </div>

            {/* Field 2: Child RegNo (No-Password Default) OR PIN/Password with Quiet Inline Mode Switch */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="login-password"
                  className="text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  {portalTab === 'parent'
                    ? parentLoginMode === 'family'
                      ? 'Child Registration No'
                      : '4-Digit PIN'
                    : 'Password or PIN'}
                </label>

                {portalTab === 'parent' && (
                  <button
                    type="button"
                    data-compact="true"
                    onClick={() => {
                      const nextMode: ParentLoginMode = parentLoginMode === 'family' ? 'pin' : 'family';
                      setParentLoginMode(nextMode);
                      setPassword('');
                      setShowPassword(false);
                      setPinKeypadOnly(true);
                      setError('');
                      window.requestAnimationFrame(() => passwordInputRef.current?.focus());
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline py-1"
                  >
                    <KeyRound className="h-3 w-3 shrink-0" />
                    <span>
                      {parentLoginMode === 'family' ? 'Use 4-Digit PIN' : 'Use Child Reg No'}
                    </span>
                  </button>
                )}
              </div>

              {portalTab === 'parent' && parentLoginMode === 'family' ? (
                <div className="relative">
                  <IdCard className="absolute start-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
                  <input
                    ref={passwordInputRef}
                    id="login-password"
                    type="text"
                    inputMode="text"
                    enterKeyHint="go"
                    required
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full h-11 min-h-[44px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl ps-10 pe-3 text-slate-900 dark:text-white text-base sm:text-sm font-mono font-semibold uppercase placeholder:normal-case placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                    placeholder="BLS-27-0144 (from Fee Challan / ID Card)"
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="relative">
                    <Lock className="absolute start-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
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
                      className="w-full h-11 min-h-[44px] bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl ps-10 pe-12 text-slate-900 dark:text-white text-base sm:text-sm font-medium placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-slate-900/10 focus:border-slate-900 dark:focus:border-slate-400 transition-all outline-none"
                      placeholder={
                        portalTab === 'parent'
                          ? '4-digit PIN (e.g. 4829)'
                          : 'Enter your password'
                      }
                    />
                    <button
                      type="button"
                      data-compact="true"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute end-0 top-1/2 -translate-y-1/2 h-11 w-11 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 transition-colors"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>

                  {portalTab === 'parent' && (
                    <div className="flex items-center justify-end">
                      <button
                        type="button"
                        data-compact="true"
                        onClick={() => {
                          setPinKeypadOnly((v) => !v);
                          window.requestAnimationFrame(() => passwordInputRef.current?.focus());
                        }}
                        className="text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                      >
                        {pinKeypadOnly ? 'Switch to text keyboard' : 'Switch to number keypad'}
                      </button>
                    </div>
                  )}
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
                    ? `Security cooldown active. Please wait ${cooldownSeconds}s.`
                    : error}
                </span>
              </div>
            )}

            <Button
              type="submit"
              disabled={isLoading || isCooldownActive}
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white font-semibold text-sm shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <span>
                {isCooldownActive
                  ? `Locked (${cooldownSeconds}s)`
                  : isLoading
                  ? 'Signing in...'
                  : 'Sign In'}
              </span>
              <ArrowRight className="h-4 w-4" />
            </Button>
          </form>

          {/* Compact Contextual Help Footer */}
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80">
            <button
              type="button"
              onClick={() => setShowHelpBox((v) => !v)}
              aria-expanded={showHelpBox}
              className="w-full min-h-[44px] flex items-center justify-between gap-2 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors"
            >
              <span>Need help signing in?</span>
              {showHelpBox ? (
                <ChevronUp className="h-4 w-4 shrink-0" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0" />
              )}
            </button>

            {showHelpBox && (
              <div className="mt-2 pt-2 space-y-2.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed animate-in fade-in duration-150">
                <p>
                  {portalTab === 'parent'
                    ? 'Use your registered Mobile + Child Reg No (on Fee Challan or ID Card), or your 4-Digit PIN.'
                    : 'Sign in with your Staff ID or email and password.'}
                </p>
                {officePhone && (
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={`tel:${officePhone}`}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:border-slate-400 font-mono text-xs font-medium transition-colors"
                    >
                      <Phone className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span>{officePhone}</span>
                    </a>
                    {officeWaDigits && (
                      <a
                        href={buildWhatsAppUrls({ phone: officeWaDigits }).primaryUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={getWhatsAppActionLabel('Contact Office via')}
                        onClick={(e) =>
                          handleWhatsAppLinkClick(e, {
                            phone: officeWaDigits,
                            recipientName: 'School Office',
                          })
                        }
                        className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-xs font-semibold transition-colors"
                      >
                        <MessageCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>WhatsApp Office</span>
                      </a>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Quiet Footer */}
        <p className="text-center text-xs text-slate-500 dark:text-slate-400">
          Blended Learning School
        </p>
      </div>
    </div>
  );
}
