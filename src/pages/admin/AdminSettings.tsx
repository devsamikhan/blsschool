import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import {
  Save, Globe, Download, Upload, Trash2, RefreshCw,
  CheckCircle2, AlertTriangle, Database, ShieldCheck, Layers, Clock,
  RotateCcw, Image as ImageIcon
} from 'lucide-react';
import { toast } from 'sonner';
import { ProfileSettings } from '../shared/ProfileSettings';
import { FinanceLaunchSettingsCard } from '../../components/admin/FinanceLaunchSettingsCard';
import { purgeAndBootstrapRootAdminOnly } from '../../lib/dummyDataSeeder';
import { resetTenantDataKeepUsers } from '../../lib/maintenance/resetDataKeepUsers';
import { ALL_SYNCED_RESOURCES, getSupabaseSyncStatus, pushMutationToSupabase } from '../../lib/supabase/supabaseSync';
import { isSupabaseConfigured } from '../../lib/supabase/client';
import { reactiveStore } from '../../lib/reactiveStore';
import {
  connectionMonitor,
  formatLastSyncedLabel,
  type RealtimeStatusSnapshot,
} from '../../lib/realtime';
import { cn } from '../../lib/utils';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import {
  getTenantUsageMetrics,
  hasModuleEnabled,
  normalizeTenantId,
  sanitizeTenantLogoUrl,
  saveTenantConfig,
  SUPERADMIN_TENANT_ID,
  updateActiveTenantIdentity,
} from '../../lib/saas/tenantManager';
import { formatPkPhone, formatPkPhoneInput } from '../../lib/phoneUtils';
import { CURRENT_APP_VERSION } from '../../lib/updater/updateService';
import type { SaaSModuleKey, User, UserRole } from '../../types';

const MODULE_LABELS: { key: SaaSModuleKey; label: string }[] = [
  { key: 'fees', label: 'Fees & Challans' },
  { key: 'diaries', label: 'Class Diaries' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'inventory', label: 'Inventory' },
  { key: 'p2p_mesh', label: 'LAN Sync' },
  { key: 'cloud_sync', label: 'Cloud Sync' },
  { key: 'ai_agents', label: 'AI Agents' },
  { key: 'pro_print', label: 'Pro Printing' },
];

interface PendingBackupSummary {
  fileName: string;
  institution: string;
  exportedAt: string;
  totalRecords: number;
  resourceCounts: { resource: string; count: number }[];
  rawBackup: Record<string, any>;
}

type SettingsTab = 'profile' | 'school' | 'backup';
const VALID_SETTINGS_TABS: SettingsTab[] = ['profile', 'school', 'backup'];
const LAST_CLOUD_SYNC_KEY = 'bls_last_cloud_sync_at';
const LAST_BACKUP_EXPORT_KEY = 'bls_last_backup_export_at';
const PRE_RESTORE_SNAPSHOT_PREFIX = 'bls_pre_restore_snapshot_';

const SENSITIVE_BACKUP_FIELDS = [
  'password',
  'passwordHash',
  'pin',
  'pinHash',
  'parentAccessPassword',
  'authToken',
  'refreshToken',
  'sessionToken',
  'apiKey',
  'secret',
] as const;

function stripSensitiveBackupFields<T extends Record<string, any>>(row: T): Partial<T> {
  const safe: Record<string, any> = { ...row };
  for (const field of SENSITIVE_BACKUP_FIELDS) {
    delete safe[field];
  }
  return safe as Partial<T>;
}

interface PreRestoreSnapshot {
  capturedAt: string;
  tenantId: string;
  collections: Record<string, any[]>;
  extraCaches: Record<string, string>;
}

function capturePreRestoreSnapshot(normalizedTargetTenantId: string): PreRestoreSnapshot {
  const collections: Record<string, any[]> = {};
  ALL_SYNCED_RESOURCES.forEach((res) => {
    collections[res] = reactiveStore.getCollection(res, normalizedTargetTenantId);
  });
  const extraCaches: Record<string, string> = {};
  if (typeof localStorage !== 'undefined') {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !isAllowlistedExtraCacheKey(key, normalizedTargetTenantId)) continue;
      const raw = localStorage.getItem(key);
      if (raw !== null) extraCaches[key] = raw;
    }
  }
  const snapshot: PreRestoreSnapshot = {
    capturedAt: new Date().toISOString(),
    tenantId: normalizedTargetTenantId,
    collections,
    extraCaches,
  };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(
        `${PRE_RESTORE_SNAPSHOT_PREFIX}${normalizedTargetTenantId}`,
        JSON.stringify(snapshot)
      );
    } catch {
      // Best-effort localStorage persistence; caller still keeps in-memory snapshot for rollback
    }
  }
  return snapshot;
}

function applyPreRestoreSnapshot(snapshot: PreRestoreSnapshot): void {
  const targetTenantId = normalizeTenantId(snapshot.tenantId);
  Object.entries(snapshot.collections || {}).forEach(([resource, rows]) => {
    if (Array.isArray(rows)) {
      reactiveStore.setCollection(resource, rows, targetTenantId);
    }
  });
  if (typeof localStorage !== 'undefined') {
    Object.entries(snapshot.extraCaches || {}).forEach(([key, serialized]) => {
      if (isAllowlistedExtraCacheKey(key, targetTenantId) && typeof serialized === 'string') {
        localStorage.setItem(key, serialized);
      }
    });
  }
}

const ALLOWED_RESTORE_METADATA_KEYS = new Set([
  'schoolName',
  'schoolCode',
  'address',
  'phone',
  'academicYear',
  'logoUrl',
]);

const VALID_USER_ROLES = new Set<UserRole>([
  'superadmin',
  'admin',
  'principal',
  'vice_principal',
  'accountant',
  'teacher',
  'parent',
  'student',
]);

const APPROVALS_CACHE_PREFIX = 'bls_user_approvals_v1_';
const ERP_CACHE_PREFIX = 'bls_erp_cache_';

function isAllowlistedExtraCacheKey(key: string, normalizedTenantId: string): boolean {
  if (key === `${APPROVALS_CACHE_PREFIX}${normalizedTenantId}`) return true;
  if (key === `${ERP_CACHE_PREFIX}${normalizedTenantId}`) return true;
  return key.startsWith(`${ERP_CACHE_PREFIX}${normalizedTenantId}_`);
}

function collectTenantExtraCaches(normalizedTenantId: string): Record<string, unknown> {
  const caches: Record<string, unknown> = {};
  if (typeof localStorage === 'undefined') return caches;

  const parseValue = (raw: string): unknown => {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };

  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key || !isAllowlistedExtraCacheKey(key, normalizedTenantId)) continue;
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      caches[key] = parseValue(raw);
    }
  }
  return caches;
}

function validateAndMergeRestoredUsers(
  rawRows: unknown[],
  normalizedTargetTenantId: string
): User[] {
  const existingUsers = reactiveStore.getCollection<User>('users', normalizedTargetTenantId);
  const existingById = new Map<string, User>(existingUsers.map((u) => [u.id, u]));
  const existingRootAdmin = existingUsers.find(
    (u) => u.id === 'user-root-admin' || String(u.schoolId || '').toUpperCase() === 'ADM001'
  );
  const existingRootHasCreds = Boolean(
    existingRootAdmin?.passwordHash ||
      existingRootAdmin?.password ||
      existingRootAdmin?.pinHash ||
      existingRootAdmin?.pin
  );

  if (rawRows.length === 0) {
    throw new Error(
      'Backup rejected: cannot overwrite active campus users with an empty users collection.'
    );
  }

  const validatedUsers: User[] = [];
  for (const item of rawRows) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Backup rejected: malformed user record in backup.');
    }
    const row = item as Partial<User> & Record<string, unknown>;
    if (typeof row.id !== 'string' || !row.id.trim()) {
      throw new Error('Backup rejected: user record is missing a valid id.');
    }
    if (typeof row.name !== 'string' || !row.name.trim()) {
      throw new Error(`Backup rejected: user "${row.id}" is missing a valid name.`);
    }
    if (typeof row.role !== 'string' || !VALID_USER_ROLES.has(row.role as UserRole)) {
      throw new Error(`Backup rejected: user "${row.id}" has an invalid role.`);
    }
    if (row.role === 'superadmin' && normalizedTargetTenantId !== SUPERADMIN_TENANT_ID) {
      throw new Error(
        'Backup rejected: superadmin role cannot be restored into a campus tenant.'
      );
    }
    if (
      typeof row.tenantId === 'string' &&
      row.tenantId.trim() !== '' &&
      normalizeTenantId(row.tenantId) !== normalizedTargetTenantId
    ) {
      throw new Error(
        `Backup rejected: cross-tenant user "${row.id}" does not belong to active campus.`
      );
    }

    const isRootAdminRow =
      row.id === 'user-root-admin' || String(row.schoolId || '').toUpperCase() === 'ADM001';
    if (
      isRootAdminRow &&
      Object.prototype.hasOwnProperty.call(row, 'password') &&
      row.password === '' &&
      Object.prototype.hasOwnProperty.call(row, 'passwordHash') &&
      row.passwordHash === ''
    ) {
      throw new Error(
        'Backup rejected: Root Admin account lacks password and credential hash.'
      );
    }

    const existing = existingById.get(row.id);
    const merged: User = {
      ...(row as User),
      tenantId: normalizedTargetTenantId,
    };

    if (existing) {
      const hasIncomingPassword = Boolean(merged.passwordHash || merged.password);
      if (!hasIncomingPassword) {
        if (existing.passwordHash) merged.passwordHash = existing.passwordHash;
        if (existing.password && !merged.passwordHash) merged.password = existing.password;
        if (!merged.passwordUpdatedAt && existing.passwordUpdatedAt) {
          merged.passwordUpdatedAt = existing.passwordUpdatedAt;
        }
      }
      const hasIncomingPin = Boolean(merged.pinHash || merged.pin);
      if (!hasIncomingPin) {
        if (existing.pinHash) merged.pinHash = existing.pinHash;
        if (existing.pin && !merged.pinHash) merged.pin = existing.pin;
      }
      if (!merged.parentAccessPassword && existing.parentAccessPassword) {
        merged.parentAccessPassword = existing.parentAccessPassword;
      }
    }

    validatedUsers.push(merged);
  }

  if (existingRootAdmin && existingRootHasCreds) {
    const incomingRootIdx = validatedUsers.findIndex(
      (u) => u.id === 'user-root-admin' || String(u.schoolId || '').toUpperCase() === 'ADM001'
    );

    if (incomingRootIdx === -1) {
      throw new Error(
        'Backup rejected: missing user-root-admin account would erase active Root Admin credentials.'
      );
    }
    const mergedRoot = validatedUsers[incomingRootIdx];
    const mergedHasRootCreds = Boolean(
      mergedRoot.passwordHash ||
        mergedRoot.password ||
        mergedRoot.pinHash ||
        mergedRoot.pin
    );
    if (!mergedHasRootCreds) {
      throw new Error(
        'Backup rejected: Root Admin account lacks password and credential hash after merge.'
      );
    }
  }

  return validatedUsers;
}

/**
 * Builds a complete tenant-scoped backup JSON object including synced collections,
 * campus identity metadata, approval queue records, and ERP cache snapshots.
 */
export function buildTenantBackupSnapshot(params: {
  tenantId: string;
  institution: string;
  metadata: {
    schoolName: string;
    schoolCode?: string;
    address: string;
    phone: string;
    academicYear: string;
    logoUrl: string;
  };
}): Record<string, any> {
  const targetTenantId = normalizeTenantId(params.tenantId);
  const namespacedKeys = [
    getTenantStorageKey('bls_school_name', targetTenantId),
    getTenantStorageKey('bls_school_address', targetTenantId),
    getTenantStorageKey('bls_academic_year', targetTenantId),
    getTenantStorageKey('bls_school_phone', targetTenantId),
    getTenantStorageKey('bls_school_logo', targetTenantId),
  ];

  const backupData: Record<string, any> = {
    exportedAt: new Date().toISOString(),
    tenantId: targetTenantId,
    institution: params.institution,
    system: 'BLS School Distributed Database',
    version: CURRENT_APP_VERSION,
    credentialsRedacted: true,
    metadata: {
      schoolName: params.metadata.schoolName.trim(),
      schoolCode: params.metadata.schoolCode || '',
      address: params.metadata.address.trim(),
      phone: formatPkPhone(params.metadata.phone),
      academicYear: params.metadata.academicYear,
      logoUrl: sanitizeTenantLogoUrl(params.metadata.logoUrl),
    },
    resources: {} as Record<string, any[]>,
    tables: {} as Record<string, any>,
    extraCaches: collectTenantExtraCaches(targetTenantId),
  };

  ALL_SYNCED_RESOURCES.forEach((res) => {
    const items = reactiveStore.getCollection(res, targetTenantId);
    const exportItems =
      res === 'users'
        ? items.map((row: Record<string, any>) =>
            row && typeof row === 'object' ? stripSensitiveBackupFields(row) : row
          )
        : items;
    backupData.resources[res] = exportItems;
    backupData.tables[`bls_device_${res}`] = exportItems;
  });

  if (typeof localStorage !== 'undefined') {
    namespacedKeys.forEach((k) => {
      const val = localStorage.getItem(k);
      if (val !== null) {
        backupData.tables[k] = val;
      }
    });
  }

  return backupData;
}

/**
 * Validates schema, tenant isolation, and Root Admin credential integrity before atomically
 * restoring collections, allowlisted approval/ERP caches, and campus metadata.
 */
export async function validateAndRestoreTenantBackup(
  backup: Record<string, any>,
  targetTenantId: string
): Promise<PreRestoreSnapshot> {
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) {
    throw new Error('Invalid backup schema: expected a JSON object.');
  }
  const hasResourcesObj =
    backup.resources && typeof backup.resources === 'object' && !Array.isArray(backup.resources);
  const hasTablesObj =
    backup.tables && typeof backup.tables === 'object' && !Array.isArray(backup.tables);
  if (!hasResourcesObj && !hasTablesObj) {
    throw new Error('Invalid backup schema: missing resources or tables object.');
  }

  const normalizedTargetTenantId = normalizeTenantId(targetTenantId);
  if (
    typeof backup.tenantId === 'string' &&
    backup.tenantId.trim() !== '' &&
    normalizeTenantId(backup.tenantId) !== normalizedTargetTenantId
  ) {
    throw new Error(
      'Backup rejected: backup tenantId does not match the active campus.'
    );
  }

  const allowedResourceSet = new Set<string>(ALL_SYNCED_RESOURCES);
  const stagedCollections: Array<{ resource: string; rows: Record<string, any>[] }> = [];
  let totalIncomingRecords = 0;

  ALL_SYNCED_RESOURCES.forEach((res) => {
    if (!allowedResourceSet.has(res)) return;
    const tableKey = `bls_device_${res}`;
    const candidate =
      backup.resources?.[res] ?? backup.tables?.[tableKey] ?? backup.tables?.[res];
    if (!Array.isArray(candidate)) return;

    if (res === 'users') {
      const validatedUsers = validateAndMergeRestoredUsers(
        candidate,
        normalizedTargetTenantId
      );
      stagedCollections.push({ resource: res, rows: validatedUsers });
      totalIncomingRecords += validatedUsers.length;
      return;
    }

    const stampedRows = candidate.map((item, idx) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`Backup rejected: malformed record at "${res}[${idx}]".`);
      }
      if (typeof (item as Record<string, unknown>).id !== 'string' || !(item as Record<string, string>).id.trim()) {
        throw new Error(`Backup rejected: record at "${res}[${idx}]" is missing a valid id.`);
      }
      return {
        ...item,
        tenantId: normalizedTargetTenantId,
      };
    });
    stagedCollections.push({ resource: res, rows: stampedRows });
    totalIncomingRecords += stampedRows.length;
  });

  if (stagedCollections.length === 0 || totalIncomingRecords === 0) {
    throw new Error(
      'Backup rejected: empty backup file contains zero records and cannot overwrite live campus data.'
    );
  }

  // Validate allowlisted extraCaches (approvals & ERP cache) before any mutation
  const stagedExtraCaches: Array<{ key: string; serialized: string }> = [];
  if (
    backup.extraCaches &&
    typeof backup.extraCaches === 'object' &&
    !Array.isArray(backup.extraCaches)
  ) {
    for (const [cacheKey, cacheVal] of Object.entries(
      backup.extraCaches as Record<string, unknown>
    )) {
      if (!isAllowlistedExtraCacheKey(cacheKey, normalizedTargetTenantId)) {
        continue;
      }
      let parsedCacheVal = cacheVal;
      if (typeof cacheVal === 'string') {
        try {
          parsedCacheVal = JSON.parse(cacheVal);
        } catch {
          throw new Error(`Backup rejected: invalid JSON in extraCaches["${cacheKey}"].`);
        }
      }
      if (cacheKey.startsWith(APPROVALS_CACHE_PREFIX)) {
        if (!Array.isArray(parsedCacheVal)) {
          throw new Error('Backup rejected: approval queue cache must be an array.');
        }
        const stampedApprovals = parsedCacheVal
          .filter(
            (entry): entry is Record<string, unknown> =>
              Boolean(entry && typeof entry === 'object' && !Array.isArray(entry))
          )
          .map((entry) => ({
            ...entry,
            tenantId: normalizedTargetTenantId,
          }));
        stagedExtraCaches.push({
          key: cacheKey,
          serialized: JSON.stringify(stampedApprovals),
        });
      } else if (cacheKey.startsWith(ERP_CACHE_PREFIX)) {
        if (!parsedCacheVal || typeof parsedCacheVal !== 'object' || Array.isArray(parsedCacheVal)) {
          throw new Error('Backup rejected: ERP cache payload must be an object.');
        }
        stagedExtraCaches.push({
          key: cacheKey,
          serialized: JSON.stringify(parsedCacheVal),
        });
      }
    }
  }

  // All validations passed — capture pre-restore snapshot before mutating anything
  const preRestoreSnapshot = capturePreRestoreSnapshot(normalizedTargetTenantId);
  const syncPromises: Promise<boolean>[] = [];
  try {
    for (const { resource, rows } of stagedCollections) {
      reactiveStore.setCollection(resource, rows, normalizedTargetTenantId);
      rows.forEach((item) => {
        if (item.id) {
          syncPromises.push(pushMutationToSupabase(resource, 'INSERT', item));
        }
      });
    }

    if (typeof localStorage !== 'undefined') {
      for (const { key, serialized } of stagedExtraCaches) {
        localStorage.setItem(key, serialized);
      }
    }
  } catch (err) {
    applyPreRestoreSnapshot(preRestoreSnapshot);
    throw new Error(
      `Restore failed and was automatically rolled back to pre-restore snapshot: ${err instanceof Error ? err.message : 'Unknown error'}`
    );
  }

  // Strictly allowlist safe campus identity metadata (NEVER write arbitrary keys like bls_user or bls_session*)
  const rawMeta =
    backup.metadata && typeof backup.metadata === 'object' && !Array.isArray(backup.metadata)
      ? (backup.metadata as Record<string, unknown>)
      : {};
  const tablesObj =
    backup.tables && typeof backup.tables === 'object' && !Array.isArray(backup.tables)
      ? (backup.tables as Record<string, unknown>)
      : {};

  const readAllowlistedString = (metaKey: string, tableKeys: string[]): string | undefined => {
    if (ALLOWED_RESTORE_METADATA_KEYS.has(metaKey) && typeof rawMeta[metaKey] === 'string') {
      return rawMeta[metaKey] as string;
    }
    for (const tk of tableKeys) {
      if (typeof tablesObj[tk] === 'string') {
        return tablesObj[tk] as string;
      }
    }
    return undefined;
  };

  const restoredName = readAllowlistedString('schoolName', [
    getTenantStorageKey('bls_school_name', normalizedTargetTenantId),
    'bls_school_name',
  ]);
  const restoredAddress = readAllowlistedString('address', [
    getTenantStorageKey('bls_school_address', normalizedTargetTenantId),
    'bls_school_address',
  ]);
  const restoredYear = readAllowlistedString('academicYear', [
    getTenantStorageKey('bls_academic_year', normalizedTargetTenantId),
    'bls_academic_year',
  ]);
  const restoredPhone = readAllowlistedString('phone', [
    getTenantStorageKey('bls_school_phone', normalizedTargetTenantId),
    'bls_school_phone',
  ]);
  const restoredCode = readAllowlistedString('schoolCode', []);
  const rawRestoredLogoUrl = readAllowlistedString('logoUrl', [
    getTenantStorageKey('bls_school_logo', normalizedTargetTenantId),
    'bls_school_logo',
  ]);
  const restoredLogoUrl =
    rawRestoredLogoUrl !== undefined
      ? sanitizeTenantLogoUrl(rawRestoredLogoUrl)
      : undefined;

  if (typeof localStorage !== 'undefined') {
    if (restoredName !== undefined) {
      localStorage.setItem(
        getTenantStorageKey('bls_school_name', normalizedTargetTenantId),
        restoredName.trim()
      );
    }
    if (restoredAddress !== undefined) {
      localStorage.setItem(
        getTenantStorageKey('bls_school_address', normalizedTargetTenantId),
        restoredAddress.trim()
      );
    }
    if (restoredYear !== undefined) {
      localStorage.setItem(
        getTenantStorageKey('bls_academic_year', normalizedTargetTenantId),
        restoredYear.trim()
      );
    }
    if (restoredPhone !== undefined) {
      localStorage.setItem(
        getTenantStorageKey('bls_school_phone', normalizedTargetTenantId),
        formatPkPhone(restoredPhone)
      );
    }
    if (restoredLogoUrl !== undefined) {
      localStorage.setItem(
        getTenantStorageKey('bls_school_logo', normalizedTargetTenantId),
        restoredLogoUrl
      );
    }
  }

  if (
    restoredName !== undefined ||
    restoredCode !== undefined ||
    restoredAddress !== undefined ||
    restoredPhone !== undefined ||
    restoredYear !== undefined ||
    restoredLogoUrl !== undefined
  ) {
    await updateActiveTenantIdentity({
      ...(restoredName !== undefined ? { schoolName: restoredName.trim() } : {}),
      ...(restoredCode !== undefined ? { schoolCode: restoredCode.trim() } : {}),
      ...(restoredAddress !== undefined ? { address: restoredAddress.trim() } : {}),
      ...(restoredPhone !== undefined ? { phone: formatPkPhone(restoredPhone) } : {}),
      ...(restoredYear !== undefined ? { academicYear: restoredYear.trim() } : {}),
      ...(restoredLogoUrl !== undefined ? { logoUrl: restoredLogoUrl } : {}),
    });
  }

  if (syncPromises.length > 0) {
    await Promise.allSettled(syncPromises);
  }
  return preRestoreSnapshot;
}

const MAX_LOGO_DATA_URL_BYTES = 40 * 1024;
const LOGO_CANVAS_SIZE = 128;
const ALLOWED_LOGO_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const DEFAULT_SCHOOL_LOGO_PATH = '/assets/logo.png';

async function compressSchoolLogoFile(file: File): Promise<string> {
  const mime = (file.type || '').toLowerCase();
  const lowerName = (file.name || '').toLowerCase();
  if (
    mime === 'image/svg+xml' ||
    lowerName.endsWith('.svg') ||
    (!ALLOWED_LOGO_MIME_TYPES.has(mime) && !/\.(png|jpe?g|webp)$/i.test(lowerName))
  ) {
    throw new Error('Please upload a PNG, JPEG, or WebP image (SVG is not supported).');
  }

  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Selected image is too large (max 10 MB source file).');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode selected image file.'));
      el.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      throw new Error('Selected image has invalid dimensions.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = LOGO_CANVAS_SIZE;
    canvas.height = LOGO_CANVAS_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context is unavailable in this browser.');
    }

    const scale = Math.min(LOGO_CANVAS_SIZE / width, LOGO_CANVAS_SIZE / height);
    const drawW = Math.max(1, Math.round(width * scale));
    const drawH = Math.max(1, Math.round(height * scale));
    const offsetX = Math.floor((LOGO_CANVAS_SIZE - drawW) / 2);
    const offsetY = Math.floor((LOGO_CANVAS_SIZE - drawH) / 2);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (
      mime === 'image/png' ||
      mime === 'image/webp' ||
      lowerName.endsWith('.png') ||
      lowerName.endsWith('.webp')
    ) {
      ctx.clearRect(0, 0, LOGO_CANVAS_SIZE, LOGO_CANVAS_SIZE);
      ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
      const pngUrl = canvas.toDataURL('image/png');
      if (pngUrl.length <= MAX_LOGO_DATA_URL_BYTES && sanitizeTenantLogoUrl(pngUrl)) {
        return pngUrl;
      }
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, LOGO_CANVAS_SIZE, LOGO_CANVAS_SIZE);
    ctx.drawImage(img, offsetX, offsetY, drawW, drawH);

    const qualities = [0.88, 0.78, 0.68, 0.56, 0.44, 0.32];
    for (const q of qualities) {
      const jpegUrl = canvas.toDataURL('image/jpeg', q);
      if (jpegUrl.length <= MAX_LOGO_DATA_URL_BYTES && sanitizeTenantLogoUrl(jpegUrl)) {
        return jpegUrl;
      }
    }

    throw new Error('Could not compress logo under 40 KB. Please try a simpler image.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function getTenantStorageKey(baseKey: string, tenantId?: string | null): string {
  const cleanId = (tenantId || '').trim() || 'bls-esakhel-main';
  return `${baseKey}_${cleanId}`;
}

function readTenantMetadataField(
  baseKey: string,
  tenantId?: string | null,
  tenantValue?: string | null,
  fallback = ''
): string {
  if (tenantValue !== undefined && tenantValue !== null && tenantValue !== '') {
    return tenantValue;
  }
  try {
    const namespaced = localStorage.getItem(getTenantStorageKey(baseKey, tenantId));
    if (namespaced !== null && namespaced !== '') return namespaced;
  } catch {
    /* ignore storage errors */
  }
  return fallback;
}

function formatTimestampLabel(iso?: string | null): string {
  if (!iso) return 'Never';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Never';
  return parsed.toLocaleString();
}

export function AdminSettings() {
  const { user, activeTenant, activeTenantId, refreshTenantConfig } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') as SettingsTab | null;
  const [activeTab, setActiveTab] = useState<SettingsTab>(() =>
    initialTab && VALID_SETTINGS_TABS.includes(initialTab) ? initialTab : 'profile'
  );

  useEffect(() => {
    const tabParam = searchParams.get('tab') as SettingsTab | null;
    if (tabParam && VALID_SETTINGS_TABS.includes(tabParam)) {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  const handleTabChange = (tab: SettingsTab) => {
    setActiveTab(tab);
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  // School Info State with Tenant & Namespaced LocalStorage Persistence
  const [schoolName, setSchoolName] = useState(() =>
    readTenantMetadataField(
      'bls_school_name',
      activeTenantId,
      activeTenant?.schoolName,
      'BLS Esakhel (Blended Learning School)'
    )
  );
  const [schoolAddress, setSchoolAddress] = useState(() =>
    readTenantMetadataField(
      'bls_school_address',
      activeTenantId,
      activeTenant?.address,
      'Main Campus, Isakhel, Mianwali, Punjab'
    )
  );
  const [academicYear, setAcademicYear] = useState(() =>
    readTenantMetadataField(
      'bls_academic_year',
      activeTenantId,
      activeTenant?.academicYear,
      '2026-2027'
    )
  );
  const [schoolPhone, setSchoolPhone] = useState(() =>
    formatPkPhone(
      readTenantMetadataField(
        'bls_school_phone',
        activeTenantId,
        activeTenant?.phone,
        '+923000000000'
      )
    )
  );
  const [logoUrl, setLogoUrl] = useState(() =>
    sanitizeTenantLogoUrl(
      readTenantMetadataField('bls_school_logo', activeTenantId, activeTenant?.logoUrl, '')
    )
  );
  const [isProcessingLogo, setIsProcessingLogo] = useState(false);
  const [logoPreviewError, setLogoPreviewError] = useState(false);
  const [isSavingSchool, setIsSavingSchool] = useState(false);

  const [isPurgeModalOpen, setIsPurgeModalOpen] = useState(false);
  const [isPurging, setIsPurging] = useState(false);
  const [purgeConfirm, setPurgeConfirm] = useState('');
  const [isKeepUsersResetOpen, setIsKeepUsersResetOpen] = useState(false);
  const [isResettingKeepUsers, setIsResettingKeepUsers] = useState(false);
  const [keepUsersResetConfirm, setKeepUsersResetConfirm] = useState('');
  const [resetIncludeAccounting, setResetIncludeAccounting] = useState(true);
  const [resetIncludeOperations, setResetIncludeOperations] = useState(true);
  const [resetIncludeFeeRecords, setResetIncludeFeeRecords] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [pendingBackup, setPendingBackup] = useState<PendingBackupSummary | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [lastPreRestoreSnapshotAt, setLastPreRestoreSnapshotAt] = useState<string | null>(() => {
    try {
      const raw = localStorage.getItem(
        `${PRE_RESTORE_SNAPSHOT_PREFIX}${normalizeTenantId(activeTenant?.id || activeTenantId)}`
      );
      if (!raw) return null;
      const parsed = JSON.parse(raw) as PreRestoreSnapshot;
      return parsed?.capturedAt || null;
    } catch {
      return null;
    }
  });
  const [lastCloudSyncAt, setLastCloudSyncAt] = useState<string | null>(() => {
    return (
      localStorage.getItem(getTenantStorageKey(LAST_CLOUD_SYNC_KEY, activeTenantId)) ||
      getSupabaseSyncStatus().lastSyncedAt ||
      null
    );
  });
  const [lastBackupExportAt, setLastBackupExportAt] = useState<string | null>(() => {
    return localStorage.getItem(getTenantStorageKey(LAST_BACKUP_EXPORT_KEY, activeTenantId)) || null;
  });
  const [rtStatus, setRtStatus] = useState<RealtimeStatusSnapshot>(() =>
    connectionMonitor.getSnapshot()
  );

  useEffect(() => {
    return connectionMonitor.subscribe(setRtStatus);
  }, []);

  useEffect(() => {
    setSchoolName(
      readTenantMetadataField(
        'bls_school_name',
        activeTenantId,
        activeTenant?.schoolName,
        'BLS Esakhel (Blended Learning School)'
      )
    );
    setSchoolAddress(
      readTenantMetadataField(
        'bls_school_address',
        activeTenantId,
        activeTenant?.address ?? undefined,
        activeTenant?.address !== undefined ? '' : 'Main Campus, Isakhel, Mianwali, Punjab'
      )
    );
    setAcademicYear(
      readTenantMetadataField(
        'bls_academic_year',
        activeTenantId,
        activeTenant?.academicYear,
        '2026-2027'
      )
    );
    setSchoolPhone(
      formatPkPhone(
        readTenantMetadataField(
          'bls_school_phone',
          activeTenantId,
          activeTenant?.phone ?? undefined,
          activeTenant?.phone !== undefined ? '' : '+923000000000'
        )
      )
    );
    setLogoUrl(
      sanitizeTenantLogoUrl(
        readTenantMetadataField('bls_school_logo', activeTenantId, activeTenant?.logoUrl, '')
      )
    );
    setLogoPreviewError(false);
    setLastCloudSyncAt(
      localStorage.getItem(getTenantStorageKey(LAST_CLOUD_SYNC_KEY, activeTenantId)) ||
        getSupabaseSyncStatus().lastSyncedAt ||
        null
    );
    setLastBackupExportAt(
      localStorage.getItem(getTenantStorageKey(LAST_BACKUP_EXPORT_KEY, activeTenantId)) || null
    );
  }, [activeTenant, activeTenantId]);

  const supabaseReady = isSupabaseConfigured();
  const usageMetrics = getTenantUsageMetrics();

  const handleSelectLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setIsProcessingLogo(true);
    try {
      const compressedDataUrl = await compressSchoolLogoFile(file);
      setLogoUrl(compressedDataUrl);
      setLogoPreviewError(false);
      toast.success('Logo ready. Click Save Changes to apply.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to process selected logo.');
    } finally {
      setIsProcessingLogo(false);
    }
  };

  const handleResetLogo = () => {
    setLogoUrl('');
    setLogoPreviewError(false);
    toast.info('Default logo selected. Click Save Changes to apply.');
  };

  const handleSchoolUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingSchool(true);
    try {
      const cleanName = schoolName.trim();
      const cleanAddress = schoolAddress.trim();
      const cleanPhone = formatPkPhone(schoolPhone);
      const cleanLogoUrl = sanitizeTenantLogoUrl(logoUrl);
      setSchoolPhone(cleanPhone);
      setLogoUrl(cleanLogoUrl);

      const updatedTenant = await updateActiveTenantIdentity({
        schoolName: cleanName,
        address: cleanAddress,
        phone: cleanPhone,
        academicYear,
        logoUrl: cleanLogoUrl,
      });

      const targetTenantId = updatedTenant?.id || activeTenant?.id || activeTenantId;
      const resolvedLogoUrl = sanitizeTenantLogoUrl(updatedTenant?.logoUrl ?? cleanLogoUrl);
      localStorage.setItem(getTenantStorageKey('bls_school_name', targetTenantId), cleanName);
      localStorage.setItem(getTenantStorageKey('bls_school_address', targetTenantId), cleanAddress);
      localStorage.setItem(getTenantStorageKey('bls_academic_year', targetTenantId), academicYear);
      localStorage.setItem(getTenantStorageKey('bls_school_phone', targetTenantId), cleanPhone);
      localStorage.setItem(getTenantStorageKey('bls_school_logo', targetTenantId), resolvedLogoUrl);

      saveTenantConfig({
        tenantId: targetTenantId,
        schoolName: updatedTenant?.schoolName || cleanName,
        logoUrl: resolvedLogoUrl,
      });
      await refreshTenantConfig().catch(() => null);

      const isOffline =
        !supabaseReady || (typeof navigator !== 'undefined' && navigator.onLine === false);
      if (isOffline) {
        toast.success('School identity saved locally (offline mode — will sync when online).');
      } else {
        toast.success('Official School Identity Updated & Synced!');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update campus identity.');
    } finally {
      setIsSavingSchool(false);
    }
  };

  // 1-Click Complete Database Backup Export
  const handleExportBackup = () => {
    try {
      const targetTenantId = activeTenant?.id || activeTenantId;
      const backupData = buildTenantBackupSnapshot({
        tenantId: targetTenantId,
        institution: schoolName,
        metadata: {
          schoolName,
          schoolCode: activeTenant?.schoolCode || '',
          address: schoolAddress,
          phone: schoolPhone,
          academicYear,
          logoUrl,
        },
      });

      const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = new Date().toISOString().split('T')[0];
      a.href = url;
      a.download = `BLS_Database_Backup_${dateStr}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      const exportTs = new Date().toISOString();
      localStorage.setItem(getTenantStorageKey(LAST_BACKUP_EXPORT_KEY, targetTenantId), exportTs);
      setLastBackupExportAt(exportTs);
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
        const hasResourcesObj =
          backup?.resources && typeof backup.resources === 'object' && !Array.isArray(backup.resources);
        const hasTablesObj =
          backup?.tables && typeof backup.tables === 'object' && !Array.isArray(backup.tables);
        if (!backup || typeof backup !== 'object' || Array.isArray(backup) || (!hasResourcesObj && !hasTablesObj)) {
          throw new Error('Invalid backup schema: expected a JSON object with resources or tables.');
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

        if (totalRecords === 0) {
          toast.error('Backup rejected: file contains zero database records and cannot wipe live data.');
          return;
        }

        if (
          backup.extraCaches &&
          typeof backup.extraCaches === 'object' &&
          !Array.isArray(backup.extraCaches)
        ) {
          const extraEntries = Object.entries(backup.extraCaches as Record<string, unknown>);
          if (extraEntries.length > 0) {
            resourceCounts.push({ resource: 'approvalsAndErpCaches', count: extraEntries.length });
            totalRecords += extraEntries.length;
          }
        }

        setPendingBackup({
          fileName: file.name,
          institution: backup.institution || 'Unknown Institution',
          exportedAt: backup.exportedAt || '',
          totalRecords,
          resourceCounts,
          rawBackup: backup,
        });
      } catch (err) {
        toast.error(
          err instanceof Error && err.message.startsWith('Invalid backup schema')
            ? err.message
            : 'Failed to read backup. Invalid JSON file format.'
        );
      }
    };
    reader.readAsText(file);
  };

  const handleConfirmRestoreBackup = async () => {
    if (!pendingBackup) return;
    setIsRestoring(true);
    try {
      const targetTenantId = activeTenant?.id || activeTenantId;
      const snapshot = await validateAndRestoreTenantBackup(pendingBackup.rawBackup, targetTenantId);
      setLastPreRestoreSnapshotAt(snapshot.capturedAt);

      setPendingBackup(null);
      toast.success('Database Restored Successfully! A pre-restore rollback snapshot was saved. Reloading in 1s...');
      setTimeout(() => window.location.reload(), 1200);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to restore backup.');
    } finally {
      setIsRestoring(false);
    }
  };

  const handleRollbackLastRestore = () => {
    try {
      const normalizedTarget = normalizeTenantId(activeTenant?.id || activeTenantId);
      const raw = localStorage.getItem(`${PRE_RESTORE_SNAPSHOT_PREFIX}${normalizedTarget}`);
      if (!raw) {
        toast.error('No pre-restore snapshot found for this campus.');
        return;
      }
      const snapshot = JSON.parse(raw) as PreRestoreSnapshot;
      applyPreRestoreSnapshot(snapshot);
      toast.success('Rolled back to pre-restore snapshot! Reloading...');
      setTimeout(() => window.location.reload(), 1000);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to roll back pre-restore snapshot.');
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
      await reactiveStore.initSupabaseCloudSync(true);
      const snap = connectionMonitor.getSnapshot();
      if (snap.lastError) {
        toast.error(`Cloud sync error: ${snap.lastError}`);
      } else if (snap.state === 'OFFLINE') {
        toast.warning('Offline — pending edits remain queued locally.');
      } else {
        const syncTs = snap.lastSyncedAt || new Date().toISOString();
        localStorage.setItem(getTenantStorageKey(LAST_CLOUD_SYNC_KEY, activeTenantId), syncTs);
        setLastCloudSyncAt(syncTs);
        toast.success('Cloud sync completed.');
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Supabase sync failed. Please check your connection.');
    } finally {
      setIsSyncing(false);
    }
  };

  // Safe Data Purge
  const expectedPurgeToken = (activeTenant?.schoolCode || activeTenant?.id || activeTenantId || 'PURGE').trim();
  const isPurgeConfirmed =
    purgeConfirm === 'PURGE' ||
    (expectedPurgeToken.length > 0 && purgeConfirm === expectedPurgeToken);

  const handlePurgeData = async () => {
    if (!isPurgeConfirmed) {
      toast.error(`Please type "${expectedPurgeToken}" or "PURGE" exactly to confirm.`);
      return;
    }

    setIsPurging(true);
    try {
      await purgeAndBootstrapRootAdminOnly({
        confirmTenantId: activeTenant?.id || activeTenantId,
        actorRole: user?.role,
      });
      toast.success('All Test Data Purged! Master Admin (ADM001) is ready.');
      setPurgeConfirm('');
      setIsPurgeModalOpen(false);
      setTimeout(() => window.location.reload(), 1500);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to purge data');
    } finally {
      setIsPurging(false);
    }
  };

  const isKeepUsersResetConfirmed =
    keepUsersResetConfirm.trim().toUpperCase() === 'RESET' &&
    (resetIncludeAccounting || resetIncludeOperations || resetIncludeFeeRecords);

  const handleResetKeepUsers = async () => {
    if (!isKeepUsersResetConfirmed) {
      toast.error('Select at least one data group and type "RESET" to confirm.');
      return;
    }

    setIsResettingKeepUsers(true);
    try {
      const targetTenantId = activeTenant?.id || activeTenantId;
      const result = await resetTenantDataKeepUsers({
        tenantId: targetTenantId,
        actorId: user?.schoolId || user?.id || 'ADM001',
        actorRole: user?.role,
        includeAccounting: resetIncludeAccounting,
        includeOperations: resetIncludeOperations,
        includeFeeRecords: resetIncludeFeeRecords,
      });
      toast.success(
        `Cleared ${result.totalDeleted.toLocaleString()} record(s). All Users, Logins, Classes & Settings were kept safe!`
      );
      setKeepUsersResetConfirm('');
      setIsKeepUsersResetOpen(false);
      setTimeout(() => window.location.reload(), 1200);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reset campus data.');
    } finally {
      setIsResettingKeepUsers(false);
    }
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-300 pb-12 max-w-5xl mx-auto min-w-0">
      {/* Compact Executive Header */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 px-4 py-3.5 sm:px-5 sm:py-4 shadow-sm min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight shrink-0">
            Settings
          </h1>

          <div className="relative min-w-0">
            <div
              role="tablist"
              aria-label="Settings sections"
              className="flex flex-nowrap overflow-x-auto overscroll-x-contain no-scrollbar gap-1.5 pr-6 lg:pr-0"
            >
              {(
                [
                  { id: 'profile', label: 'Profile' },
                  { id: 'school', label: 'School & Plan' },
                  { id: 'backup', label: 'Backups' },
                ] as { id: SettingsTab; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  className={cn(
                    'px-4 min-h-[44px] py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 touch-manipulation',
                    activeTab === tab.id
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  )}
                  onClick={() => handleTabChange(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-white dark:from-slate-900 to-transparent lg:hidden"
            />
          </div>
        </div>
      </div>

      <div className="min-w-0">
        {activeTab === 'profile' && <ProfileSettings embedded />}

        {activeTab === 'school' && (
          <div className="space-y-5 min-w-0">
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 shadow-sm space-y-5 min-w-0">
              <div className="flex items-center gap-3 pb-3.5 border-b border-slate-100 dark:border-slate-800">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                  <Globe className="h-4 w-4" />
                </div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
                  School Profile
                </h2>
              </div>

              <form onSubmit={handleSchoolUpdate} className="space-y-4">
                <div className="p-3.5 sm:p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 min-w-0">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-14 h-14 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-1 flex items-center justify-center shrink-0 overflow-hidden shadow-sm">
                      {!logoPreviewError ? (
                        <img
                          src={logoUrl || DEFAULT_SCHOOL_LOGO_PATH}
                          alt="School logo preview"
                          onError={() => setLogoPreviewError(true)}
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <ImageIcon className="h-5 w-5 text-slate-400" />
                      )}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          School Logo
                        </span>
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase',
                            logoUrl
                              ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300'
                              : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-300'
                          )}
                        >
                          {logoUrl ? 'Custom' : 'Default'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        PNG, JPEG, WebP · 128×128 (max 40 KB)
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                    <label
                      className={cn(
                        'min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap focus-within:ring-2 focus-within:ring-indigo-500 focus-within:ring-offset-2 dark:focus-within:ring-offset-slate-900',
                        (isProcessingLogo || isSavingSchool) && 'opacity-60 pointer-events-none'
                      )}
                    >
                      <Upload className="h-4 w-4 shrink-0" />
                      <span>{isProcessingLogo ? 'Processing...' : 'Upload Logo'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={isProcessingLogo || isSavingSchool}
                        onChange={handleSelectLogoFile}
                        className="sr-only"
                      />
                    </label>

                    <Button
                      type="button"
                      variant="outline"
                      disabled={!logoUrl || isProcessingLogo || isSavingSchool}
                      onClick={handleResetLogo}
                      className="min-h-[44px] px-4 rounded-xl border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 font-semibold text-xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                      <span>Reset</span>
                    </Button>
                  </div>
                </div>

                <div className="space-y-1.5 min-w-0">
                  <label htmlFor="school-name-input" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                    School Name
                  </label>
                  <input
                    id="school-name-input"
                    required
                    type="text"
                    value={schoolName}
                    onChange={e => setSchoolName(e.target.value)}
                    className="w-full min-h-[44px] bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 text-sm font-medium text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <label htmlFor="school-phone-input" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                      Phone / WhatsApp
                    </label>
                    <input
                      id="school-phone-input"
                      required
                      type="tel"
                      inputMode="tel"
                      placeholder="+923001234567"
                      value={schoolPhone}
                      onChange={e => setSchoolPhone(formatPkPhoneInput(e.target.value))}
                      onBlur={() => setSchoolPhone(prev => formatPkPhone(prev))}
                      className="w-full min-h-[44px] bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 text-sm font-mono font-medium text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
                    />
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <label htmlFor="school-year-select" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                      Academic Year
                    </label>
                    <select
                      id="school-year-select"
                      value={academicYear}
                      onChange={e => setAcademicYear(e.target.value)}
                      className="w-full min-h-[44px] bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl px-3.5 text-sm font-medium text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none"
                    >
                      <option value="2025-2026">2025-2026</option>
                      <option value="2026-2027">2026-2027</option>
                      <option value="2027-2028">2027-2028</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5 min-w-0">
                  <label htmlFor="school-address-input" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                    Address
                  </label>
                  <textarea
                    id="school-address-input"
                    required
                    rows={2}
                    value={schoolAddress}
                    onChange={e => setSchoolAddress(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl p-3 text-sm font-medium text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500 outline-none resize-none"
                  />
                </div>

                <div className="pt-2 flex justify-end">
                  <Button
                    type="submit"
                    disabled={isSavingSchool}
                    className="min-h-[44px] px-6 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center gap-1.5 w-full sm:w-auto justify-center"
                  >
                    <Save className="h-4 w-4 shrink-0" />
                    {isSavingSchool ? 'Saving...' : 'Save Changes'}
                  </Button>
                </div>
              </form>
            </div>

            {/* Subscription & Module Entitlements (Read-Only) */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 shadow-sm space-y-5 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2.5 pb-3.5 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-violet-50 dark:bg-violet-950/60 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
                    <Layers className="h-4 w-4" />
                  </div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
                    Subscription &amp; Modules
                  </h2>
                </div>
                <span
                  className={cn(
                    'px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase border shrink-0',
                    (activeTenant?.status || usageMetrics.status) === 'active'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                      : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                  )}
                >
                  {(activeTenant?.status || usageMetrics.status).replace('_', ' ')}
                </span>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
                <div className="col-span-2 lg:col-span-1 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 min-w-0">
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block">
                    Plan
                  </span>
                  <span className="text-sm font-bold text-slate-900 dark:text-white mt-0.5 block truncate">
                    {usageMetrics.tier.name}
                  </span>
                  <span className="text-[11px] font-mono text-indigo-600 dark:text-indigo-400 block truncate">
                    {activeTenant?.planId || usageMetrics.tier.id}
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                      Students
                    </span>
                    <span className="font-bold text-slate-900 dark:text-white tabular-nums shrink-0">
                      {usageMetrics.activeStudents}/{usageMetrics.tier.maxStudents}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all',
                        usageMetrics.studentUtilizationPct >= 90 ? 'bg-rose-500' : 'bg-emerald-500'
                      )}
                      style={{ width: `${usageMetrics.studentUtilizationPct}%` }}
                    />
                  </div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums block">
                    {usageMetrics.studentUtilizationPct}%
                  </span>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                      AI Quota
                    </span>
                    <span className="font-bold text-slate-900 dark:text-white tabular-nums shrink-0">
                      {usageMetrics.aiCallsUsed}/{usageMetrics.aiMonthlyQuota}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all',
                        usageMetrics.aiUtilizationPct >= 90 ? 'bg-amber-500' : 'bg-indigo-500'
                      )}
                      style={{ width: `${usageMetrics.aiUtilizationPct}%` }}
                    />
                  </div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums block">
                    {usageMetrics.aiUtilizationPct}%
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                  Modules
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {MODULE_LABELS.map((mod) => {
                    const enabled = hasModuleEnabled(mod.key, activeTenant);
                    return (
                      <div
                        key={mod.key}
                        className={cn(
                          'flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border text-xs min-w-0',
                          enabled
                            ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200/80 dark:border-emerald-800/60 text-slate-800 dark:text-slate-200'
                            : 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
                        )}
                      >
                        <span className="font-medium flex items-center gap-2 min-w-0">
                          <ShieldCheck
                            className={cn(
                              'h-3.5 w-3.5 shrink-0',
                              enabled
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-400 dark:text-slate-500'
                            )}
                          />
                          <span className="truncate">{mod.label}</span>
                        </span>
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded text-[10px] font-bold uppercase shrink-0',
                            enabled
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                              : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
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

            <FinanceLaunchSettingsCard />
          </div>
        )}

        {activeTab === 'backup' && (
          <div className="space-y-5 min-w-0">
            {/* Cloud Sync Card */}
            {(() => {
              const cloudState = isSyncing ? 'SYNCING' : rtStatus.state;
              const isLive = cloudState === 'LIVE';
              const isSyncingNow = cloudState === 'SYNCING';
              const isReconnecting = cloudState === 'RECONNECTING';
              const effectiveLastSync = rtStatus.lastSyncedAt || lastCloudSyncAt;
              return (
                <div
                  className={cn(
                    'bg-white dark:bg-slate-900 rounded-2xl border p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0',
                    isLive
                      ? 'border-emerald-200/80 dark:border-emerald-900/60'
                      : isSyncingNow
                        ? 'border-sky-200/80 dark:border-sky-900/60'
                        : isReconnecting
                          ? 'border-amber-200/80 dark:border-amber-900/60'
                          : 'border-rose-200/80 dark:border-rose-900/60'
                  )}
                >
                  <div className="flex items-start sm:items-center gap-3 min-w-0">
                    <div
                      className={cn(
                        'w-9 h-9 rounded-xl flex items-center justify-center shrink-0',
                        isLive
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400'
                          : isSyncingNow
                            ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400'
                            : isReconnecting
                              ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400'
                              : 'bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400'
                      )}
                    >
                      {isLive ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-bold text-slate-900 dark:text-white">
                          Cloud Sync
                        </h2>
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded-md text-[10px] font-bold uppercase',
                            isLive
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                              : isSyncingNow
                                ? 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300'
                                : isReconnecting
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                                  : 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                          )}
                        >
                          {isLive ? 'Live' : isSyncingNow ? 'Syncing' : isReconnecting ? 'Reconnecting' : 'Offline'}
                        </span>
                        {rtStatus.pendingOutboxCount > 0 && (
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 tabular-nums">
                            {rtStatus.pendingOutboxCount} queued
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 inline-flex flex-wrap items-center gap-1.5 tabular-nums">
                        <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                        {supabaseReady
                          ? `Last sync: ${effectiveLastSync ? formatLastSyncedLabel(effectiveLastSync) : formatTimestampLabel(lastCloudSyncAt)}`
                          : 'Supabase not configured · Local mode'}
                      </p>
                      {rtStatus.lastError && (
                        <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-0.5 truncate">
                          {rtStatus.lastError}
                        </p>
                      )}
                    </div>
                  </div>
                  <Button
                    type="button"
                    disabled={isSyncing || !supabaseReady}
                    onClick={handleSupabaseSync}
                    className="min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5 shrink-0 w-full sm:w-auto disabled:opacity-50"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5 shrink-0', isSyncing && 'animate-spin')} />
                    {isSyncing ? 'Syncing...' : 'Sync Now'}
                  </Button>
                </div>
              );
            })()}

            {/* Backup & Restore Card */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 sm:p-6 shadow-sm space-y-4 min-w-0">
              <div className="flex items-center gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <Database className="h-4 w-4" />
                </div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
                  Backup &amp; Restore
                </h2>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 flex flex-col justify-between gap-3 min-w-0">
                  <div className="space-y-1">
                    <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                      Export Backup
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      JSON · v{CURRENT_APP_VERSION} · Credentials redacted
                    </p>
                    <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1 tabular-nums">
                      <Clock className="h-3 w-3 shrink-0" />
                      <span className="truncate">Last: {formatTimestampLabel(lastBackupExportAt)}</span>
                    </p>
                  </div>
                  <Button
                    type="button"
                    onClick={handleExportBackup}
                    className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-2"
                  >
                    <Download className="h-4 w-4 shrink-0" />
                    Export JSON
                  </Button>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 flex flex-col justify-between gap-3 min-w-0">
                  <div className="space-y-1">
                    <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                      Restore Backup
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Preview records before overwriting.
                    </p>
                  </div>
                  <div className="space-y-2 min-w-0">
                    <label className="w-full min-h-[44px] rounded-xl bg-slate-800 hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-2 cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-indigo-500">
                      <Upload className="h-4 w-4 shrink-0" />
                      <span>Select Backup</span>
                      <input type="file" accept=".json" onChange={handleSelectBackupFile} className="sr-only" />
                    </label>
                    {lastPreRestoreSnapshotAt && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleRollbackLastRestore}
                        className="w-full min-h-[44px] rounded-xl border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 font-semibold text-xs flex items-center justify-center gap-2 min-w-0"
                      >
                        <RotateCcw className="h-4 w-4 shrink-0" />
                        <span className="truncate">Rollback ({formatTimestampLabel(lastPreRestoreSnapshotAt)})</span>
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Clean Launch Data Reset (Keep All Users Safe) */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-900/60 p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0">
              <div className="flex items-start sm:items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <RotateCcw className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-amber-800 dark:text-amber-300">
                    Clear Data (Keep Users)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Removes Accounting/ERP &amp; dummy records. Keeps <span className="font-semibold text-emerald-700 dark:text-emerald-400">all Users, Logins, Classes &amp; Settings</span> safe.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setResetIncludeAccounting(true);
                  setResetIncludeOperations(true);
                  setResetIncludeFeeRecords(false);
                  setKeepUsersResetConfirm('');
                  setIsKeepUsersResetOpen(true);
                }}
                className="min-h-[44px] px-5 rounded-xl border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200 hover:bg-amber-50 dark:hover:bg-amber-950/40 font-semibold text-xs flex items-center justify-center gap-1.5 shrink-0 w-full sm:w-auto"
              >
                <RotateCcw className="h-4 w-4 shrink-0" />
                <span>Clear Data (Keep Users)</span>
              </Button>
            </div>

            {/* Danger Zone: Factory Reset */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 dark:border-rose-900/60 p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0">
              <div className="flex items-start sm:items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <AlertTriangle className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-rose-700 dark:text-rose-400">
                    Factory Reset
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Wipes campus data. Keeps <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">ADM001</span>.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setPurgeConfirm('');
                  setIsPurgeModalOpen(true);
                }}
                className="min-h-[44px] px-5 rounded-xl border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-semibold text-xs flex items-center justify-center gap-1.5 shrink-0 w-full sm:w-auto"
              >
                <Trash2 className="h-4 w-4 shrink-0" />
                <span>Reset Data</span>
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Restore Backup Confirmation Modal */}
      <AppModal
        isOpen={!!pendingBackup}
        onClose={() => !isRestoring && setPendingBackup(null)}
        title="Restore Backup"
        maxWidth="md"
      >
        {pendingBackup && (
          <div className="space-y-4">
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <p className="min-w-0">
                Overwrites matching collections from <span className="font-mono font-semibold break-all">{pendingBackup.fileName}</span>.
              </p>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 p-3.5 space-y-2 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400 shrink-0">Institution</span>
                <span className="font-semibold text-slate-900 dark:text-white text-right break-words min-w-0">{pendingBackup.institution}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 dark:text-slate-400 shrink-0">Exported</span>
                <span className="font-mono font-medium text-slate-800 dark:text-slate-200 text-right break-words min-w-0">
                  {pendingBackup.exportedAt && !Number.isNaN(new Date(pendingBackup.exportedAt).getTime())
                    ? new Date(pendingBackup.exportedAt).toLocaleString()
                    : 'N/A'}
                </span>
              </div>
              <div className="flex justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                <span className="text-slate-500 dark:text-slate-400 font-semibold">Records</span>
                <span className="font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">
                  {pendingBackup.totalRecords.toLocaleString()}
                </span>
              </div>
            </div>

            {pendingBackup.resourceCounts.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Collections
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto overscroll-contain pr-1">
                  {pendingBackup.resourceCounts.map((item) => (
                    <div
                      key={item.resource}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-xs min-w-0"
                    >
                      <span className="text-slate-600 dark:text-slate-300 capitalize truncate">{item.resource}</span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white shrink-0 tabular-nums">{item.count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                disabled={isRestoring}
                onClick={() => setPendingBackup(null)}
                className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={isRestoring}
                onClick={handleConfirmRestoreBackup}
                className="min-h-[44px] px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                {isRestoring ? 'Restoring...' : 'Restore'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>

      {/* Clear Data (Keep Users) Confirmation Modal */}
      <AppModal
        isOpen={isKeepUsersResetOpen}
        onClose={() => !isResettingKeepUsers && setIsKeepUsersResetOpen(false)}
        title="Clear Data (Keep All Users)"
        maxWidth="md"
      >
        <div className="space-y-4">
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-1.5 text-xs text-emerald-900 dark:text-emerald-200">
            <p className="font-bold flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              Always Kept Safe (Never Deleted)
            </p>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {['All Users & Logins', 'Students & Staff', 'Classes', 'School Settings', 'Chart of Accounts', 'Audit Logs'].map((item) => (
                <span
                  key={item}
                  className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-emerald-900/50 border border-emerald-200/80 dark:border-emerald-700 text-[11px] font-medium"
                >
                  {item}
                </span>
              ))}
            </div>
          </div>

          <div className="space-y-2.5 text-xs">
            <p className="font-semibold text-slate-700 dark:text-slate-300">
              Select data to remove:
            </p>
            <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50">
              <input
                type="checkbox"
                checked={resetIncludeAccounting}
                onChange={(e) => setResetIncludeAccounting(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              <span className="min-w-0">
                <span className="font-semibold text-slate-900 dark:text-white block">
                  Accounting &amp; ERP Data
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Journal entries, expenses, income, payments, vendors, bills, bank transactions, payroll, assets, budgets &amp; daily closings. Resets bank opening balances to Rs 0.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50">
              <input
                type="checkbox"
                checked={resetIncludeOperations}
                onChange={(e) => setResetIncludeOperations(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
              />
              <span className="min-w-0">
                <span className="font-semibold text-slate-900 dark:text-white block">
                  School Activity &amp; Operations
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Attendance, homework, submissions, exam results, announcements, news, notifications, admissions &amp; inventory.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 p-2.5 rounded-xl border border-rose-200 dark:border-rose-900/70 bg-rose-50/40 dark:bg-rose-950/20 cursor-pointer hover:bg-rose-50 dark:hover:bg-rose-950/35">
              <input
                type="checkbox"
                checked={resetIncludeFeeRecords}
                onChange={(e) => setResetIncludeFeeRecords(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-rose-300 text-rose-600 focus:ring-rose-500"
              />
              <span className="min-w-0">
                <span className="font-semibold text-rose-800 dark:text-rose-300 block">
                  Student Fee Challans (fee_records) — Optional
                </span>
                <span className="text-[11px] text-rose-700/80 dark:text-rose-400/90">
                  Leave unchecked to keep January 2027 student fee challans safe. Check only if you want to erase all fee records too.
                </span>
              </span>
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
            <span className="text-[11px] text-slate-600 dark:text-slate-300">
              Recommended: save a JSON backup first.
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleExportBackup}
              className="min-h-[34px] text-xs font-semibold shrink-0"
            >
              <Download className="h-3.5 w-3.5 mr-1" />
              Backup
            </Button>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="keep-users-reset-confirm" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Type <span className="font-mono font-bold text-amber-700 dark:text-amber-400">RESET</span> to confirm
            </label>
            <input
              id="keep-users-reset-confirm"
              type="text"
              value={keepUsersResetConfirm}
              onChange={(e) => setKeepUsersResetConfirm(e.target.value)}
              placeholder="RESET"
              autoComplete="off"
              className="w-full min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={isResettingKeepUsers}
              onClick={() => setIsKeepUsersResetOpen(false)}
              className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => void handleResetKeepUsers()}
              disabled={isResettingKeepUsers || !isKeepUsersResetConfirmed}
              className="min-h-[44px] px-5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4 shrink-0" />
              {isResettingKeepUsers ? 'Clearing...' : 'Clear Selected Data'}
            </Button>
          </div>
        </div>
      </AppModal>

      {/* Factory Reset Confirmation Modal */}
      <AppModal
        isOpen={isPurgeModalOpen}
        onClose={() => !isPurging && setIsPurgeModalOpen(false)}
        title="Factory Reset"
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-start gap-2.5 text-xs text-rose-900 dark:text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
            <p className="min-w-0">
              Permanently deletes all campus records except <span className="font-mono font-semibold">ADM001</span> across local and cloud storage.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="purge-confirm-input" className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Type <span className="font-mono font-bold text-rose-600 dark:text-rose-400">{expectedPurgeToken}</span> or <span className="font-mono font-bold text-rose-600 dark:text-rose-400">PURGE</span>
            </label>
            <input
              id="purge-confirm-input"
              type="text"
              value={purgeConfirm}
              onChange={(e) => setPurgeConfirm(e.target.value)}
              placeholder={`${expectedPurgeToken} or PURGE`}
              className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-800 px-3 text-sm font-mono font-semibold text-rose-900 dark:text-white outline-none focus:ring-2 focus:ring-rose-500"
            />
          </div>

          <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isPurging}
              onClick={() => setIsPurgeModalOpen(false)}
              className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={handlePurgeData}
              disabled={isPurging || !isPurgeConfirmed}
              className="min-h-[44px] px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4 shrink-0" />
              {isPurging ? 'Purging...' : 'Wipe & Reset'}
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
