import React, { useState } from 'react';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import {
  Save, Globe, Download, Upload, Trash2, RefreshCw,
  CheckCircle2, AlertTriangle, Database
} from 'lucide-react';
import { toast } from 'sonner';
import { ProfileSettings } from '../shared/ProfileSettings';
import { purgeAndBootstrapRootAdminOnly } from '../../lib/dummyDataSeeder';
import { ALL_SYNCED_RESOURCES, pushMutationToSupabase } from '../../lib/supabase/supabaseSync';
import { isSupabaseConfigured } from '../../lib/supabase/client';
import { reactiveStore } from '../../lib/reactiveStore';
import { cn } from '../../lib/utils';

interface PendingBackupSummary {
  fileName: string;
  institution: string;
  exportedAt: string;
  totalRecords: number;
  resourceCounts: { resource: string; count: number }[];
  rawBackup: Record<string, any>;
}

export function AdminSettings() {
  const [activeTab, setActiveTab] = useState<'profile' | 'school' | 'backup'>('profile');

  // School Info State with Persistence
  const [schoolName, setSchoolName] = useState(() => {
    return localStorage.getItem('bls_school_name') || 'BLS Esakhel (Blended Learning School)';
  });
  const [schoolAddress, setSchoolAddress] = useState(() => {
    return localStorage.getItem('bls_school_address') || 'Main Campus, Isakhel, Mianwali, Punjab';
  });
  const [academicYear, setAcademicYear] = useState(() => {
    return localStorage.getItem('bls_academic_year') || '2026-2027';
  });
  const [schoolPhone, setSchoolPhone] = useState(() => {
    return localStorage.getItem('bls_school_phone') || '+92 300 0000000';
  });

  const [isPurging, setIsPurging] = useState(false);
  const [purgeConfirm, setPurgeConfirm] = useState('');
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<PendingBackupSummary | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);

  const supabaseReady = isSupabaseConfigured();

  const handleSchoolUpdate = (e: React.FormEvent) => {
    e.preventDefault();
    localStorage.setItem('bls_school_name', schoolName);
    localStorage.setItem('bls_school_address', schoolAddress);
    localStorage.setItem('bls_academic_year', academicYear);
    localStorage.setItem('bls_school_phone', schoolPhone);
    toast.success('Official School Identity Updated & Saved!');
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
    <div className="space-y-6 animate-in fade-in duration-500 pb-16">
      {/* Header Banner */}
      <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 p-6 sm:p-8 shadow-xs relative overflow-hidden">
        <div className="relative z-10 space-y-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              School Settings &amp; Database Registry
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
              Manage institutional profile, school identity, backup archives, and production cleanup.
            </p>
          </div>

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="button"
              className={cn(
                'px-4 min-h-[40px] py-2 rounded-xl text-xs font-bold transition-all',
                activeTab === 'profile'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              )}
              onClick={() => setActiveTab('profile')}
            >
              Admin Profile
            </button>
            <button
              type="button"
              className={cn(
                'px-4 min-h-[40px] py-2 rounded-xl text-xs font-bold transition-all',
                activeTab === 'school'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              )}
              onClick={() => setActiveTab('school')}
            >
              School Identity
            </button>
            <button
              type="button"
              className={cn(
                'px-4 min-h-[40px] py-2 rounded-xl text-xs font-bold transition-all',
                activeTab === 'backup'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              )}
              onClick={() => setActiveTab('backup')}
            >
              Database &amp; Backups
            </button>
          </div>
        </div>
      </div>

      <div className="max-w-4xl">
        {activeTab === 'profile' && <ProfileSettings />}

        {activeTab === 'school' && (
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 p-6 sm:p-8 shadow-xs space-y-6">
            <div className="flex items-center gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                <Globe className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">Official School Profile</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">This information will appear on official student passes, slips, and fee vouchers.</p>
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
                  className="w-full h-11 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-4 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Official Phone / WhatsApp
                  </label>
                  <input
                    required
                    type="text"
                    value={schoolPhone}
                    onChange={e => setSchoolPhone(e.target.value)}
                    className="w-full h-11 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-4 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Active Academic Session
                  </label>
                  <select
                    value={academicYear}
                    onChange={e => setAcademicYear(e.target.value)}
                    className="w-full h-11 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-4 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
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
                  className="w-full bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl p-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none resize-none"
                />
              </div>

              <div className="pt-3 flex justify-end">
                <Button type="submit" className="h-10 px-6 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-xs flex items-center gap-1.5">
                  <Save className="h-4 w-4" /> Save School Identity
                </Button>
              </div>
            </form>
          </div>
        )}

        {activeTab === 'backup' && (
          <div className="space-y-6">
            {/* Live Supabase Online Database Card */}
            <div
              className={cn(
                'bg-white dark:bg-slate-900 rounded-3xl border p-6 sm:p-8 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4',
                supabaseReady
                  ? 'border-emerald-200/80 dark:border-emerald-900/60'
                  : 'border-amber-200/80 dark:border-amber-900/60'
              )}
            >
              <div className="flex items-center gap-3">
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
                <div>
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
                className="h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-xs flex items-center gap-1.5 shrink-0 disabled:opacity-50"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', isSyncing && 'animate-spin')} />
                {isSyncing ? 'Syncing...' : 'Sync Now with Supabase'}
              </Button>
            </div>

            {/* Backup & Restore Card */}
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/80 dark:border-slate-800 p-6 sm:p-8 shadow-xs space-y-5">
              <div className="flex items-center gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <Database className="h-5 w-5" />
                </div>
                <div>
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
                    className="w-full h-10 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-2"
                  >
                    <Download className="h-4 w-4" /> Download Backup Archive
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
                  <label className="w-full h-10 rounded-xl bg-slate-800 hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-2 cursor-pointer transition-colors">
                    <Upload className="h-4 w-4" /> Select Backup File
                    <input type="file" accept=".json" onChange={handleSelectBackupFile} className="hidden" />
                  </label>
                </div>
              </div>
            </div>

            {/* Red Zone: Factory Reset & Test Data Purge */}
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-rose-200 dark:border-rose-900/60 p-6 sm:p-8 shadow-xs space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950 text-rose-600 flex items-center justify-center">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div>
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
                    className="flex-1 h-10 rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-800 px-3 text-xs font-mono font-bold text-rose-900 dark:text-white outline-none"
                  />
                  <Button
                    type="button"
                    onClick={handlePurgeData}
                    disabled={isPurging || purgeConfirm !== 'PURGE'}
                    className="h-10 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" /> {isPurging ? 'Purging...' : 'Wipe Test Data & Reset'}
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
                Restoring from <span className="font-mono font-bold">{pendingBackup.fileName}</span> will overwrite existing records for all matching collections.
              </p>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-4 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Institution</span>
                <span className="font-bold text-slate-900 dark:text-white text-right">{pendingBackup.institution}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400">Exported At</span>
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200 text-right">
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
                <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto custom-scrollbar pr-1">
                  {pendingBackup.resourceCounts.map((item) => (
                    <div
                      key={item.resource}
                      className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-xs"
                    >
                      <span className="text-slate-600 dark:text-slate-300 capitalize truncate">{item.resource}</span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white">{item.count}</span>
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
                className="h-10 px-4 rounded-xl text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={isRestoring}
                onClick={handleConfirmRestoreBackup}
                className="h-10 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold"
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
