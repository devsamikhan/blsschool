import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Rocket,
  Plus,
  Monitor,
  Smartphone,
  Globe,
  Layers,
  UploadCloud,
  FileCheck2,
  Copy,
  Check,
  Trash2,
  RefreshCw,
  ShieldAlert,
  ExternalLink,
  CheckCircle2,
  PauseCircle,
  Loader2,
  ChevronDown,
  ChevronRight,
  Eye,
  Edit3,
} from 'lucide-react';
import { toast } from 'sonner';

import {
  fetchReleasesCatalog,
  publishAppRelease,
  computeFileSha256,
  compareSemver,
  formatBytes,
  versionToBuildNumber,
  CURRENT_APP_VERSION,
  CURRENT_BUILD_NUMBER,
  type AppReleaseRecord,
  type ReleasePlatform,
  type UpdateChannel,
} from '@/lib/updater/updateService';
import {
  fetchAppReleases,
  upsertAppRelease,
  deleteAppRelease,
} from '@/lib/supabase/supabaseSync';
import { assertSuperAdminSessionOrHeadless } from '@/lib/saas/tenantManager';
import { isSupabaseConfigured } from '@/lib/supabase/client';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { channelRegistry } from '@/lib/realtime';
import { EVENTS, useEventListener } from '@/lib/events';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { cn } from '@/lib/utils';
import type { AppRelease } from '@/types';

const PLATFORM_FILTERS: Array<{ id: ReleasePlatform; label: string }> = [
  { id: 'all', label: 'All Platforms' },
  { id: 'windows', label: 'Windows EXE' },
  { id: 'android', label: 'Android APK' },
  { id: 'pwa', label: 'Web / PWA' },
];

const CHANNEL_FILTERS: Array<{ id: 'all' | UpdateChannel; label: string }> = [
  { id: 'all', label: 'All Channels' },
  { id: 'stable', label: 'Stable' },
  { id: 'beta', label: 'Beta' },
];

function toReleaseRecord(r: AppRelease): AppReleaseRecord {
  return {
    id: r.id,
    platform: r.platform,
    channel: r.channel,
    version: r.version,
    build_number: r.buildNumber,
    min_supported_version: r.minSupportedVersion,
    is_mandatory: r.isMandatory,
    is_active: r.isActive,
    download_url: r.downloadUrl,
    updater_manifest_url: r.updaterManifestUrl || null,
    updater_signature: r.updaterSignature || null,
    sha256: r.sha256 || null,
    file_size_bytes: r.fileSizeBytes,
    release_notes: r.releaseNotes,
    published_by: r.publishedBy,
    published_at: r.publishedAt,
    created_at: r.createdAt,
    updated_at: r.updatedAt,
  };
}

function toCamelRelease(r: AppReleaseRecord): AppRelease {
  return {
    id: r.id,
    platform: r.platform,
    channel: r.channel,
    version: r.version,
    buildNumber: r.build_number,
    minSupportedVersion: r.min_supported_version,
    isMandatory: r.is_mandatory,
    isActive: r.is_active,
    downloadUrl: r.download_url,
    updaterManifestUrl: r.updater_manifest_url || '',
    updaterSignature: r.updater_signature || '',
    sha256: r.sha256 || '',
    fileSizeBytes: r.file_size_bytes,
    releaseNotes: r.release_notes,
    publishedBy: r.published_by || 'SUP001',
    publishedAt: r.published_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function PlatformIcon({ platform, className }: { platform: ReleasePlatform; className?: string }) {
  if (platform === 'windows') return <Monitor className={cn('text-sky-500', className)} />;
  if (platform === 'android') return <Smartphone className={cn('text-emerald-500', className)} />;
  if (platform === 'pwa') return <Globe className={cn('text-indigo-500', className)} />;
  return <Layers className={cn('text-violet-500', className)} />;
}

export function SuperAdminReleases() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    return channelRegistry.subscribe({
      key: 'saas:global',
      tables: ['saas_tenants', 'saas_plans', 'saas_invoices', 'app_releases'],
      debounceMs: 250,
      onChange: ({ table }) => {
        if (table === 'app_releases' || table === '*') {
          void queryClient.invalidateQueries({ queryKey: ['saas-app-releases-all'] });
          void queryClient.invalidateQueries({ queryKey: ['saas-releases-dashboard'] });
        }
      },
    });
  }, [queryClient]);

  useEventListener(EVENTS.SAAS_CHANGE, () => {
    void queryClient.invalidateQueries({ queryKey: ['saas-app-releases-all'] });
    void queryClient.invalidateQueries({ queryKey: ['saas-releases-dashboard'] });
  });
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [platformFilter, setPlatformFilter] = useState<ReleasePlatform>('all');
  const [channelFilter, setChannelFilter] = useState<'all' | UpdateChannel>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyReleaseId, setBusyReleaseId] = useState<string | null>(null);
  const [deletingRelease, setDeletingRelease] = useState<AppReleaseRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmMandatoryTarget, setConfirmMandatoryTarget] = useState<AppReleaseRecord | null>(null);

  // Publish Modal State
  const [isPublishOpen, setIsPublishOpen] = useState(false);
  const [showAdvancedSigning, setShowAdvancedSigning] = useState(false);
  const [showNotesPreview, setShowNotesPreview] = useState(false);
  const [relPlatform, setRelPlatform] = useState<ReleasePlatform>('windows');
  const [relChannel, setRelChannel] = useState<UpdateChannel>('stable');
  const [relVersion, setRelVersion] = useState('2.1.1');
  const [relBuildNumber, setRelBuildNumber] = useState(() => String(versionToBuildNumber('2.1.1')));
  const [buildEditedManually, setBuildEditedManually] = useState(false);
  const [relMinSupported, setRelMinSupported] = useState('2.0.0');
  const [relDownloadUrl, setRelDownloadUrl] = useState('');
  const [relManifestUrl, setRelManifestUrl] = useState('');
  const [relSignature, setRelSignature] = useState('');
  const [relSha256, setRelSha256] = useState('');
  const [relFileSizeBytes, setRelFileSizeBytes] = useState(0);
  const [relFileName, setRelFileName] = useState('');
  const [isHashingFile, setIsHashingFile] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [relMandatory, setRelMandatory] = useState(false);
  const [relActive, setRelActive] = useState(true);
  const [relNotes, setRelNotes] = useState('');
  const [isPublishing, setIsPublishing] = useState(false);

  const supabaseReady = isSupabaseConfigured();

  const { data: releases = [], isLoading } = useQuery<AppReleaseRecord[]>({
    queryKey: ['saas-app-releases-all'],
    queryFn: async () => {
      if (supabaseReady) {
        const cloud = await fetchReleasesCatalog({ includeInactive: true });
        if (cloud.length > 0) return cloud;
      }
      const cached = await fetchAppReleases();
      return cached.map(toReleaseRecord);
    },
  });

  useEffect(() => {
    if (searchParams.get('action') === 'publish') {
      setIsPublishOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('action');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const liveProductionHeads = useMemo(() => {
    const pickHead = (platform: 'windows' | 'android' | 'pwa'): AppReleaseRecord | null => {
      const matching = releases.filter(
        (r) =>
          r.is_active &&
          r.channel === 'stable' &&
          (r.platform === platform || r.platform === 'all')
      );
      if (matching.length === 0) return null;
      return [...matching].sort((a, b) => {
        const cmp = compareSemver(b.version, a.version);
        if (cmp !== 0) return cmp;
        return (b.build_number || 0) - (a.build_number || 0);
      })[0];
    };

    return [
      { id: 'windows' as const, label: 'Windows Stable', release: pickHead('windows') },
      { id: 'android' as const, label: 'Android Stable', release: pickHead('android') },
      { id: 'pwa' as const, label: 'Web / PWA Stable', release: pickHead('pwa') },
    ];
  }, [releases]);

  const filteredReleases = useMemo(() => {
    return releases.filter((r) => {
      if (platformFilter !== 'all' && r.platform !== platformFilter && r.platform !== 'all') {
        return false;
      }
      if (channelFilter !== 'all' && r.channel !== channelFilter) {
        return false;
      }
      return true;
    });
  }, [releases, platformFilter, channelFilter]);

  const resetPublishForm = () => {
    setRelPlatform('windows');
    setRelChannel('stable');
    setRelVersion('2.1.1');
    setRelBuildNumber(String(versionToBuildNumber('2.1.1')));
    setBuildEditedManually(false);
    setRelMinSupported('2.0.0');
    setRelDownloadUrl('');
    setRelManifestUrl('');
    setRelSignature('');
    setRelSha256('');
    setRelFileSizeBytes(0);
    setRelFileName('');
    setRelMandatory(false);
    setRelActive(true);
    setRelNotes('');
    setShowAdvancedSigning(false);
    setShowNotesPreview(false);
  };

  const handleVersionChange = (val: string) => {
    setRelVersion(val);
    if (!buildEditedManually) {
      const clean = val.trim().replace(/^v/i, '');
      if (/^\d+\.\d+\.\d+/.test(clean)) {
        setRelBuildNumber(String(versionToBuildNumber(clean)));
      }
    }
  };

  const processSelectedFile = async (file: File) => {
    setIsHashingFile(true);
    setRelFileName(file.name);
    setRelFileSizeBytes(file.size);
    try {
      const hash = await computeFileSha256(file);
      setRelSha256(hash);
      toast.success(`SHA-256 computed for ${file.name} (${formatBytes(file.size)})`);
    } catch {
      toast.error('Failed to compute SHA-256 checksum for this file.');
    } finally {
      setIsHashingFile(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void processSelectedFile(file);
    }
    e.target.value = '';
  };

  const handleFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void processSelectedFile(file);
    }
  };

  const handlePublishSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsPublishing(true);
    try {
      assertSuperAdminSessionOrHeadless('publish app release');
      const res = await publishAppRelease({
        platform: relPlatform,
        channel: relChannel,
        version: relVersion.trim(),
        build_number: Number(relBuildNumber) || versionToBuildNumber(relVersion),
        min_supported_version: relMinSupported.trim() || '1.0.0',
        is_mandatory: relMandatory,
        is_active: relActive,
        download_url:
          relPlatform === 'pwa' ? relDownloadUrl.trim() || '/' : relDownloadUrl.trim(),
        updater_manifest_url: relManifestUrl.trim() || undefined,
        updater_signature: relSignature.trim() || undefined,
        sha256: relSha256.trim() || undefined,
        file_size_bytes: relFileSizeBytes,
        release_notes: relNotes.trim(),
        published_by: user?.schoolId || 'SUP001',
      });

      if (!res.success) {
        toast.error(res.error || 'Failed to publish release.');
        return;
      }

      if (res.release) {
        await upsertAppRelease(toCamelRelease(res.release)).catch(() => {});
      }

      await queryClient.invalidateQueries({ queryKey: ['saas-app-releases-all'] });
      await queryClient.invalidateQueries({ queryKey: ['saas-releases-dashboard'] });
      toast.success(`Release v${relVersion.trim()} (${relPlatform.toUpperCase()}) published!`);
      setIsPublishOpen(false);
      resetPublishForm();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unexpected error publishing release.');
    } finally {
      setIsPublishing(false);
    }
  };

  const handleToggleReleaseField = async (
    release: AppReleaseRecord,
    field: 'is_active' | 'is_mandatory'
  ) => {
    setBusyReleaseId(release.id);
    try {
      assertSuperAdminSessionOrHeadless('update app release');
      const camel = toCamelRelease(release);
      if (field === 'is_active') {
        camel.isActive = !release.is_active;
      } else {
        camel.isMandatory = !release.is_mandatory;
      }
      await upsertAppRelease(camel);
      await queryClient.invalidateQueries({ queryKey: ['saas-app-releases-all'] });
      await queryClient.invalidateQueries({ queryKey: ['saas-releases-dashboard'] });
      toast.success(
        field === 'is_active'
          ? `Release v${release.version} ${camel.isActive ? 'activated' : 'paused'}.`
          : `Mandatory flag ${camel.isMandatory ? 'enabled' : 'disabled'} for v${release.version}.`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update release.');
    } finally {
      setBusyReleaseId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingRelease) return;
    setIsDeleting(true);
    try {
      assertSuperAdminSessionOrHeadless('delete app release');
      const ok = await deleteAppRelease(deletingRelease.id);
      if (!ok) {
        toast.error('Unable to delete release from Supabase.');
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ['saas-app-releases-all'] });
      await queryClient.invalidateQueries({ queryKey: ['saas-releases-dashboard'] });
      toast.success(`Deleted release v${deletingRelease.version}.`);
      setDeletingRelease(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete release.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleCopySha = async (id: string, sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedId(id);
      toast.success('SHA-256 checksum copied.');
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      toast.error('Clipboard access denied.');
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 pb-16">
        <Skeleton className="h-32 w-full rounded-2xl" />
        <Skeleton className="h-20 w-full rounded-2xl" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-52 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-16 min-w-0">
      {/* Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                App Releases
              </h1>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 text-xs font-semibold rounded-md tabular-nums">
                v{CURRENT_APP_VERSION} ({CURRENT_BUILD_NUMBER})
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Publish signed Windows, Android, and Web builds.
            </p>
          </div>

          <div className="flex flex-wrap gap-2 w-full sm:w-auto">
            <Button
              type="button"
              variant="outline"
              onClick={() => queryClient.invalidateQueries({ queryKey: ['saas-app-releases-all'] })}
              className="min-h-[44px] h-auto py-2.5 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              <RefreshCw className="h-4 w-4 mr-1.5 shrink-0" />
              Refresh
            </Button>
            <Button
              type="button"
              onClick={() => {
                resetPublishForm();
                setIsPublishOpen(true);
              }}
              className="flex-1 sm:flex-initial min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm whitespace-normal text-center"
            >
              <Plus className="h-4 w-4 mr-1.5 shrink-0" />
              Publish New Release
            </Button>
          </div>
        </div>
      </div>

      {!supabaseReady && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 p-4 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-3">
          <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" />
          <div>
            <p className="font-bold">Supabase Cloud Not Configured in Current Runtime</p>
            <p className="mt-0.5 opacity-90">
              Publishing to `app_releases` requires active `VITE_SUPABASE_URL` and publishable key credentials.
            </p>
          </div>
        </div>
      )}

      {/* Live Production Heads Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
        {liveProductionHeads.map((head) => (
          <div
            key={head.id}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm flex items-center justify-between gap-3 min-w-0"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-10 w-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700 flex items-center justify-center shrink-0">
                <PlatformIcon platform={head.id} className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
                  {head.label}
                </p>
                <p className="text-base font-extrabold text-slate-900 dark:text-white tabular-nums truncate">
                  {head.release ? `v${head.release.version}` : `v${CURRENT_APP_VERSION} (Local)`}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {head.release
                    ? `Build #${head.release.build_number}${head.release.is_mandatory ? ' • Mandatory' : ''}`
                    : 'No cloud stable head'}
                </p>
              </div>
            </div>
            <span
              className={cn(
                'px-2 py-0.5 rounded-md text-[10px] font-bold uppercase shrink-0',
                head.release
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                  : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
              )}
            >
              {head.release ? 'Live' : 'Default'}
            </span>
          </div>
        ))}
      </div>

      {/* Platform & Channel Filters */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {PLATFORM_FILTERS.map((pf) => {
              const active = platformFilter === pf.id;
              return (
                <button
                  key={pf.id}
                  type="button"
                  onClick={() => setPlatformFilter(pf.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-all',
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                      : 'bg-slate-50 dark:bg-slate-800/50 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  )}
                >
                  <PlatformIcon
                    platform={pf.id}
                    className={cn('h-3.5 w-3.5', active && 'text-white')}
                  />
                  <span>{pf.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-2">
            {CHANNEL_FILTERS.map((cf) => {
              const active = channelFilter === cf.id;
              return (
                <button
                  key={cf.id}
                  type="button"
                  onClick={() => setChannelFilter(cf.id)}
                  className={cn(
                    'inline-flex items-center min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-all',
                    active
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white shadow-sm'
                      : 'bg-slate-50 dark:bg-slate-800/50 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  )}
                >
                  {cf.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Releases Catalog */}
      {filteredReleases.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
          <EmptyState
            icon={Rocket}
            title="No Releases Found"
            description="Publish your first Windows EXE, Android APK, or Web/PWA build to start OTA distribution."
            action={
              <Button
                type="button"
                onClick={() => {
                  resetPublishForm();
                  setIsPublishOpen(true);
                }}
                className="min-h-[44px] rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-4"
              >
                <Plus className="h-4 w-4 mr-1.5" />
                Publish New Release
              </Button>
            }
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredReleases.map((rel) => {
            const busy = busyReleaseId === rel.id;
            return (
              <div
                key={rel.id}
                className={cn(
                  'bg-white dark:bg-slate-900 border rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col justify-between gap-4 min-w-0 transition-opacity',
                  rel.is_active
                    ? 'border-slate-200 dark:border-slate-800'
                    : 'border-slate-200/70 dark:border-slate-800/60 opacity-80'
                )}
              >
                <div className="space-y-3 min-w-0">
                  {/* Top Badges */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-bold uppercase">
                        <PlatformIcon platform={rel.platform} className="h-3.5 w-3.5" />
                        {rel.platform}
                      </span>
                      <span
                        className={cn(
                          'px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase',
                          rel.channel === 'beta'
                            ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400'
                            : 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-400'
                        )}
                      >
                        {rel.channel}
                      </span>
                      {rel.is_mandatory && (
                        <span className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-400 text-[11px] font-bold uppercase">
                          Mandatory
                        </span>
                      )}
                    </div>

                    <span
                      className={cn(
                        'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold',
                        rel.is_active
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400'
                          : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                      )}
                    >
                      {rel.is_active ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <PauseCircle className="h-3.5 w-3.5" />
                      )}
                      {rel.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </div>

                  {/* Version & Meta */}
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <h3 className="text-lg font-extrabold text-slate-900 dark:text-white">
                        v{rel.version}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Build #{rel.build_number} • Min supported v{rel.min_supported_version || '1.0.0'}
                      </p>
                    </div>
                    <div className="text-left min-[360px]:text-right text-xs text-slate-500 dark:text-slate-400">
                      <p className="font-semibold text-slate-700 dark:text-slate-200">
                        {rel.file_size_bytes > 0 ? formatBytes(rel.file_size_bytes) : 'Size N/A'}
                      </p>
                      <p className="text-[11px]">
                        {rel.published_at ? new Date(rel.published_at).toLocaleDateString() : '—'}
                      </p>
                    </div>
                  </div>

                  {/* Download URL & SHA-256 */}
                  <div className="space-y-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 p-3 border border-slate-100 dark:border-slate-800 text-xs">
                    <div className="flex flex-col min-[420px]:flex-row min-[420px]:items-center justify-between gap-1 min-[420px]:gap-2 min-w-0">
                      <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 shrink-0">
                        Download URL
                      </span>
                      {rel.download_url && rel.download_url !== '/' ? (
                        <a
                          href={rel.download_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 min-h-[44px] px-1 text-indigo-600 dark:text-indigo-400 font-semibold truncate hover:underline min-w-0"
                        >
                          <span className="truncate">{rel.download_url}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      ) : (
                        <span className="inline-flex items-center min-h-[44px] px-1 text-slate-600 dark:text-slate-300 font-medium truncate">
                          Web / PWA In-App Reload (/)
                        </span>
                      )}
                    </div>

                    {rel.sha256 && (
                      <div className="flex flex-col min-[420px]:flex-row min-[420px]:items-center justify-between gap-1 min-[420px]:gap-2 min-w-0">
                        <span className="text-[10px] font-bold uppercase text-slate-400 shrink-0">
                          SHA-256
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopySha(rel.id, rel.sha256 || '')}
                          className="inline-flex items-center gap-1.5 min-h-[44px] px-1 font-mono text-[11px] text-slate-700 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 truncate min-w-0"
                          title="Copy SHA-256"
                        >
                          <span className="truncate">{rel.sha256}</span>
                          {copiedId === rel.id ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                          ) : (
                            <Copy className="h-3.5 w-3.5 shrink-0" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Release Notes Preview */}
                  {rel.release_notes && (
                    <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line line-clamp-3 leading-relaxed">
                      {rel.release_notes}
                    </p>
                  )}
                </div>

                {/* Quick Controls */}
                <div className="grid grid-cols-1 min-[380px]:grid-cols-3 gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => handleToggleReleaseField(rel, 'is_active')}
                    className="min-h-[44px] h-auto py-2 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 px-2"
                  >
                    <span>{rel.is_active ? 'Pause' : 'Activate'}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      if (rel.is_active) {
                        setConfirmMandatoryTarget(rel);
                      } else {
                        void handleToggleReleaseField(rel, 'is_mandatory');
                      }
                    }}
                    className={cn(
                      'min-h-[44px] h-auto py-2 rounded-xl text-xs font-semibold px-2',
                      rel.is_mandatory
                        ? 'border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400'
                        : 'border-slate-200 dark:border-slate-700'
                    )}
                  >
                    <span>{rel.is_mandatory ? 'Optional' : 'Mandatory'}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setDeletingRelease(rel)}
                    className="min-h-[44px] h-auto py-2 rounded-xl text-xs font-semibold border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 px-2"
                  >
                    <Trash2 className="h-3.5 w-3.5 mr-1 shrink-0" />
                    <span>Delete</span>
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Publish New Release Modal */}
      <AppModal
        isOpen={isPublishOpen}
        onClose={() => setIsPublishOpen(false)}
        title="Publish Cross-Platform App Release"
        subtitle="Drop your local .exe / .apk installer to auto-compute SHA-256 & byte size."
        maxWidth="2xl"
      >
        <form onSubmit={handlePublishSubmit} className="space-y-4">
          {/* File Dropzone / Picker for real SHA-256 */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingFile(true);
            }}
            onDragLeave={() => setIsDraggingFile(false)}
            onDrop={handleFileDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={cn(
              'rounded-2xl border-2 border-dashed p-4 sm:p-5 text-center cursor-pointer transition-colors min-h-[96px] flex flex-col items-center justify-center gap-2',
              isDraggingFile
                ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/30'
                : 'border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 hover:border-indigo-400'
            )}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".exe,.msi,.apk,.aab,.zip,.json"
              onChange={handleFileInputChange}
              className="hidden"
            />
            {isHashingFile ? (
              <div className="flex items-center gap-2 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                <Loader2 className="h-5 w-5 animate-spin" />
                <span>Computing WebCrypto SHA-256 checksum...</span>
              </div>
            ) : relFileName ? (
              <div className="flex flex-col items-center gap-1 text-xs">
                <div className="flex items-center gap-1.5 font-bold text-emerald-600 dark:text-emerald-400">
                  <FileCheck2 className="h-5 w-5" />
                  <span className="break-all">{relFileName}</span>
                </div>
                <span className="text-slate-500 dark:text-slate-400">
                  {formatBytes(relFileSizeBytes)} • Tap to replace file
                </span>
              </div>
            ) : (
              <>
                <UploadCloud className="h-6 w-6 text-indigo-500" />
                <p className="text-xs font-bold text-slate-800 dark:text-slate-200">
                  Drop local installer (.exe, .apk) or tap to pick file
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Automatically calculates exact SHA-256 digest &amp; file size in-browser
                </p>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="form-label" htmlFor="rel-platform">
                Target Platform *
              </label>
              <select
                id="rel-platform"
                value={relPlatform}
                onChange={(e) => setRelPlatform(e.target.value as ReleasePlatform)}
                className="form-select"
              >
                <option value="windows">Windows Desktop (.exe)</option>
                <option value="android">Android Mobile (.apk)</option>
                <option value="pwa">Web / PWA Bundle</option>
                <option value="all">All Platforms</option>
              </select>
            </div>

            <div>
              <label className="form-label" htmlFor="rel-channel">
                Release Channel *
              </label>
              <select
                id="rel-channel"
                value={relChannel}
                onChange={(e) => setRelChannel(e.target.value as UpdateChannel)}
                className="form-select"
              >
                <option value="stable">Stable (Production)</option>
                <option value="beta">Beta (Early Access)</option>
              </select>
            </div>

            <div>
              <label className="form-label" htmlFor="rel-version">
                Semantic Version *
              </label>
              <input
                id="rel-version"
                type="text"
                required
                value={relVersion}
                onChange={(e) => handleVersionChange(e.target.value)}
                placeholder="e.g. 2.1.1 or 2.2.0-beta.1"
                className="form-input font-mono"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="rel-build">
                Build Number *
              </label>
              <input
                id="rel-build"
                type="number"
                required
                min={1}
                value={relBuildNumber}
                onChange={(e) => {
                  setBuildEditedManually(true);
                  setRelBuildNumber(e.target.value);
                }}
                placeholder="20101"
                className="form-input font-mono"
              />
            </div>

            <div>
              <label className="form-label" htmlFor="rel-size">
                File Size (Bytes)
              </label>
              <input
                id="rel-size"
                type="number"
                min={0}
                value={relFileSizeBytes}
                onChange={(e) => setRelFileSizeBytes(Number(e.target.value) || 0)}
                className="form-input font-mono"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="form-label" htmlFor="rel-url">
                {relPlatform === 'pwa'
                  ? 'Download / Bundle URL (optional for Web/PWA, defaults to /)'
                  : 'Download URL (.exe / .apk / Storage URL) *'}
              </label>
              <input
                id="rel-url"
                type={relPlatform === 'pwa' ? 'text' : 'url'}
                required={relPlatform !== 'pwa'}
                value={relDownloadUrl}
                onChange={(e) => setRelDownloadUrl(e.target.value)}
                placeholder={
                  relPlatform === 'pwa'
                    ? '/ (or https://app.blsschool.edu.pk)'
                    : 'https://github.com/org/repo/releases/download/v2.1.1/BLS-School-Setup.exe'
                }
                className="form-input"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="form-label" htmlFor="rel-sha">
                {relPlatform === 'pwa'
                  ? 'SHA-256 Checksum (optional for Web/PWA)'
                  : 'SHA-256 Checksum (auto-computed or paste hex) *'}
              </label>
              <input
                id="rel-sha"
                type="text"
                required={relPlatform !== 'pwa'}
                value={relSha256}
                onChange={(e) => setRelSha256(e.target.value)}
                placeholder={
                  relPlatform === 'pwa'
                    ? 'Optional for PWA Service Worker releases'
                    : '64-character lowercase hex digest'
                }
                className="form-input font-mono text-xs"
              />
            </div>
          </div>

          {/* Collapsible Advanced / Tauri Signing Section */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowAdvancedSigning((prev) => !prev)}
              className="w-full flex items-center justify-between gap-2 px-3.5 py-3 min-h-[44px] text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 transition-colors"
            >
              <span>Advanced / Tauri Signing (Optional)</span>
              {showAdvancedSigning ? (
                <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
              ) : (
                <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
              )}
            </button>
            {showAdvancedSigning && (
              <div className="p-3.5 pt-1 border-t border-slate-200/70 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="form-label" htmlFor="rel-min-version">
                    Min Supported Version
                  </label>
                  <input
                    id="rel-min-version"
                    type="text"
                    value={relMinSupported}
                    onChange={(e) => setRelMinSupported(e.target.value)}
                    placeholder="1.0.0"
                    className="form-input font-mono"
                  />
                </div>

                <div>
                  <label className="form-label" htmlFor="rel-manifest">
                    Updater Manifest latest.json URL
                  </label>
                  <input
                    id="rel-manifest"
                    type="url"
                    value={relManifestUrl}
                    onChange={(e) => setRelManifestUrl(e.target.value)}
                    placeholder="https://.../latest.json"
                    className="form-input"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="form-label" htmlFor="rel-sig">
                    Ed25519 Signature .sig
                  </label>
                  <textarea
                    id="rel-sig"
                    rows={3}
                    value={relSignature}
                    onChange={(e) => setRelSignature(e.target.value)}
                    placeholder="Paste Tauri v2 updater .sig signature"
                    className="form-textarea h-24 font-mono text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex items-center justify-between gap-3 p-3.5 min-h-[52px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
              <div>
                <p className="text-xs font-bold text-slate-900 dark:text-white">Mandatory Update</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Force users to install before continuing
                </p>
              </div>
              <Switch checked={relMandatory} onCheckedChange={setRelMandatory} />
            </label>

            <label className="flex items-center justify-between gap-3 p-3.5 min-h-[52px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 cursor-pointer">
              <div>
                <p className="text-xs font-bold text-slate-900 dark:text-white">Publish as Active</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Immediately visible to client updaters
                </p>
              </div>
              <Switch checked={relActive} onCheckedChange={setRelActive} />
            </label>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="form-label mb-0" htmlFor="rel-notes">
                Release Notes (Markdown)
              </label>
              <button
                type="button"
                onClick={() => setShowNotesPreview((prev) => !prev)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline min-h-[32px] px-2"
              >
                {showNotesPreview ? (
                  <>
                    <Edit3 className="h-3.5 w-3.5" /> Edit Notes
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5" /> Preview
                  </>
                )}
              </button>
            </div>
            {showNotesPreview ? (
              <div className="min-h-[112px] max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3 text-xs text-slate-700 dark:text-slate-200 space-y-1">
                {relNotes.trim() ? (
                  relNotes.split('\n').map((line, idx) => {
                    const trimmed = line.trim();
                    if (trimmed.startsWith('### ')) {
                      return (
                        <h4 key={idx} className="font-extrabold text-slate-900 dark:text-white text-xs pt-1">
                          {trimmed.slice(4)}
                        </h4>
                      );
                    }
                    if (trimmed.startsWith('## ')) {
                      return (
                        <h3 key={idx} className="font-extrabold text-slate-900 dark:text-white text-sm pt-1">
                          {trimmed.slice(3)}
                        </h3>
                      );
                    }
                    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
                      return (
                        <p key={idx} className="pl-3 relative before:content-['•'] before:absolute before:left-0 before:text-indigo-500">
                          {trimmed.slice(2)}
                        </p>
                      );
                    }
                    return (
                      <p key={idx} className={!trimmed ? 'h-2' : undefined}>
                        {trimmed}
                      </p>
                    );
                  })
                ) : (
                  <p className="text-slate-400 italic">No release notes entered yet.</p>
                )}
              </div>
            ) : (
              <textarea
                id="rel-notes"
                value={relNotes}
                onChange={(e) => setRelNotes(e.target.value)}
                placeholder={'### Highlights\n- Faster offline P2P sync\n- Mobile challan layout improvements'}
                className="form-textarea h-28 font-mono text-xs"
              />
            )}
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsPublishOpen(false)}
              className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isPublishing || isHashingFile}
              className="min-h-[44px] h-auto py-2.5 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
            >
              {isPublishing ? 'Publishing Release...' : 'Publish Release'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Delete Confirmation Modal */}
      <AppModal
        isOpen={Boolean(deletingRelease)}
        onClose={() => setDeletingRelease(null)}
        title="Delete App Release"
        subtitle={
          deletingRelease
            ? `${deletingRelease.platform.toUpperCase()} v${deletingRelease.version} (Build #${deletingRelease.build_number})`
            : undefined
        }
        maxWidth="sm"
      >
        {deletingRelease && (
          <div className="space-y-4">
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              This will permanently remove release <strong className="text-slate-900 dark:text-white">v{deletingRelease.version}</strong> from the OTA catalog. Devices already running this version will not be affected.
            </p>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                onClick={() => setDeletingRelease(null)}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold"
              >
                {isDeleting ? 'Deleting...' : 'Confirm Delete'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Confirm Mandatory Update Toggle on Active Release */}
      <AppModal
        isOpen={Boolean(confirmMandatoryTarget)}
        onClose={() => setConfirmMandatoryTarget(null)}
        title={
          confirmMandatoryTarget?.is_mandatory
            ? 'Remove Mandatory Requirement?'
            : 'Mark Active Release as Mandatory?'
        }
        subtitle={
          confirmMandatoryTarget
            ? `${confirmMandatoryTarget.platform.toUpperCase()} v${confirmMandatoryTarget.version} (${confirmMandatoryTarget.channel})`
            : undefined
        }
        maxWidth="sm"
      >
        {confirmMandatoryTarget && (
          <div className="space-y-4">
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {confirmMandatoryTarget.is_mandatory
                ? 'Clients on older builds will no longer be blocked from continuing without installing this release.'
                : 'This release is currently active in production. Marking it Mandatory will require users on older versions to update before continuing.'}
            </p>
            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmMandatoryTarget(null)}
                className="min-h-[44px] h-auto py-2.5 px-4 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={busyReleaseId === confirmMandatoryTarget.id}
                onClick={async () => {
                  const target = confirmMandatoryTarget;
                  setConfirmMandatoryTarget(null);
                  await handleToggleReleaseField(target, 'is_mandatory');
                }}
                className={cn(
                  'min-h-[44px] h-auto py-2.5 px-5 rounded-xl text-white text-xs font-semibold',
                  confirmMandatoryTarget.is_mandatory
                    ? 'bg-slate-800 hover:bg-slate-700 dark:bg-slate-700'
                    : 'bg-rose-600 hover:bg-rose-500'
                )}
              >
                {confirmMandatoryTarget.is_mandatory ? 'Make Optional' : 'Confirm Mandatory'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
