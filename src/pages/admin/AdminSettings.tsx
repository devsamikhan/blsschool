import React, { useState, useEffect } from 'react';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import {
  Save, Globe, Download, Upload, Trash2, RefreshCw,
  CheckCircle2, AlertTriangle, Database, ShieldCheck, Layers
} from 'lucide-react';
import { toast } from 'sonner';
import { ProfileSettings } from '../shared/ProfileSettings';
import { purgeAndBootstrapRootAdminOnly } from '../../lib/dummyDataSeeder';
import { ALL_SYNCED_RESOURCES, pushMutationToSupabase } from '../../lib/supabase/supabaseSync';
import { isSupabaseConfigured } from '../../lib/supabase/client';
import { reactiveStore } from '../../lib/reactiveStore';
import { cn } from '../../lib/utils';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import {
  getTenantUsageMetrics,
  hasModuleEnabled,
  saveTenantConfig,
  upsertSaasTenant,
} from '../../lib/saas/tenantManager';
import { formatPkPhone, formatPkPhoneInput } from '../../lib/phoneUtils';
import type { SaaSModuleKey } from '../../types';

const MODULE_LABELS: { key: SaaSModuleKey; label: string }[] = [
  { key: 'fees', label: 'Fee Ledger & Challans' },
  { key: 'diaries', label: 'Daily Class Diaries' },
  { key: 'attendance', label: 'Attendance Register' },
  { key: 'inventory', label: 'Asset Inventory' },
  { key: 'p2p_mesh', label: 'LAN P2P Mesh Sync' },
  { key: 'cloud_sync', label: 'Cloud Postgres Sync' },
  { key: 'ai_agents', label: 'AI Governance Agents' },
  { key: 'pro_print', label: '3-Part Pro Printing' },
];

interface PendingBackupSummary {
  fileName: string;
  institution: string;
  exportedAt: string;
  totalRecords: number;
  resourceCounts: { resource: string; count: number }[];
  rawBackup: Record<string, any>;
}

export function AdminSettings() {
  const { activeTenant, activeTenantId, refreshTenantConfig } = useAuth();
  const [activeTab, setActiveTab] = useState<'profile' | 'school' | 'backup'>('profile');

  // School Info State with Tenant & LocalStorage Persistence
  const [schoolName, setSchoolName] = useState(() => {
    return activeTenant?.schoolName || localStorage.getItem('bls_school_name') || 'BLS Esakhel (Blended Learning School)';
  });
  const [schoolAddress, setSchoolAddress] = useState(() => {
    return activeTenant?.address || localStorage.getItem('bls_school_address') || 'Main Campus, Isakhel, Mianwali, Punjab';
  });
  const [academicYear, setAcademicYear] = useState(() => {
    return activeTenant?.academicYear || localStorage.getItem('bls_academic_year') || '2026-2027';
  });
  const [schoolPhone, setSchoolPhone] = useState(() => {
    return formatPkPhone(activeTenant?.phone || localStorage.getItem('bls_school_phone') || '+923000000000');
  });
  const [isSavingSchool, setIsSavingSchool] = useState(false);

  useEffect(() => {
    if (!activeTenant) return;
    if (activeTenant.schoolName) setSchoolName(activeTenant.schoolName);
    if (activeTenant.address !== undefined) setSchoolAddress(activeTenant.address || '');
    if (activeTenant.academicYear) setAcademicYear(activeTenant.academicYear);
    if (activeTenant.phone !== undefined) setSchoolPhone(formatPkPhone(activeTenant.phone || ''));
  }, [activeTenant]);

  const [isPurging, setIsPurging] = useState(false);
  const [purgeConfirm, setPurgeConfirm] = useState('');
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<PendingBackupSummary | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);

  const supabaseReady = isSupabaseConfigured();
  const usageMetrics = getTenantUsageMetrics();

  const handleSchoolUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingSchool(true);
    try {
      const cleanName = schoolName.trim();
      const cleanAddress = schoolAddress.trim();
      const cleanPhone = formatPkPhone(schoolPhone);
      setSchoolPhone(cleanPhone);
      localStorage.setItem('bls_school_name', cleanName);
      localStorage.setItem('bls_school_address', cleanAddress);
      localStorage.setItem('bls_academic_year', academicYear);
      localStorage.setItem('bls_school_phone', cleanPhone);

      const targetTenantId = activeTenant?.id || activeTenantId;
      await upsertSaasTenant({
        id: targetTenantId,
        schoolName: cleanName,
        address: cleanAddress,
        phone: cleanPhone,
        academicYear,
      });
      saveTenantConfig({
        tenantId: targetTenantId,
        schoolName: cleanName,
      });
      await refreshTenantConfig().catch(() => null);
      toast.success('Official School Identity Updated & Synced!');
    } catch {
      toast.error('Failed to sync campus identity.');
    } finally {
      setIsSavingSchool(false);
    }
  };

  // 1-Click Complete Database Backup Export
  const handleExportBackup = () => {
    try {
      const metadataKeys = [
        'bls_school_name', 'bls_school_address', 'bls_academic_year', 'bls_school_phone'
      ];

      const backupData: Record<string, any> = {
        exportedAt: new Date().toISOString(),
        institution: schoolName,
        system: 'BLS School Distributed Database',
        version: '2.0.0',
        resources: {} as Record<string, any[]>,
        tables: {} as Record<string, any>,
      };

      ALL_SYNCED_RESOURCES.forEach((res) => {
        const items = reactiveStore.getCollection(res);
        backupData.resources[res] = items;
        backupData.tables[`bls_device_${res}`] = items;
      });

      metadataKeys.forEach((k) => {
        const val = localStorage.getItem(k);
        if (val !== null) {
          backupData.tables[k] = val;
        }
      });

      const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = new Date().toISOString().split('T')[0];
      a.href = url;
      a.download = `BLS_Database_Backup_${dateStr}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Database Backup Downloaded Successfully!');
    } catch {
      toast.error('Failed to create backup export');
    }
  };

  // Parse Backup File & Open Confirmation Modal
  const handleSelectBackupFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const content = event.target?.result as string;
        const backup = JSON.parse(content);
        if (!backup || (!backup.resources && !backup.tables)) {
          throw new Error('Invalid backup schema');
        }

        const resourceCounts: { resource: string; count: number }[] = [];
        let totalRecords = 0;

        ALL_SYNCED_RESOURCES.forEach((res) => {
          const tableKey = `bls_device_${res}`;
          const candidate = backup.resources?.[res] ?? backup.tables?.[tableKey] ?? backup.tables?.[res];
          const count = Array.isArray(candidate) ? candidate.length : 0;
          if (count > 0) {
            resourceCounts.push({ resource: res, count });
            totalRecords += count;
          }
        });

        setPendingBackup({
          fileName: file.name,
          institution: backup.institution || 'Unknown Institution',
          exportedAt: backup.exportedAt || '',
          totalRecords,
          resourceCounts,
          rawBackup: backup,
        });
      } catch {
        toast.error('Failed to read backup. Invalid JSON file format.');
      }
    };
    reader.readAsText(file);
  };

  const handleConfirmRestoreBackup = async () => {
    if (!pendingBackup) return;
    setIsRestoring(true);
    try {
      const backup = pendingBackup.rawBackup;
      const handledTableKeys = new Set<string>();
      const syncPromises: Promise<boolean>[] = [];

      ALL_SYNCED_RESOURCES.forEach((res) => {
        const tableKey = `bls_device_${res}`;
        handledTableKeys.add(tableKey);
        handledTableKeys.add(res);
        const candidate = backup.resources?.[res] ?? backup.tables?.[tableKey] ?? backup.tables?.[res];
        if (Array.isArray(candidate)) {
          reactiveStore.setCollection(res, candidate);
          candidate.forEach((item: Record<string, any>) => {
            if (item && item.id) {
              syncPromises.push(pushMutationToSupabase(res, 'INSERT', item));
            }
          });
        }
      });

      if (backup.tables && typeof backup.tables === 'object') {
        Object.keys(backup.tables).forEach((key) => {
          if (handledTableKeys.has(key)) return;
          const val = backup.tables[key];
          localStorage.setItem(key, typeof val === 'string' ? val : JSON.stringify(val));
        });
      }

      if (syncPromises.length > 0) {
        await Promise.allSettled(syncPromises);
      }

      setPendingBackup(null);
      toast.success('Database Restored Successfully! Reloading in 1s...');
      setTimeout(() => window.location.reload(), 1200);
    } catch {
      toast.error('Failed to restore backup.');
    } finally {
      setIsRestoring(false);
    }
  };

  // Sync Now with Supabase
  const handleSupabaseSync = async () => {
    if (!supabaseReady) {
      toast.warning('Supabase cloud credentials are not configured in this environment.');
      return;
    }
    setIsSyncing(true);
    try {
      await reactiveStore.initSupabaseCloudSync();
      toast.success('Full 17-table Supabase Cloud sync completed!');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Supabase sync failed. Please check your connection.');
    } finally {
      setIsSyncing(false);
    }
  };

  // Safe Data Purge
  const handlePurgeData = async () => {
    if (purgeConfirm !== 'PURGE') {
      toast.error('Please type "PURGE" exactly to confirm.');
      return;
    }

    setIsPurging(true);
    try {
      // Clear all 17 synced resource tables via reactiveStore
      ALL_SYNCED_RESOURCES.forEach((res) => {
        reactiveStore.setCollection(res, []);
      });

      await purgeAndBootstrapRootAdminOnly();
      toast.success('All Test Data Purged! Master Admin (ADM001) is ready.');
      setPurgeConfirm('');
      setTimeout(() => window.location.reload(), 1500);
    } catch {
      toast.error('Failed to purge data');
    } finally {
      setIsPurging(false);
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-16 max-w-5xl mx-auto">
      {/* Header Banner */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 shadow-xs relative overflow-hidden">
        <div className="relative z-10 space-y-3">
          {activeTab !== 'profile' && (
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                School Settings &amp; Database Registry
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
                Manage institutional profile, school identity, backup archives, and production cleanup.
              </p>
            </div>
          )}

          <div className="relative">
            <div className="flex flex-nowrap overflow-x-auto scroll-touch no-scrollbar gap-2 pt-1 pr-8">
              <button
                type="button"
                className={cn(
                  'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap shrink-0',
                  activeTab === 'profile'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                )}
                onClick={() => setActiveTab('profile')}
              >
                Admin Profile
              </button>
              <button
                type="button"
                className={cn(
                  'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap shrink-0',
                  activeTab === 'school'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                )}
                onClick={() => setActiveTab('school')}
              >
                School Identity &amp; SaaS Plan
              </button>
              <button
                type="button"
                className={cn(
                  'px-4 min-h-[44px] py-2 rounded-xl text-xs font-bold transition-all whitespace-nowrap shrink-0',
                  activeTab === 'backup'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                )}
                onClick={() => setActiveTab('backup')}
              >
                Database &amp; Backups
              </button>
            </div>
            <div className="pointer-events-none absolute right-0 top-2 bottom-0 w-8 bg-gradient-to-l from-white dark:from-slate-900 to-transparent sm:hidden" />
          </div>
        </div>
      </div>

      <div>
        {activeTab === 'profile' && <ProfileSettings embedded />}

        {activeTab === 'school' && (
          <div className="space-y-6">
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 md:p-8 shadow-sm space-y-6">
              <div className="flex items-center gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                  <Globe className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">Official School Profile</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">This information syncs with your SaaS campus tenant and appears on passes, slips, and fee vouchers.</p>
                </div>
              </div>

              <form onSubmit={handleSchoolUpdate} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    School Name
                  </label>
                  <input
                    required
                    type="text"
                    value={schoolName}
                    onChange={e => setSchoolName(e.target.value)}
                    className="w-full h-11 min-h-[44px] bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-4 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                      Official Phone / WhatsApp
                    </label>
                    <input
                      required
                      type="tel"
                      inputMode="tel"
                      placeholder="+923001234567"
                      value={schoolPhone}
                      onChange={e => setSchoolPhone(formatPkPhoneInput(e.target.value))}
                      onBlur={() => setSchoolPhone(prev => formatPkPhone(prev))}
                      className="w-full h-11 min-h-[44px] bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-4 text-sm sm:text-xs font-mono font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                      Active Academic Session
                    </label>
                    <select
                      value={academicYear}
                      onChange={e => setAcademicYear(e.target.value)}
                      className="w-full h-11 min-h-[44px] bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-4 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
                    >
                      <option value="2025-2026">Session 2025 - 2026</option>
                      <option value="2026-2027">Session 2026 - 2027</option>
                      <option value="2027-2028">Session 2027 - 2028</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Campus Address
                  </label>
                  <textarea
                    required
                    rows={2}
                    value={schoolAddress}
                    onChange={e => setSchoolAddress(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl p-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none resize-none"
                  />
                </div>

                <div className="pt-3 flex justify-end">
                  <Button type="submit" disabled={isSavingSchool} className="min-h-[44px] h-11 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-xs flex items-center gap-1.5 w-full sm:w-auto justify-center">
                    <Save className="h-4 w-4 shrink-0" /> {isSavingSchool ? 'Saving...' : 'Save School Identity'}
                  </Button>
                </div>
              </form>
            </div>

            {/* SaaS Subscription & Module Entitlements (Read-Only) */}
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 md:p-8 shadow-xs space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-violet-50 dark:bg-violet-950 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
                    <Layers className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-slate-900 dark:text-white">
                      SaaS Subscription &amp; Module Entitlements
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Read-only campus plan limits, quota utilization, and active feature flags.
                    </p>
                  </div>
                </div>
                <span
                  className={cn(
                    'px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase border shrink-0',
                    (activeTenant?.status || usageMetrics.status) === 'active'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                  )}
                >
                  Status: {(activeTenant?.status || usageMetrics.status).replace('_', ' ')}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                    Subscribed Plan
                  </span>
                  <span className="text-sm font-extrabold text-slate-900 dark:text-white mt-1 block">
                    {usageMetrics.tier.name}
                  </span>
                  <span className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 mt-0.5 block">
                    {activeTenant?.planId || usageMetrics.tier.id}
                  </span>
                </div>

                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Student Quota
                    </span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {usageMetrics.activeStudents} / {usageMetrics.tier.maxStudents}
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all',
                        usageMetrics.studentUtilizationPct >= 90 ? 'bg-rose-500' : 'bg-emerald-500'
                      )}
                      style={{ width: `${usageMetrics.studentUtilizationPct}%` }}
                    />
                  </div>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                    {usageMetrics.studentUtilizationPct}% utilized
                  </span>
                </div>

                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      AI Monthly Quota
                    </span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {usageMetrics.aiCallsUsed} / {usageMetrics.aiMonthlyQuota}
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all',
                        usageMetrics.aiUtilizationPct >= 90 ? 'bg-amber-500' : 'bg-indigo-500'
                      )}
                      style={{ width: `${usageMetrics.aiUtilizationPct}%` }}
                    />
                  </div>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                    {usageMetrics.aiUtilizationPct}% used this month
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Module Entitlements
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {MODULE_LABELS.map((mod) => {
                    const enabled = hasModuleEnabled(mod.key, activeTenant);
                    return (
                      <div
                        key={mod.key}
                        className={cn(
                          'flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border text-xs',
                          enabled
                            ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200/80 dark:border-emerald-800/60 text-slate-800 dark:text-slate-200'
                            : 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 text-slate-400'
                        )}
                      >
                        <span className="font-semibold flex items-center gap-2 min-w-0">
                          <ShieldCheck className={cn('h-3.5 w-3.5 shrink-0', enabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400')} />
                          <span className="truncate">{mod.label}</span>
                        </span>
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded text-[10px] font-bold uppercase shrink-0',
                            enabled
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                              : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-400'
                          )}
                        >
                          {enabled ? 'Enabled' : 'Locked'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'backup' && (
          <div className="space-y-6">
            {/* Live Supabase Online Database Card */}
            <div
              className={cn(
                'bg-white dark:bg-slate-900 rounded-3xl border p-4 sm:p-6 md:p-8 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4',
                supabaseReady
                  ? 'border-emerald-200/80 dark:border-emerald-900/60'
                  : 'border-amber-200/80 dark:border-amber-900/60'
              )}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={cn(
                    'w-10 h-10 rounded-xl flex items-center justify-center shrink-0',
                    supabaseReady
                      ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400'
                      : 'bg-amber-50 dark:bg-amber-950 text-amber-600 dark:text-amber-400'
                  )}
                >
                  {supabaseReady ? <CheckCircle2 className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white flex flex-wrap items-center gap-2">
                    Supabase Online Postgres Database
                    <span
                      className={cn(
                        'px-2 py-0.5 rounded-md text-[10px] font-bold uppercase',
                        supabaseReady
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                      )}
                    >
                      {supabaseReady ? 'Connected (17 Tables)' : 'Not Configured'}
                    </span>
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    {supabaseReady
                      ? 'Real-time cloud persistence across Users, Admissions, Attendance, Class Diaries, Fee Records & Reports.'
                      : 'Running in offline device-storage mode. Configure Supabase URL and anon key to enable cloud sync.'}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                disabled={isSyncing || !supabaseReady}
                onClick={handleSupabaseSync}
                className="min-h-[44px] h-11 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5 shrink-0 w-full sm:w-auto disabled:opacity-50"
              >
                <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', isSyncing && 'animate-spin')} />
                {isSyncing ? 'Syncing...' : 'Sync Now with Supabase'}
              </Button>
            </div>

            {/* Backup & Restore Card */}
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 md:p-8 shadow-xs space-y-5">
              <div className="flex items-center gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <Database className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">Database Backup &amp; Disaster Recovery</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Download a complete snapshot of all school records or restore from a previous backup file.</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
                  <div>
                    <h3 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                      Export Full Backup (.json)
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Saves all students, staff, classes, fee challans, and attendance into a secure local file.
                    </p>
                  </div>
                  <Button
                    type="button"
                    onClick={handleExportBackup}
                    className="w-full min-h-[44px] h-11 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-2"
                  >
                    <Download className="h-4 w-4 shrink-0" /> Download Backup Archive
                  </Button>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
                  <div>
                    <h3 className="text-xs font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                      Restore from Backup
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Upload a previously exported JSON backup file and review its summary before restoring.
                    </p>
                  </div>
                  <label className="w-full min-h-[44px] h-11 rounded-xl bg-slate-800 hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-2 cursor-pointer transition-colors">
                    <Upload className="h-4 w-4 shrink-0" /> Select Backup File
                    <input type="file" accept=".json" onChange={handleSelectBackupFile} className="hidden" />
                  </label>
                </div>
              </div>
            </div>

            {/* Red Zone: Factory Reset & Test Data Purge */}
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-rose-200 dark:border-rose-900/60 p-4 sm:p-6 md:p-8 shadow-xs space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950 text-rose-600 flex items-center justify-center shrink-0">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-rose-700 dark:text-rose-400">
                    Production Clean-Up: Purge All Test Records
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Removes all test students, sample classes, and dummy fee records. The Root Admin (<span className="font-mono font-bold">ADM001</span>) is preserved.
                  </p>
                </div>
              </div>

              <div className="p-4 bg-rose-50/50 dark:bg-rose-950/20 rounded-2xl border border-rose-200 dark:border-rose-800 space-y-3">
                <p className="text-xs font-semibold text-rose-800 dark:text-rose-300">
                  To confirm you want to wipe test data and start fresh for the real school term, please type <span className="font-mono font-bold bg-rose-100 dark:bg-rose-900 px-1.5 py-0.5 rounded text-rose-900 dark:text-white">PURGE</span> below:
                </p>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={purgeConfirm}
                    onChange={(e) => setPurgeConfirm(e.target.value)}
                    placeholder="Type PURGE here"
                    className="flex-1 min-h-[44px] h-11 rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-800 px-3 text-sm sm:text-xs font-mono font-bold text-rose-900 dark:text-white outline-none"
                  />
                  <Button
                    type="button"
                    onClick={handlePurgeData}
                    disabled={isPurging || purgeConfirm !== 'PURGE'}
                    className="min-h-[44px] h-11 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5 w-full sm:w-auto disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4 shrink-0" /> {isPurging ? 'Purging...' : 'Wipe Test Data & Reset'}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Restore Backup Summary Confirmation Modal */}
      <AppModal
        isOpen={!!pendingBackup}
        onClose={() => !isRestoring && setPendingBackup(null)}
        title="Confirm Database Restore"
        subtitle="Review backup contents before overwriting current local school data"
        maxWidth="md"
      >
        {pendingBackup && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <p>
                Restoring from <span className="font-mono font-bold break-all">{pendingBackup.fileName}</span> will overwrite existing records for all matching collections.
              </p>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-4 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400 shrink-0">Institution</span>
                <span className="font-bold text-slate-900 dark:text-white text-right break-words min-w-0">{pendingBackup.institution}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400 shrink-0">Exported At</span>
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 text-right break-words min-w-0">
                  {pendingBackup.exportedAt && !Number.isNaN(new Date(pendingBackup.exportedAt).getTime())
                    ? new Date(pendingBackup.exportedAt).toLocaleString()
                    : 'Not specified'}
                </span>
              </div>
              <div className="flex justify-between gap-2 pt-1 border-t border-slate-200 dark:border-slate-700">
                <span className="text-slate-500 dark:text-slate-400 font-semibold">Total Records</span>
                <span className="font-extrabold text-indigo-600 dark:text-indigo-400">
                  {pendingBackup.totalRecords.toLocaleString()}
                </span>
              </div>
            </div>

            {pendingBackup.resourceCounts.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Record Counts by Collection
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto custom-scrollbar pr-1">
                  {pendingBackup.resourceCounts.map((item) => (
                    <div
                      key={item.resource}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-xs"
                    >
                      <span className="text-slate-600 dark:text-slate-300 capitalize truncate">{item.resource}</span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white shrink-0">{item.count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                disabled={isRestoring}
                onClick={() => setPendingBackup(null)}
                className="min-h-[44px] h-11 px-4 rounded-xl text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={isRestoring}
                onClick={handleConfirmRestoreBackup}
                className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold whitespace-normal text-center leading-tight"
              >
                {isRestoring ? 'Restoring...' : 'Confirm & Restore Database'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
