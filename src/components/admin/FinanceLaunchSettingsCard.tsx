import { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Lock, Save } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import {
  BILLING_MONTH_NAMES,
  formatScheduledChargeStatus,
  getFinanceLaunchConfig,
  type FinanceLaunchConfig,
} from '@/lib/finance/launchConfig';
import { updateActiveTenantFinanceLaunch } from '@/lib/saas/tenantManager';
import { cn } from '@/lib/utils';

export function FinanceLaunchSettingsCard() {
  const { user, activeTenant, refreshTenantConfig } = useAuth();
  const [config, setConfig] = useState<FinanceLaunchConfig>(() =>
    getFinanceLaunchConfig(activeTenant)
  );
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setConfig(getFinanceLaunchConfig(activeTenant));
  }, [activeTenant]);

  const handleSave = async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const actorLabel = user?.name || user?.role || 'Admin';
      const normalizedStartDate = `${config.startYear}-${String(config.startMonth).padStart(2, '0')}-01`;
      const payload: FinanceLaunchConfig = {
        launchStartDate: normalizedStartDate,
        startMonth: config.startMonth,
        startYear: config.startYear,
        annualCharges: {
          ...config.annualCharges,
          updatedAt: nowIso,
          updatedBy: actorLabel,
        },
        otherCharges: {
          ...config.otherCharges,
          label: config.otherCharges.label?.trim() || 'Other Charges',
          updatedAt: nowIso,
          updatedBy: actorLabel,
        },
      };

      await updateActiveTenantFinanceLaunch(payload as unknown as Record<string, unknown>);
      await refreshTenantConfig?.();
      setConfig(payload);
      toast.success('Fee cycle & charge schedule saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save fee cycle settings.');
    } finally {
      setIsSaving(false);
    }
  };

  const annualStatus = formatScheduledChargeStatus(config.annualCharges);
  const otherStatus = formatScheduledChargeStatus(config.otherCharges);
  const yearOptions = [2026, 2027, 2028, 2029, 2030];

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 shadow-sm space-y-5 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-9 w-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center shrink-0">
            <Calendar className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
              Fee Cycle &amp; Annual Charges
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Official start: {BILLING_MONTH_NAMES[config.startMonth - 1]} {config.startYear}
            </p>
          </div>
        </div>

        <Button
          type="button"
          disabled={isSaving}
          onClick={() => void handleSave()}
          className="min-h-[44px] sm:min-h-[38px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold gap-1.5 shrink-0"
        >
          <Save className="h-3.5 w-3.5" />
          <span>{isSaving ? 'Saving...' : 'Save Schedule'}</span>
        </Button>
      </div>

      {/* Official Financial Launch Start Cycle */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-3">
        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 block">
          Starting Month (Pre-launch records excluded)
        </span>
        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0">
            <label
              htmlFor="launch-start-month"
              className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
            >
              Start Month
            </label>
            <select
              id="launch-start-month"
              value={config.startMonth}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  startMonth: Number(e.target.value) || 1,
                }))
              }
              className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
            >
              {BILLING_MONTH_NAMES.map((name, idx) => (
                <option key={name} value={idx + 1}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-0">
            <label
              htmlFor="launch-start-year"
              className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
            >
              Start Year
            </label>
            <select
              id="launch-start-year"
              value={config.startYear}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  startYear: Number(e.target.value) || 2027,
                }))
              }
              className="w-full min-h-[44px] sm:min-h-[40px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-sm font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
            >
              {yearOptions.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Optional Charge Schedules */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {/* Annual Charges */}
        <div
          className={cn(
            'rounded-xl border p-3.5 space-y-3 transition-colors min-w-0',
            config.annualCharges.enabled
              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {config.annualCharges.enabled ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <Lock className="h-4 w-4 text-slate-400 shrink-0" />
              )}
              <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                Annual Charges
              </span>
            </div>
            <span
              className={cn(
                'px-2 py-0.5 rounded-md text-[10px] font-bold whitespace-nowrap',
                config.annualCharges.enabled
                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              )}
            >
              {annualStatus}
            </span>
          </div>

          <label className="min-h-[44px] flex items-center gap-2.5 cursor-pointer text-xs font-semibold text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={config.annualCharges.enabled}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  annualCharges: {
                    ...prev.annualCharges,
                    enabled: e.target.checked,
                    collectionMonth:
                      e.target.checked && prev.annualCharges.collectionMonth === null
                        ? 2
                        : prev.annualCharges.collectionMonth,
                  },
                }))
              }
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <span>Activate annual charges</span>
          </label>

          <div className="grid grid-cols-2 gap-2.5">
            <select
              aria-label="Annual charges collection month"
              disabled={!config.annualCharges.enabled}
              value={config.annualCharges.collectionMonth ?? ''}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  annualCharges: {
                    ...prev.annualCharges,
                    collectionMonth: e.target.value ? Number(e.target.value) : null,
                  },
                }))
              }
              className="w-full min-h-[44px] sm:min-h-[38px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-50"
            >
              <option value="">Any Month</option>
              {BILLING_MONTH_NAMES.map((name, idx) => (
                <option key={name} value={idx + 1}>
                  {name}
                </option>
              ))}
            </select>
            <select
              aria-label="Annual charges collection year"
              disabled={!config.annualCharges.enabled}
              value={config.annualCharges.collectionYear}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  annualCharges: {
                    ...prev.annualCharges,
                    collectionYear: Number(e.target.value) || config.startYear,
                  },
                }))
              }
              className="w-full min-h-[44px] sm:min-h-[38px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-50"
            >
              {yearOptions.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Other / Additional Charges */}
        <div
          className={cn(
            'rounded-xl border p-3.5 space-y-3 transition-colors min-w-0',
            config.otherCharges.enabled
              ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {config.otherCharges.enabled ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <Lock className="h-4 w-4 text-slate-400 shrink-0" />
              )}
              <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                Other Charges
              </span>
            </div>
            <span
              className={cn(
                'px-2 py-0.5 rounded-md text-[10px] font-bold whitespace-nowrap',
                config.otherCharges.enabled
                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              )}
            >
              {otherStatus}
            </span>
          </div>

          <label className="min-h-[44px] flex items-center gap-2.5 cursor-pointer text-xs font-semibold text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={config.otherCharges.enabled}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  otherCharges: {
                    ...prev.otherCharges,
                    enabled: e.target.checked,
                    collectionMonth:
                      e.target.checked && prev.otherCharges.collectionMonth === null
                        ? 3
                        : prev.otherCharges.collectionMonth,
                  },
                }))
              }
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
            />
            <span>Activate other charges</span>
          </label>

          <div className="grid grid-cols-2 gap-2.5">
            <select
              aria-label="Other charges collection month"
              disabled={!config.otherCharges.enabled}
              value={config.otherCharges.collectionMonth ?? ''}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  otherCharges: {
                    ...prev.otherCharges,
                    collectionMonth: e.target.value ? Number(e.target.value) : null,
                  },
                }))
              }
              className="w-full min-h-[44px] sm:min-h-[38px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-50"
            >
              <option value="">Any Month</option>
              {BILLING_MONTH_NAMES.map((name, idx) => (
                <option key={name} value={idx + 1}>
                  {name}
                </option>
              ))}
            </select>
            <select
              aria-label="Other charges collection year"
              disabled={!config.otherCharges.enabled}
              value={config.otherCharges.collectionYear}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  otherCharges: {
                    ...prev.otherCharges,
                    collectionYear: Number(e.target.value) || config.startYear,
                  },
                }))
              }
              className="w-full min-h-[44px] sm:min-h-[38px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 text-base sm:text-xs font-semibold text-slate-900 dark:text-white disabled:opacity-50"
            >
              {yearOptions.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}
