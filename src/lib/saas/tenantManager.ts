/**
 * tenantManager.ts
 * ============================================================
 * MULTI-TENANT SAAS CONTROL PLANE & HYBRID SYNC BRIDGE
 * Manages tenant isolation, subscription plans, feature flags,
 * quota enforcement (graceful offline degradation), impersonation,
 * and SuperAdmin Supabase SaaS control-plane orchestration.
 * ============================================================
 */

import { reactiveStore } from '@/lib/reactiveStore';
import { getSupabaseClient } from '@/lib/supabase/client';
import { formatPkPhone } from '@/lib/phoneUtils';
import { hashCredentialSecret, validatePasswordStrength } from '@/lib/security/credentialCrypto';
import {
  DEFAULT_SCHOOL_CODE,
  DEFAULT_TENANT_ID,
  SUPERADMIN_TENANT_ID,
  TENANT_ACTIVE_STORAGE_KEY,
  TENANT_CONFIG_STORAGE_KEY,
  TENANT_IMPERSONATION_STORAGE_KEY,
  normalizeTenantId,
  resolveActiveTenantIdFromStorage,
} from '@/lib/supabase/supabaseSync';
import type {
  SaaSInvoice,
  SaaSModuleKey,
  SaaSPlan,
  SaaSTenant,
  TenantStatus,
  User,
} from '@/types';

export {
  DEFAULT_TENANT_ID,
  DEFAULT_SCHOOL_CODE,
  SUPERADMIN_TENANT_ID,
  normalizeTenantId,
};

export type SaaSTierId = 'campus_offline' | 'finance_pro' | 'ai_enterprise';

export interface SaaSTierSpec {
  id: SaaSTierId;
  name: string;
  monthlyPricePkr: number;
  maxStudents: number;
  maxTeachers: number;
  maxLanPeers: number;
  aiMonthlyCallQuota: number;
  cloudSyncEnabled: boolean;
  agentsEnabled: boolean;
  proPrintEnabled: boolean;
}

export const SAAS_TIERS: Record<SaaSTierId, SaaSTierSpec> = {
  campus_offline: {
    id: 'campus_offline',
    name: 'Campus Offline Core',
    monthlyPricePkr: 0,
    maxStudents: 500,
    maxTeachers: 40,
    maxLanPeers: 25,
    aiMonthlyCallQuota: 200,
    cloudSyncEnabled: false,
    agentsEnabled: true,
    proPrintEnabled: true,
  },
  finance_pro: {
    id: 'finance_pro',
    name: 'Finance & Print Pro',
    monthlyPricePkr: 4500,
    maxStudents: 2500,
    maxTeachers: 180,
    maxLanPeers: 100,
    aiMonthlyCallQuota: 5000,
    cloudSyncEnabled: true,
    agentsEnabled: true,
    proPrintEnabled: true,
  },
  ai_enterprise: {
    id: 'ai_enterprise',
    name: 'AI-Governed Enterprise SaaS',
    monthlyPricePkr: 9500,
    maxStudents: 15000,
    maxTeachers: 1000,
    maxLanPeers: 500,
    aiMonthlyCallQuota: 50000,
    cloudSyncEnabled: true,
    agentsEnabled: true,
    proPrintEnabled: true,
  },
};

export interface TenantConfig {
  tenantId: string;
  schoolCode?: string;
  schoolName: string;
  logoUrl?: string;
  tier: SaaSTierId;
  cloudEndpointUrl: string;
  cloudSyncMode: 'lan_only' | 'firebase_rtdb' | 'saas_postgres_gateway';
  aiCallsThisMonth: number;
  status: TenantStatus;
  updatedAt: string;
}

const MAX_LOGO_DATA_URL_LENGTH = 120_000;

/**
 * Sanitizes a campus logo URL using a strict allowlist:
 * - '' (empty string) to clear back to the default BLS crest
 * - Compressed raster base64 data URLs (png, jpeg, webp)
 * - Valid https:// URLs (e.g., https://*.supabase.co)
 * Rejects javascript:, file:, http:, vbscript:, SVG, and malformed URLs.
 */
export function sanitizeTenantLogoUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!cleaned) return '';

  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(cleaned)) {
    return cleaned.length <= MAX_LOGO_DATA_URL_LENGTH ? cleaned : '';
  }

  if (/^https:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'https:') {
        return cleaned;
      }
    } catch {
      return '';
    }
  }

  return '';
}

const TENANTS_CACHE_KEY = 'bls_saas_tenants_cache';
const PLANS_CACHE_KEY = 'bls_saas_plans_cache';
const INVOICES_CACHE_KEY = 'bls_saas_invoices_cache';

const ALL_MODULES_ENABLED: Record<SaaSModuleKey, boolean> = {
  fees: true,
  diaries: true,
  attendance: true,
  inventory: true,
  p2p_mesh: true,
  cloud_sync: true,
  ai_agents: true,
  pro_print: true,
};

export function getDefaultSaasPlans(): SaaSPlan[] {
  const nowIso = '2026-01-01T00:00:00.000Z';
  return [
    {
      id: 'campus_offline',
      name: 'Campus Offline Core',
      description: 'Local-first offline & LAN mesh plan for single-campus schools (up to 500 students).',
      monthlyPricePkr: 0,
      annualPricePkr: 0,
      maxStudents: 500,
      maxTeachers: 40,
      maxLanPeers: 25,
      aiMonthlyCallQuota: 200,
      defaultModules: { ...ALL_MODULES_ENABLED, cloud_sync: false },
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'finance_pro',
      name: 'Finance & Print Pro',
      description: 'Cloud-synced campus plan with bulk 3-part challan printing, accounting & multi-device sync.',
      monthlyPricePkr: 4500,
      annualPricePkr: 45000,
      maxStudents: 2500,
      maxTeachers: 180,
      maxLanPeers: 100,
      aiMonthlyCallQuota: 5000,
      defaultModules: { ...ALL_MODULES_ENABLED },
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: 'ai_enterprise',
      name: 'AI-Governed Enterprise SaaS',
      description: 'Full multi-campus cloud orchestration, 32 AI governance agents, OTA releases & priority support.',
      monthlyPricePkr: 9500,
      annualPricePkr: 95000,
      maxStudents: 15000,
      maxTeachers: 1000,
      maxLanPeers: 500,
      aiMonthlyCallQuota: 50000,
      defaultModules: { ...ALL_MODULES_ENABLED },
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
}

export function getPlatformSuperAdminTenant(): SaaSTenant {
  const nowIso = new Date().toISOString();
  return {
    id: SUPERADMIN_TENANT_ID,
    schoolCode: 'PLATFORM-SAAS',
    schoolName: 'BLS Platform Control Plane',
    address: 'Global Multi-Tenant Control Plane',
    phone: '',
    email: 'superadmin@blsschool.edu.pk',
    academicYear: '2026-2027',
    planId: 'ai_enterprise',
    status: 'active',
    quotaOverrides: {},
    enabledModules: { ...ALL_MODULES_ENABLED },
    aiCallsThisMonth: 0,
    aiQuotaResetMonth: nowIso.slice(0, 7),
    cloudSyncMode: 'saas_postgres_gateway',
    metadata: { syntheticPlatformAdmin: true },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: nowIso,
  };
}

export function getDefaultTenantRecord(tenantId: string = DEFAULT_TENANT_ID): SaaSTenant {
  const normalized = normalizeTenantId(tenantId);
  if (normalized === SUPERADMIN_TENANT_ID) {
    return getPlatformSuperAdminTenant();
  }
  const nowIso = new Date().toISOString();
  return {
    id: normalized,
    schoolCode: normalized === DEFAULT_TENANT_ID ? DEFAULT_SCHOOL_CODE : normalized.toUpperCase(),
    schoolName:
      normalized === DEFAULT_TENANT_ID
        ? 'BLS School System (Esakhel Campus)'
        : `Campus (${normalized})`,
    address: normalized === DEFAULT_TENANT_ID ? 'Esakhel, District Mianwali' : '',
    phone: normalized === DEFAULT_TENANT_ID ? formatPkPhone('03000136840') : '',
    email: normalized === DEFAULT_TENANT_ID ? 'admin@blsschool.edu.pk' : '',
    academicYear: '2026-2027',
    planId: 'ai_enterprise',
    status: 'active',
    quotaOverrides: {},
    enabledModules: { ...ALL_MODULES_ENABLED },
    aiCallsThisMonth: 0,
    aiQuotaResetMonth: nowIso.slice(0, 7),
    cloudSyncMode: 'saas_postgres_gateway',
    metadata: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: nowIso,
  };
}

interface JsonCacheEntry<T> {
  raw: string;
  storageLength: number;
  value: T;
}

const jsonMemoryCache = new Map<string, JsonCacheEntry<unknown>>();

export function clearSaasMetadataCache(): void {
  jsonMemoryCache.clear();
}

export function assertSuperAdminSessionOrHeadless(action: string): void {
  if (typeof localStorage === 'undefined') return;
  let rawUser: string | null = null;
  try {
    rawUser = localStorage.getItem('bls_user');
  } catch {
    return;
  }
  if (!rawUser) return;

  let parsed: Partial<User> | null = null;
  try {
    parsed = JSON.parse(rawUser) as Partial<User>;
  } catch {
    throw new Error(`Permission denied (${action}): invalid active user session.`);
  }
  if (!parsed || !parsed.role) return;
  if (parsed.role !== 'superadmin' || parsed.isArchived || parsed.status === 'inactive') {
    throw new Error(
      `Permission denied (${action}): Platform SuperAdmin session is required (active role: "${parsed.role}").`
    );
  }
}

function getActiveStoredUserForTenant(): Partial<User> | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const rawUser = localStorage.getItem('bls_user');
    if (!rawUser) return null;
    const parsed = JSON.parse(rawUser) as Partial<User>;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function assertTenantSelfWriteRoleOrHeadless(
  allowedRoles: readonly User['role'][],
  action: string
): Partial<User> | null {
  if (typeof localStorage === 'undefined') return null;
  let rawUser: string | null = null;
  try {
    rawUser = localStorage.getItem('bls_user');
  } catch {
    return null;
  }
  if (!rawUser) return null;

  let parsed: Partial<User> | null = null;
  try {
    parsed = JSON.parse(rawUser) as Partial<User>;
  } catch {
    throw new Error(`Permission denied (${action}): invalid active user session.`);
  }
  if (!parsed || !parsed.role) return null;
  if (parsed.isArchived || parsed.status === 'inactive') {
    throw new Error(`Permission denied (${action}): active user account is inactive or archived.`);
  }
  if (!allowedRoles.includes(parsed.role)) {
    throw new Error(
      `Permission denied (${action}): role "${parsed.role}" is not authorized.`
    );
  }
  return parsed;
}

function readJsonCache<T>(key: string, fallback: T): T {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      jsonMemoryCache.delete(key);
      return fallback;
    }
    const storageLength = localStorage.length;
    const cached = jsonMemoryCache.get(key);
    if (cached && cached.raw === raw && cached.storageLength === storageLength) {
      return cached.value as T;
    }
    const parsed = JSON.parse(raw) as T;
    jsonMemoryCache.set(key, { raw, storageLength, value: parsed });
    return parsed;
  } catch {
    jsonMemoryCache.delete(key);
    return fallback;
  }
}

function writeJsonCache<T>(key: string, value: T): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const serialized = JSON.stringify(value);
    localStorage.setItem(key, serialized);
    jsonMemoryCache.set(key, {
      raw: serialized,
      storageLength: localStorage.length,
      value,
    });
  } catch {
    jsonMemoryCache.delete(key);
    /* ignore storage quota errors */
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// ACTIVE TENANT & IMPERSONATION CONTEXT
// ─────────────────────────────────────────────────────────────────────────────

export function getActiveTenantId(): string {
  return resolveActiveTenantIdFromStorage();
}

export function setActiveTenantId(tenantId: string | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!tenantId) {
      localStorage.removeItem(TENANT_ACTIVE_STORAGE_KEY);
    } else {
      const normalized = normalizeTenantId(tenantId);
      if (normalized !== SUPERADMIN_TENANT_ID) {
        localStorage.setItem(TENANT_ACTIVE_STORAGE_KEY, normalized);
      }
    }
  } catch {
    /* ignore */
  }
}

export function getImpersonatedTenantId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const activeUser = getActiveStoredUserForTenant();
    if (!activeUser || activeUser.role !== 'superadmin' || activeUser.isArchived || activeUser.status === 'inactive') {
      return null;
    }
    const raw = localStorage.getItem(TENANT_IMPERSONATION_STORAGE_KEY);
    if (!raw || !raw.trim()) return null;
    const normalized = normalizeTenantId(raw);
    return normalized === SUPERADMIN_TENANT_ID ? null : normalized;
  } catch {
    return null;
  }
}

export function setImpersonatedTenantId(tenantId: string | null): void {
  if (tenantId && tenantId.trim()) {
    assertSuperAdminSessionOrHeadless('set impersonated tenant');
  }
  if (typeof localStorage === 'undefined') return;
  try {
    if (!tenantId) {
      localStorage.removeItem(TENANT_IMPERSONATION_STORAGE_KEY);
    } else {
      const normalized = normalizeTenantId(tenantId);
      if (normalized !== SUPERADMIN_TENANT_ID) {
        localStorage.setItem(TENANT_IMPERSONATION_STORAGE_KEY, normalized);
      }
    }
  } catch {
    /* ignore */
  }
}

export function getEffectiveTenantStatus(tenant: SaaSTenant): TenantStatus {
  if (tenant.status === 'suspended' || tenant.status === 'archived') {
    return tenant.status;
  }
  const nowMs = Date.now();
  if (tenant.status === 'trial' && tenant.trialEndsAt) {
    const trialEndMs = Date.parse(tenant.trialEndsAt);
    if (!Number.isNaN(trialEndMs) && trialEndMs <= nowMs) {
      return 'suspended';
    }
  }
  if (tenant.status === 'grace_period' && tenant.graceEndsAt) {
    const graceEndMs = Date.parse(tenant.graceEndsAt);
    if (!Number.isNaN(graceEndMs) && graceEndMs <= nowMs) {
      return 'suspended';
    }
  }
  if (tenant.status === 'active' && tenant.subscriptionExpiresAt) {
    const subEndMs = Date.parse(tenant.subscriptionExpiresAt);
    if (!Number.isNaN(subEndMs) && subEndMs <= nowMs) {
      return 'suspended';
    }
  }
  return tenant.status;
}

export function getTenantRecordById(tenantId: string): SaaSTenant {
  const normalized = normalizeTenantId(tenantId);
  if (normalized === SUPERADMIN_TENANT_ID) {
    return getPlatformSuperAdminTenant();
  }
  const cachedTenants = readJsonCache<SaaSTenant[]>(TENANTS_CACHE_KEY, []);
  const matched = cachedTenants.find((t) => normalizeTenantId(t.id) === normalized);
  if (matched) return matched;

  // Merge legacy TenantConfig overrides if present
  const legacyRaw = readJsonCache<Partial<TenantConfig> | null>(TENANT_CONFIG_STORAGE_KEY, null);
  const base = getDefaultTenantRecord(normalized);
  if (legacyRaw && (!legacyRaw.tenantId || normalizeTenantId(legacyRaw.tenantId) === normalized)) {
    const resolvedLogo =
      legacyRaw.logoUrl !== undefined
        ? sanitizeTenantLogoUrl(legacyRaw.logoUrl)
        : sanitizeTenantLogoUrl(base.logoUrl ?? '');
    return {
      ...base,
      schoolCode: (legacyRaw.schoolCode || '').trim() || base.schoolCode,
      schoolName: legacyRaw.schoolName || base.schoolName,
      ...(legacyRaw.logoUrl !== undefined || resolvedLogo ? { logoUrl: resolvedLogo } : {}),
      planId: legacyRaw.tier || base.planId,
      status: legacyRaw.status || base.status,
      aiCallsThisMonth: legacyRaw.aiCallsThisMonth ?? base.aiCallsThisMonth,
      cloudSyncMode: legacyRaw.cloudSyncMode || base.cloudSyncMode,
    };
  }
  return base;
}

export function getActiveTenantRecord(): SaaSTenant {
  const activeUser = getActiveStoredUserForTenant();
  if (activeUser?.role === 'superadmin' && !getImpersonatedTenantId()) {
    return getPlatformSuperAdminTenant();
  }
  return getTenantRecordById(getActiveTenantId());
}

export function getTenantConfig(): TenantConfig {
  const activeId = getActiveTenantId();
  const activeRecord = getActiveTenantRecord();
  const raw = readJsonCache<Partial<TenantConfig> | null>(TENANT_CONFIG_STORAGE_KEY, null);
  if (raw && normalizeTenantId(raw.tenantId) === activeId) {
    return {
      tenantId: activeId,
      schoolCode: activeRecord.schoolCode,
      schoolName: raw.schoolName || activeRecord.schoolName,
      logoUrl: sanitizeTenantLogoUrl(raw.logoUrl ?? activeRecord.logoUrl ?? ''),
      tier: (raw.tier as SaaSTierId) || (activeRecord.planId as SaaSTierId) || 'ai_enterprise',
      cloudEndpointUrl:
        raw.cloudEndpointUrl || 'https://bls-school-system-default-rtdb.firebaseio.com',
      cloudSyncMode: raw.cloudSyncMode || activeRecord.cloudSyncMode || 'saas_postgres_gateway',
      aiCallsThisMonth: raw.aiCallsThisMonth ?? activeRecord.aiCallsThisMonth ?? 0,
      status: raw.status || activeRecord.status || 'active',
      updatedAt: raw.updatedAt || activeRecord.updatedAt || new Date().toISOString(),
    };
  }

  return {
    tenantId: activeId,
    schoolCode: activeRecord.schoolCode,
    schoolName: activeRecord.schoolName,
    logoUrl: sanitizeTenantLogoUrl(activeRecord.logoUrl ?? ''),
    tier: (SAAS_TIERS[activeRecord.planId as SaaSTierId]
      ? activeRecord.planId
      : 'ai_enterprise') as SaaSTierId,
    cloudEndpointUrl: 'https://bls-school-system-default-rtdb.firebaseio.com',
    cloudSyncMode: activeRecord.cloudSyncMode || 'saas_postgres_gateway',
    aiCallsThisMonth: activeRecord.aiCallsThisMonth || 0,
    status: activeRecord.status || 'active',
    updatedAt: activeRecord.updatedAt || new Date().toISOString(),
  };
}

export function saveTenantConfig(config: Partial<TenantConfig>): TenantConfig {
  const current = getTenantConfig();
  const nextTenantId = config.tenantId ? normalizeTenantId(config.tenantId) : current.tenantId;
  const next: TenantConfig = {
    ...current,
    ...config,
    ...(config.logoUrl !== undefined ? { logoUrl: sanitizeTenantLogoUrl(config.logoUrl) } : {}),
    tenantId: nextTenantId,
    updatedAt: new Date().toISOString(),
  };
  writeJsonCache(TENANT_CONFIG_STORAGE_KEY, next);

  // Keep cached SaaSTenant record aligned
  const cachedTenants = readJsonCache<SaaSTenant[]>(TENANTS_CACHE_KEY, []);
  const idx = cachedTenants.findIndex((t) => normalizeTenantId(t.id) === nextTenantId);
  if (idx >= 0) {
    const nextTenants = [...cachedTenants];
    nextTenants[idx] = {
      ...nextTenants[idx],
      schoolCode: next.schoolCode || nextTenants[idx].schoolCode,
      schoolName: next.schoolName,
      ...(next.logoUrl !== undefined ? { logoUrl: sanitizeTenantLogoUrl(next.logoUrl) } : {}),
      planId: next.tier,
      status: next.status,
      aiCallsThisMonth: next.aiCallsThisMonth,
      cloudSyncMode: next.cloudSyncMode,
      updatedAt: next.updatedAt,
    };
    writeJsonCache(TENANTS_CACHE_KEY, nextTenants);
  }
  return next;
}

function syncTenantMonthlyAiReset(
  tenantId: string,
  aiCallsThisMonth: number,
  currentMonth: string
): void {
  const normalizedId = normalizeTenantId(tenantId);
  const cachedTenants = readJsonCache<SaaSTenant[]>(TENANTS_CACHE_KEY, []);
  const idx = cachedTenants.findIndex((t) => normalizeTenantId(t.id) === normalizedId);
  if (idx >= 0) {
    const nextTenants = [...cachedTenants];
    nextTenants[idx] = {
      ...nextTenants[idx],
      aiCallsThisMonth,
      aiQuotaResetMonth: currentMonth,
      updatedAt: new Date().toISOString(),
    };
    writeJsonCache(TENANTS_CACHE_KEY, nextTenants);
  }
}

export function hasModuleEnabled(module: SaaSModuleKey, tenantOverride?: SaaSTenant | null): boolean {
  const tenant = tenantOverride || getActiveTenantRecord();
  const effectiveStatus = getEffectiveTenantStatus(tenant);
  if (effectiveStatus === 'suspended' || effectiveStatus === 'archived') {
    return false;
  }

  const explicitFlag = tenant.enabledModules?.[module];
  if (typeof explicitFlag === 'boolean') {
    return explicitFlag;
  }

  const cachedPlans = readJsonCache<SaaSPlan[]>(PLANS_CACHE_KEY, getDefaultSaasPlans());
  const plan = cachedPlans.find((p) => p.id === tenant.planId);
  const planFlag = plan?.defaultModules?.[module];
  if (typeof planFlag === 'boolean') {
    return planFlag;
  }

  const spec = SAAS_TIERS[tenant.planId as SaaSTierId];
  if (spec) {
    if (module === 'cloud_sync') return spec.cloudSyncEnabled;
    if (module === 'ai_agents') return spec.agentsEnabled;
    if (module === 'pro_print') return spec.proPrintEnabled;
  }
  return true;
}

export function checkTenantQuota(
  kind: 'students' | 'teachers',
  tenantIdOverride?: string
): {
  allowed: boolean;
  current: number;
  max: number;
  tenantId: string;
} {
  const targetTenantId = tenantIdOverride
    ? normalizeTenantId(tenantIdOverride)
    : getActiveTenantId();
  const tenant = getTenantRecordById(targetTenantId);
  const effectiveStatus = getEffectiveTenantStatus(tenant);
  const plans = readJsonCache<SaaSPlan[]>(PLANS_CACHE_KEY, getDefaultSaasPlans());
  const plan = plans.find((p) => p.id === tenant.planId);
  const tierSpec = SAAS_TIERS[tenant.planId as SaaSTierId] || SAAS_TIERS.ai_enterprise;

  const max =
    kind === 'students'
      ? Number(tenant.quotaOverrides?.maxStudents ?? plan?.maxStudents ?? tierSpec.maxStudents)
      : Number(tenant.quotaOverrides?.maxTeachers ?? plan?.maxTeachers ?? tierSpec.maxTeachers);

  const users = reactiveStore.getCollection<User>('users', targetTenantId);
  const targetRole = kind === 'students' ? 'student' : 'teacher';
  const current = users.filter(
    (u) =>
      assertTenantIsolation(u.tenantId, targetTenantId) &&
      u.role === targetRole &&
      u.status !== 'inactive' &&
      !u.isArchived &&
      (targetRole !== 'student' ||
        !u.studentLifecycleStatus ||
        u.studentLifecycleStatus === 'Active')
  ).length;

  const statusAllowed = effectiveStatus !== 'suspended' && effectiveStatus !== 'archived';

  return {
    allowed: statusAllowed && current < max,
    current,
    max,
    tenantId: targetTenantId,
  };
}

export function incrementTenantAiUsage(): { allowed: boolean; used: number; quota: number } {
  const activeTenantId = getActiveTenantId();
  const tenant = getActiveTenantRecord();
  const cfg = getTenantConfig();
  const plans = readJsonCache<SaaSPlan[]>(PLANS_CACHE_KEY, getDefaultSaasPlans());
  const plan = plans.find((p) => p.id === tenant.planId);
  const spec = SAAS_TIERS[tenant.planId as SaaSTierId] || SAAS_TIERS[cfg.tier] || SAAS_TIERS.ai_enterprise;
  const quota = Number(
    tenant.quotaOverrides?.aiMonthlyCallQuota ?? plan?.aiMonthlyCallQuota ?? spec.aiMonthlyCallQuota
  );

  const currentMonth = new Date().toISOString().slice(0, 7);
  const needsRollover = tenant.aiQuotaResetMonth !== currentMonth;
  const currentUsed = needsRollover ? 0 : cfg.aiCallsThisMonth;
  const effectiveStatus = getEffectiveTenantStatus(tenant);

  if (effectiveStatus === 'suspended' || effectiveStatus === 'archived') {
    if (needsRollover) {
      saveTenantConfig({ aiCallsThisMonth: 0 });
      syncTenantMonthlyAiReset(activeTenantId, 0, currentMonth);
    }
    return { allowed: false, used: currentUsed, quota };
  }

  if (currentUsed >= quota) {
    if (needsRollover) {
      saveTenantConfig({ aiCallsThisMonth: 0 });
      syncTenantMonthlyAiReset(activeTenantId, 0, currentMonth);
    }
    return { allowed: false, used: currentUsed, quota };
  }

  const nextUsed = currentUsed + 1;
  const updated = saveTenantConfig({ aiCallsThisMonth: nextUsed });
  syncTenantMonthlyAiReset(activeTenantId, nextUsed, currentMonth);

  // Fire-and-forget atomic Supabase RPC increment when online
  const client = getSupabaseClient();
  if (client) {
    void Promise.resolve(
      client.rpc('increment_tenant_ai_usage', { p_tenant_id: activeTenantId })
    ).catch(() => {});
  }

  return { allowed: true, used: updated.aiCallsThisMonth, quota };
}

export function getTenantUsageMetrics() {
  const activeTenantId = getActiveTenantId();
  const cfg = getTenantConfig();
  const tenant = getActiveTenantRecord();
  const plans = readJsonCache<SaaSPlan[]>(PLANS_CACHE_KEY, getDefaultSaasPlans());
  const plan = plans.find((p) => p.id === tenant.planId);
  const spec = SAAS_TIERS[tenant.planId as SaaSTierId] || SAAS_TIERS[cfg.tier] || SAAS_TIERS.ai_enterprise;
  const users = reactiveStore.getCollection<User>('users', activeTenantId);
  const scopedUsers = users.filter((u) => assertTenantIsolation(u.tenantId, activeTenantId));
  const activeStudents = scopedUsers.filter(
    (u) =>
      u.role === 'student' &&
      u.status === 'active' &&
      !u.isArchived &&
      (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
  ).length;
  const teachers = scopedUsers.filter(
    (u) => u.role === 'teacher' && u.status !== 'inactive' && !u.isArchived
  ).length;

  const maxStudents = Number(
    tenant.quotaOverrides?.maxStudents ?? plan?.maxStudents ?? spec.maxStudents
  );
  const aiQuota = Number(
    tenant.quotaOverrides?.aiMonthlyCallQuota ?? plan?.aiMonthlyCallQuota ?? spec.aiMonthlyCallQuota
  );

  const currentMonth = new Date().toISOString().slice(0, 7);
  const needsRollover = tenant.aiQuotaResetMonth !== currentMonth;
  const aiCallsUsed = needsRollover ? 0 : cfg.aiCallsThisMonth;
  if (needsRollover) {
    saveTenantConfig({ aiCallsThisMonth: 0 });
    syncTenantMonthlyAiReset(activeTenantId, 0, currentMonth);
  }

  const effectiveStatus = getEffectiveTenantStatus(tenant);

  return {
    tenantId: activeTenantId,
    schoolCode: tenant.schoolCode,
    schoolName: cfg.schoolName,
    tier: { ...spec, maxStudents, aiMonthlyCallQuota: aiQuota },
    activeStudents,
    teachers,
    studentUtilizationPct:
      maxStudents > 0 ? Math.min(100, Math.round((activeStudents / maxStudents) * 100)) : 0,
    aiCallsUsed,
    aiMonthlyQuota: aiQuota,
    aiUtilizationPct:
      aiQuota > 0 ? Math.min(100, Math.round((aiCallsUsed / aiQuota) * 100)) : 0,
    cloudSyncMode: cfg.cloudSyncMode,
    status: effectiveStatus,
  };
}

export function assertTenantIsolation(
  recordTenantId: string | undefined,
  activeTenantId: string
): boolean {
  const normalizedActive = normalizeTenantId(activeTenantId);
  if (!recordTenantId) {
    // Legacy untagged records belong exclusively to the default single-campus tenant
    return normalizedActive === DEFAULT_TENANT_ID;
  }
  if (recordTenantId === SUPERADMIN_TENANT_ID) {
    return false;
  }
  return normalizeTenantId(recordTenantId) === normalizedActive;
}

// ─────────────────────────────────────────────────────────────────────────────
// SUPABASE SAAS CONTROL PLANE CRUD (WITH OFFLINE LOCALSTORAGE CACHE FALLBACK)
// ─────────────────────────────────────────────────────────────────────────────

function planFromRow(row: Record<string, any>): SaaSPlan {
  return {
    id: String(row.id),
    name: String(row.name || row.id),
    description: row.description || '',
    monthlyPricePkr: Number(row.monthly_price_pkr ?? row.monthlyPricePkr ?? 0),
    annualPricePkr: Number(row.annual_price_pkr ?? row.annualPricePkr ?? 0),
    maxStudents: Number(row.max_students ?? row.maxStudents ?? 500),
    maxTeachers: Number(row.max_teachers ?? row.maxTeachers ?? 50),
    maxLanPeers: Number(row.max_lan_peers ?? row.maxLanPeers ?? 25),
    aiMonthlyCallQuota: Number(row.ai_monthly_call_quota ?? row.aiMonthlyCallQuota ?? 200),
    defaultModules: row.default_modules || row.defaultModules || { ...ALL_MODULES_ENABLED },
    isActive: row.is_active !== undefined ? Boolean(row.is_active) : Boolean(row.isActive ?? true),
    createdAt: row.created_at ?? row.createdAt,
    updatedAt: row.updated_at ?? row.updatedAt,
  };
}

function planToRow(plan: Partial<SaaSPlan> & { id: string }): Record<string, any> {
  const nowIso = new Date().toISOString();
  return {
    id: plan.id,
    name: plan.name || plan.id,
    description: plan.description || '',
    monthly_price_pkr: Number(plan.monthlyPricePkr ?? 0),
    annual_price_pkr: Number(plan.annualPricePkr ?? 0),
    max_students: Number(plan.maxStudents ?? 500),
    max_teachers: Number(plan.maxTeachers ?? 50),
    max_lan_peers: Number(plan.maxLanPeers ?? 25),
    ai_monthly_call_quota: Number(plan.aiMonthlyCallQuota ?? 200),
    default_modules: plan.defaultModules || { ...ALL_MODULES_ENABLED },
    is_active: plan.isActive ?? true,
    updated_at: nowIso,
  };
}

function tenantFromRow(row: Record<string, any>): SaaSTenant {
  return {
    id: normalizeTenantId(row.id),
    schoolCode: String(row.school_code ?? row.schoolCode ?? row.id),
    schoolName: String(row.school_name ?? row.schoolName ?? ''),
    address: row.address || '',
    phone: formatPkPhone(row.phone),
    email: row.email || '',
    logoUrl: sanitizeTenantLogoUrl(row.logo_url ?? row.logoUrl ?? ''),
    academicYear: String(row.academic_year ?? row.academicYear ?? '2026-2027'),
    planId: String(row.plan_id ?? row.planId ?? 'ai_enterprise'),
    status: (row.status || 'active') as TenantStatus,
    trialEndsAt: row.trial_ends_at ?? row.trialEndsAt ?? null,
    graceEndsAt: row.grace_ends_at ?? row.graceEndsAt ?? null,
    subscriptionExpiresAt: row.subscription_expires_at ?? row.subscriptionExpiresAt ?? null,
    quotaOverrides: row.quota_overrides ?? row.quotaOverrides ?? {},
    enabledModules: row.enabled_modules ?? row.enabledModules ?? { ...ALL_MODULES_ENABLED },
    aiCallsThisMonth: Number(row.ai_calls_this_month ?? row.aiCallsThisMonth ?? 0),
    aiQuotaResetMonth: row.ai_quota_reset_month ?? row.aiQuotaResetMonth,
    cloudSyncMode: (row.cloud_sync_mode ?? row.cloudSyncMode ?? 'saas_postgres_gateway') as SaaSTenant['cloudSyncMode'],
    metadata: row.metadata || {},
    createdAt: row.created_at ?? row.createdAt,
    updatedAt: row.updated_at ?? row.updatedAt,
  };
}

function tenantToRow(tenant: Partial<SaaSTenant> & { id: string }): Record<string, any> {
  const nowIso = new Date().toISOString();
  return {
    id: normalizeTenantId(tenant.id),
    school_code: tenant.schoolCode || tenant.id.toUpperCase(),
    school_name: tenant.schoolName || '',
    address: tenant.address || '',
    phone: formatPkPhone(tenant.phone),
    email: tenant.email || '',
    logo_url: sanitizeTenantLogoUrl(tenant.logoUrl ?? ''),
    academic_year: tenant.academicYear || '2026-2027',
    plan_id: tenant.planId || 'ai_enterprise',
    status: tenant.status || 'active',
    trial_ends_at: tenant.trialEndsAt ?? null,
    grace_ends_at: tenant.graceEndsAt ?? null,
    subscription_expires_at: tenant.subscriptionExpiresAt ?? null,
    quota_overrides: tenant.quotaOverrides || {},
    enabled_modules: tenant.enabledModules || { ...ALL_MODULES_ENABLED },
    ai_calls_this_month: Number(tenant.aiCallsThisMonth ?? 0),
    ai_quota_reset_month: tenant.aiQuotaResetMonth || nowIso.slice(0, 7),
    cloud_sync_mode: tenant.cloudSyncMode || 'saas_postgres_gateway',
    metadata: tenant.metadata || {},
    updated_at: nowIso,
  };
}

function invoiceFromRow(row: Record<string, any>): SaaSInvoice {
  return {
    id: String(row.id),
    tenantId: normalizeTenantId(row.tenant_id ?? row.tenantId),
    planId: String(row.plan_id ?? row.planId ?? 'ai_enterprise'),
    billingPeriod: String(row.billing_period ?? row.billingPeriod ?? ''),
    amountPkr: Number(row.amount_pkr ?? row.amountPkr ?? 0),
    status: (row.status || 'pending') as SaaSInvoice['status'],
    dueDate: String(row.due_date ?? row.dueDate ?? ''),
    paidAt: row.paid_at ?? row.paidAt ?? null,
    paymentMethod: row.payment_method ?? row.paymentMethod ?? '',
    referenceNo: row.reference_no ?? row.referenceNo ?? '',
    notes: row.notes || '',
    data: row.data || {},
    createdAt: row.created_at ?? row.createdAt,
    updatedAt: row.updated_at ?? row.updatedAt,
  };
}

function invoiceToRow(invoice: Partial<SaaSInvoice> & { id: string }): Record<string, any> {
  const nowIso = new Date().toISOString();
  return {
    id: invoice.id,
    tenant_id: normalizeTenantId(invoice.tenantId),
    plan_id: invoice.planId || 'ai_enterprise',
    billing_period: invoice.billingPeriod || '',
    amount_pkr: Number(invoice.amountPkr ?? 0),
    status: invoice.status || 'pending',
    due_date: invoice.dueDate || '',
    paid_at: invoice.paidAt ?? null,
    payment_method: invoice.paymentMethod || '',
    reference_no: invoice.referenceNo || '',
    notes: invoice.notes || '',
    data: invoice.data || {},
    updated_at: nowIso,
  };
}

export async function fetchSaasPlans(): Promise<SaaSPlan[]> {
  const client = getSupabaseClient();
  const cached = readJsonCache<SaaSPlan[]>(PLANS_CACHE_KEY, getDefaultSaasPlans());

  if (!client) {
    if (readJsonCache<SaaSPlan[] | null>(PLANS_CACHE_KEY, null) === null) {
      writeJsonCache(PLANS_CACHE_KEY, cached);
    }
    return cached;
  }

  try {
    const { data, error } = await client
      .from('saas_plans')
      .select('*')
      .order('monthly_price_pkr', { ascending: true });
    if (!error && Array.isArray(data) && data.length > 0) {
      const mapped = data.map(planFromRow);
      writeJsonCache(PLANS_CACHE_KEY, mapped);
      return mapped;
    }
  } catch {
    /* fallback to cache */
  }
  return cached;
}

export async function upsertSaasPlan(plan: Partial<SaaSPlan> & { id: string }): Promise<SaaSPlan> {
  assertSuperAdminSessionOrHeadless('upsert SaaS plan');
  const nowIso = new Date().toISOString();
  const rawPrevCache = readJsonCache<SaaSPlan[] | null>(PLANS_CACHE_KEY, null);
  const cached = rawPrevCache || getDefaultSaasPlans();
  const existing = cached.find((p) => p.id === plan.id);
  const full: SaaSPlan = {
    name: plan.id,
    monthlyPricePkr: 0,
    annualPricePkr: 0,
    maxStudents: 500,
    maxTeachers: 50,
    maxLanPeers: 25,
    aiMonthlyCallQuota: 200,
    defaultModules: { ...ALL_MODULES_ENABLED },
    isActive: true,
    ...existing,
    ...plan,
    updatedAt: nowIso,
    createdAt: existing?.createdAt || plan.createdAt || nowIso,
  };

  const nextCache = existing
    ? cached.map((p) => (p.id === full.id ? full : p))
    : [...cached, full];
  writeJsonCache(PLANS_CACHE_KEY, nextCache);

  const rollbackCache = () => {
    if (rawPrevCache === null) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(PLANS_CACHE_KEY);
        } catch {
          /* ignore */
        }
      }
    } else {
      writeJsonCache(PLANS_CACHE_KEY, rawPrevCache);
    }
  };

  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('saas_plans')
        .upsert(planToRow(full), { onConflict: 'id' })
        .select()
        .single();
      if (error) {
        rollbackCache();
        throw new Error(error.message || 'Failed to upsert SaaS plan in Supabase.');
      }
      if (data) {
        const mapped = planFromRow(data);
        writeJsonCache(
          PLANS_CACHE_KEY,
          nextCache.map((p) => (p.id === mapped.id ? mapped : p))
        );
        return mapped;
      }
    } catch (err) {
      rollbackCache();
      throw err instanceof Error ? err : new Error('Failed to upsert SaaS plan in Supabase.');
    }
  }

  return full;
}

export async function fetchAllSaasTenants(): Promise<SaaSTenant[]> {
  const defaultList = [getDefaultTenantRecord(DEFAULT_TENANT_ID)];
  const cached = readJsonCache<SaaSTenant[]>(TENANTS_CACHE_KEY, defaultList);
  const client = getSupabaseClient();

  if (!client) {
    if (readJsonCache<SaaSTenant[] | null>(TENANTS_CACHE_KEY, null) === null) {
      writeJsonCache(TENANTS_CACHE_KEY, cached);
    }
    return cached;
  }

  try {
    const { data, error } = await client
      .from('saas_tenants')
      .select('*')
      .order('created_at', { ascending: true });
    if (!error && Array.isArray(data)) {
      const mapped = data.length > 0 ? data.map(tenantFromRow) : defaultList;
      writeJsonCache(TENANTS_CACHE_KEY, mapped);
      return mapped;
    }
  } catch {
    /* fallback to cache */
  }
  return cached;
}

export async function upsertSaasTenant(
  tenant: Partial<SaaSTenant> & { id: string },
  options?: { throwOnCloudError?: boolean }
): Promise<SaaSTenant> {
  assertSuperAdminSessionOrHeadless('upsert SaaS tenant');
  const nowIso = new Date().toISOString();
  const normalizedId = normalizeTenantId(tenant.id);
  const rawPrevCache = readJsonCache<SaaSTenant[] | null>(TENANTS_CACHE_KEY, null);
  const cached = rawPrevCache || [getDefaultTenantRecord(DEFAULT_TENANT_ID)];
  const existing = cached.find((t) => normalizeTenantId(t.id) === normalizedId);
  const base = existing || getDefaultTenantRecord(normalizedId);

  const full: SaaSTenant = {
    ...base,
    ...tenant,
    phone: tenant.phone !== undefined ? formatPkPhone(tenant.phone) : formatPkPhone(base.phone),
    logoUrl:
      tenant.logoUrl !== undefined
        ? sanitizeTenantLogoUrl(tenant.logoUrl)
        : sanitizeTenantLogoUrl(base.logoUrl),
    id: normalizedId,
    updatedAt: nowIso,
    createdAt: existing?.createdAt || tenant.createdAt || nowIso,
  };

  const nextCache = existing
    ? cached.map((t) => (normalizeTenantId(t.id) === normalizedId ? full : t))
    : [...cached, full];
  writeJsonCache(TENANTS_CACHE_KEY, nextCache);

  const rollbackCache = () => {
    if (rawPrevCache === null) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(TENANTS_CACHE_KEY);
        } catch {
          /* ignore */
        }
      }
    } else {
      writeJsonCache(TENANTS_CACHE_KEY, rawPrevCache);
    }
  };

  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('saas_tenants')
        .upsert(tenantToRow(full), { onConflict: 'id' })
        .select()
        .single();
      if (error) {
        if (options?.throwOnCloudError) {
          rollbackCache();
          throw new Error(error.message || 'Failed to upsert SaaS tenant in Supabase.');
        }
      } else if (data) {
        const mapped = tenantFromRow(data);
        writeJsonCache(
          TENANTS_CACHE_KEY,
          nextCache.map((t) => (normalizeTenantId(t.id) === mapped.id ? mapped : t))
        );
        return mapped;
      }
    } catch (err) {
      if (options?.throwOnCloudError) {
        rollbackCache();
        throw err;
      }
      /* offline cache remains updated */
    }
  }

  return full;
}

export async function updateTenantStatus(
  tenantId: string,
  status: TenantStatus
): Promise<SaaSTenant | null> {
  assertSuperAdminSessionOrHeadless('update tenant status');
  const normalizedId = normalizeTenantId(tenantId);
  const tenants = await fetchAllSaasTenants();
  const existing = tenants.find((t) => normalizeTenantId(t.id) === normalizedId);
  if (!existing) return null;
  return upsertSaasTenant({ ...existing, id: normalizedId, status }, { throwOnCloudError: true });
}

export async function updateActiveTenantIdentity(patch: {
  schoolName?: string;
  schoolCode?: string;
  address?: string;
  phone?: string;
  academicYear?: string;
  logoUrl?: string;
}): Promise<SaaSTenant> {
  const actor = assertTenantSelfWriteRoleOrHeadless(
    ['admin', 'principal', 'superadmin'],
    'update active tenant identity'
  );
  const activeId =
    actor?.role && actor.role !== 'superadmin' && actor.tenantId
      ? normalizeTenantId(actor.tenantId)
      : getActiveTenantId();

  const nowIso = new Date().toISOString();
  const rawPrevCache = readJsonCache<SaaSTenant[] | null>(TENANTS_CACHE_KEY, null);
  const cached = rawPrevCache || [getDefaultTenantRecord(DEFAULT_TENANT_ID)];
  const existing = cached.find((t) => normalizeTenantId(t.id) === activeId);
  const base = existing || getTenantRecordById(activeId);

  const nextSchoolName =
    patch.schoolName !== undefined && patch.schoolName.trim() !== ''
      ? patch.schoolName.trim()
      : base.schoolName;
  const nextSchoolCode =
    patch.schoolCode !== undefined && patch.schoolCode.trim() !== ''
      ? patch.schoolCode.trim().toUpperCase()
      : base.schoolCode;
  const nextAddress = patch.address !== undefined ? patch.address.trim() : base.address || '';
  const nextPhone =
    patch.phone !== undefined ? formatPkPhone(patch.phone) : formatPkPhone(base.phone);
  const nextAcademicYear =
    patch.academicYear !== undefined && patch.academicYear.trim() !== ''
      ? patch.academicYear.trim()
      : base.academicYear;
  const nextLogoUrl =
    patch.logoUrl !== undefined
      ? sanitizeTenantLogoUrl(patch.logoUrl)
      : sanitizeTenantLogoUrl(base.logoUrl);

  const updated: SaaSTenant = {
    ...base,
    id: activeId,
    schoolName: nextSchoolName,
    schoolCode: nextSchoolCode,
    address: nextAddress,
    phone: nextPhone,
    academicYear: nextAcademicYear,
    logoUrl: nextLogoUrl,
    updatedAt: nowIso,
  };

  const nextCache = existing
    ? cached.map((t) => (normalizeTenantId(t.id) === activeId ? updated : t))
    : [...cached, updated];
  writeJsonCache(TENANTS_CACHE_KEY, nextCache);
  saveTenantConfig({
    tenantId: activeId,
    schoolName: updated.schoolName,
    schoolCode: updated.schoolCode,
    logoUrl: updated.logoUrl ?? '',
  });

  const logoStorageKey = `bls_school_logo_${activeId}`;
  const prevStoredLogo =
    typeof localStorage !== 'undefined' ? localStorage.getItem(logoStorageKey) : null;
  if (patch.logoUrl !== undefined && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(logoStorageKey, updated.logoUrl ?? '');
    } catch {
      /* ignore storage errors */
    }
  }

  const rollbackCache = () => {
    if (rawPrevCache === null) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(TENANTS_CACHE_KEY);
        } catch {
          /* ignore */
        }
      }
    } else {
      writeJsonCache(TENANTS_CACHE_KEY, rawPrevCache);
    }
    if (patch.logoUrl !== undefined && typeof localStorage !== 'undefined') {
      try {
        if (prevStoredLogo === null) {
          localStorage.removeItem(logoStorageKey);
        } else {
          localStorage.setItem(logoStorageKey, prevStoredLogo);
        }
      } catch {
        /* ignore */
      }
    }
    saveTenantConfig({
      tenantId: activeId,
      schoolName: base.schoolName,
      schoolCode: base.schoolCode,
      logoUrl: sanitizeTenantLogoUrl(base.logoUrl),
    });
  };

  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('saas_tenants')
        .update({
          school_name: updated.schoolName,
          school_code: updated.schoolCode,
          address: updated.address,
          phone: updated.phone,
          academic_year: updated.academicYear,
          logo_url: updated.logoUrl ?? '',
          updated_at: nowIso,
        })
        .eq('id', activeId)
        .select()
        .single();
      if (error) {
        rollbackCache();
        throw new Error(error.message || 'Failed to update campus identity in Supabase.');
      }
      if (data) {
        const mapped = tenantFromRow(data);
        writeJsonCache(
          TENANTS_CACHE_KEY,
          nextCache.map((t) => (normalizeTenantId(t.id) === mapped.id ? mapped : t))
        );
        saveTenantConfig({
          tenantId: mapped.id,
          schoolName: mapped.schoolName,
          schoolCode: mapped.schoolCode,
          logoUrl: mapped.logoUrl ?? '',
        });
        return mapped;
      }
    } catch (err) {
      rollbackCache();
      throw err instanceof Error ? err : new Error('Failed to update campus identity in Supabase.');
    }
  }

  return updated;
}

export async function updateActiveTenantFinanceLaunch(
  financeLaunch: Record<string, unknown>
): Promise<SaaSTenant> {
  const actor = assertTenantSelfWriteRoleOrHeadless(
    ['admin', 'principal', 'superadmin'],
    'update finance launch schedule'
  );
  const activeId =
    actor?.role && actor.role !== 'superadmin' && actor.tenantId
      ? normalizeTenantId(actor.tenantId)
      : getActiveTenantId();

  const nowIso = new Date().toISOString();
  const rawPrevCache = readJsonCache<SaaSTenant[] | null>(TENANTS_CACHE_KEY, null);
  const cached = rawPrevCache || [getDefaultTenantRecord(DEFAULT_TENANT_ID)];
  const existing = cached.find((t) => normalizeTenantId(t.id) === activeId);
  const base = existing || getTenantRecordById(activeId);

  const nextMetadata: Record<string, unknown> = {
    ...(base.metadata && typeof base.metadata === 'object' ? base.metadata : {}),
    financeLaunch,
  };

  const updated: SaaSTenant = {
    ...base,
    id: activeId,
    metadata: nextMetadata,
    updatedAt: nowIso,
  };

  const nextCache = existing
    ? cached.map((t) => (normalizeTenantId(t.id) === activeId ? updated : t))
    : [...cached, updated];
  writeJsonCache(TENANTS_CACHE_KEY, nextCache);

  const rollbackCache = () => {
    if (rawPrevCache === null) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(TENANTS_CACHE_KEY);
        } catch {
          /* ignore */
        }
      }
    } else {
      writeJsonCache(TENANTS_CACHE_KEY, rawPrevCache);
    }
  };

  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('saas_tenants')
        .update({
          metadata: nextMetadata,
          updated_at: nowIso,
        })
        .eq('id', activeId)
        .select()
        .single();
      if (error) {
        rollbackCache();
        throw new Error(error.message || 'Failed to save fee cycle settings to Supabase.');
      }
      if (data) {
        const mapped = tenantFromRow(data);
        writeJsonCache(
          TENANTS_CACHE_KEY,
          nextCache.map((t) => (normalizeTenantId(t.id) === mapped.id ? mapped : t))
        );
        return mapped;
      }
    } catch (err) {
      rollbackCache();
      throw err instanceof Error ? err : new Error('Failed to save fee cycle settings.');
    }
  }

  return updated;
}

export async function updateActiveTenantMetadata(
  patch: Record<string, unknown>
): Promise<SaaSTenant> {
  const actor = assertTenantSelfWriteRoleOrHeadless(
    ['admin', 'principal', 'superadmin'],
    'update active tenant metadata'
  );
  const activeId =
    actor?.role && actor.role !== 'superadmin' && actor.tenantId
      ? normalizeTenantId(actor.tenantId)
      : getActiveTenantId();

  const nowIso = new Date().toISOString();
  const rawPrevCache = readJsonCache<SaaSTenant[] | null>(TENANTS_CACHE_KEY, null);
  const cached = rawPrevCache || [getDefaultTenantRecord(DEFAULT_TENANT_ID)];
  const existing = cached.find((t) => normalizeTenantId(t.id) === activeId);
  const base = existing || getTenantRecordById(activeId);

  const nextMetadata: Record<string, unknown> = {
    ...(base.metadata || {}),
    ...patch,
  };
  const updated: SaaSTenant = {
    ...base,
    id: activeId,
    metadata: nextMetadata,
    updatedAt: nowIso,
  };

  const nextCache = existing
    ? cached.map((t) => (normalizeTenantId(t.id) === activeId ? updated : t))
    : [...cached, updated];
  writeJsonCache(TENANTS_CACHE_KEY, nextCache);

  const rollbackCache = () => {
    if (rawPrevCache === null) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(TENANTS_CACHE_KEY);
        } catch {
          /* ignore */
        }
      }
    } else {
      writeJsonCache(TENANTS_CACHE_KEY, rawPrevCache);
    }
  };

  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('saas_tenants')
        .update({
          metadata: nextMetadata,
          updated_at: nowIso,
        })
        .eq('id', activeId)
        .select()
        .single();
      if (error) {
        rollbackCache();
        throw new Error(error.message || 'Failed to update campus metadata in Supabase.');
      }
      if (data) {
        const mapped = tenantFromRow(data);
        writeJsonCache(
          TENANTS_CACHE_KEY,
          nextCache.map((t) => (normalizeTenantId(t.id) === mapped.id ? mapped : t))
        );
        return mapped;
      }
    } catch (err) {
      rollbackCache();
      throw err instanceof Error ? err : new Error('Failed to update campus metadata in Supabase.');
    }
  }

  return updated;
}

export async function fetchSaasInvoices(tenantId?: string): Promise<SaaSInvoice[]> {
  const cached = readJsonCache<SaaSInvoice[]>(INVOICES_CACHE_KEY, []);
  const client = getSupabaseClient();
  let list = cached;

  if (client) {
    try {
      let query = client
        .from('saas_invoices')
        .select('*')
        .order('created_at', { ascending: false });
      if (tenantId) {
        query = query.eq('tenant_id', normalizeTenantId(tenantId));
      }
      const { data, error } = await query;
      if (!error && Array.isArray(data)) {
        const mapped = data.map(invoiceFromRow);
        if (!tenantId) {
          writeJsonCache(INVOICES_CACHE_KEY, mapped);
        }
        list = mapped;
      }
    } catch {
      /* fallback to cache */
    }
  }

  if (tenantId) {
    const normalized = normalizeTenantId(tenantId);
    return list.filter((inv) => normalizeTenantId(inv.tenantId) === normalized);
  }
  return list;
}

export async function createSaasInvoice(
  invoice: Omit<SaaSInvoice, 'id'> & { id?: string }
): Promise<SaaSInvoice> {
  assertSuperAdminSessionOrHeadless('create SaaS invoice');
  const nowIso = new Date().toISOString();
  const randomSuffix =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : String(Date.now()).slice(-6);
  const id = invoice.id || `inv-${Date.now()}-${randomSuffix}`;
  const full: SaaSInvoice = {
    ...invoice,
    id,
    tenantId: normalizeTenantId(invoice.tenantId),
    createdAt: invoice.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const rawPrevCache = readJsonCache<SaaSInvoice[] | null>(INVOICES_CACHE_KEY, null);
  const cached = rawPrevCache || [];
  writeJsonCache(INVOICES_CACHE_KEY, [full, ...cached.filter((i) => i.id !== id)]);

  const rollbackCache = () => {
    if (rawPrevCache === null) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(INVOICES_CACHE_KEY);
        } catch {
          /* ignore */
        }
      }
    } else {
      writeJsonCache(INVOICES_CACHE_KEY, rawPrevCache);
    }
  };

  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('saas_invoices')
        .upsert(invoiceToRow(full), { onConflict: 'id' })
        .select()
        .single();
      if (error) {
        rollbackCache();
        throw new Error(error.message || 'Failed to create SaaS invoice in Supabase.');
      }
      if (data) {
        const mapped = invoiceFromRow(data);
        writeJsonCache(INVOICES_CACHE_KEY, [mapped, ...cached.filter((i) => i.id !== mapped.id)]);
        return mapped;
      }
    } catch (err) {
      rollbackCache();
      throw err instanceof Error ? err : new Error('Failed to create SaaS invoice in Supabase.');
    }
  }

  return full;
}

export async function updateSaasInvoiceStatus(
  invoiceId: string,
  status: SaaSInvoice['status'],
  paymentMeta?: { paymentMethod?: string; referenceNo?: string; notes?: string }
): Promise<SaaSInvoice | null> {
  assertSuperAdminSessionOrHeadless('update SaaS invoice status');
  const nowIso = new Date().toISOString();
  const rawPrevCache = readJsonCache<SaaSInvoice[] | null>(INVOICES_CACHE_KEY, null);
  const cached = rawPrevCache || [];
  const existing = cached.find((i) => i.id === invoiceId);
  if (!existing && !getSupabaseClient()) return null;

  const updated: SaaSInvoice = {
    ...(existing || {
      id: invoiceId,
      tenantId: DEFAULT_TENANT_ID,
      planId: 'ai_enterprise',
      billingPeriod: '',
      amountPkr: 0,
      dueDate: '',
    }),
    status,
    paidAt: status === 'paid' ? nowIso : existing?.paidAt ?? null,
    paymentMethod: paymentMeta?.paymentMethod ?? existing?.paymentMethod ?? '',
    referenceNo: paymentMeta?.referenceNo ?? existing?.referenceNo ?? '',
    notes: paymentMeta?.notes ?? existing?.notes ?? '',
    updatedAt: nowIso,
  };

  writeJsonCache(INVOICES_CACHE_KEY, [
    updated,
    ...cached.filter((i) => i.id !== invoiceId),
  ]);

  const rollbackCache = () => {
    if (rawPrevCache === null) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(INVOICES_CACHE_KEY);
        } catch {
          /* ignore */
        }
      }
    } else {
      writeJsonCache(INVOICES_CACHE_KEY, rawPrevCache);
    }
  };

  const client = getSupabaseClient();
  if (client) {
    try {
      const { data, error } = await client
        .from('saas_invoices')
        .update({
          status: updated.status,
          paid_at: updated.paidAt,
          payment_method: updated.paymentMethod,
          reference_no: updated.referenceNo,
          notes: updated.notes,
          updated_at: nowIso,
        })
        .eq('id', invoiceId)
        .select()
        .single();
      if (error) {
        rollbackCache();
        throw new Error(error.message || 'Failed to update SaaS invoice status in Supabase.');
      }
      if (data) {
        const mapped = invoiceFromRow(data);
        writeJsonCache(INVOICES_CACHE_KEY, [
          mapped,
          ...cached.filter((i) => i.id !== invoiceId),
        ]);
        return mapped;
      }
    } catch (err) {
      rollbackCache();
      throw err instanceof Error
        ? err
        : new Error('Failed to update SaaS invoice status in Supabase.');
    }
  }

  return updated;
}

export async function onboardNewSchool(
  input: {
    schoolName: string;
    schoolCode: string;
    planId: string;
    adminName: string;
    adminEmail: string;
    adminPassword: string;
    address?: string;
    phone?: string;
    academicYear?: string;
    status?: 'active' | 'trial';
    trialEndsAt?: string | null;
  },
  options?: { throwOnCloudError?: boolean }
): Promise<{ tenant: SaaSTenant; adminUser: User }> {
  assertSuperAdminSessionOrHeadless('onboard new school');
  const passwordCheck = validatePasswordStrength(input.adminPassword, 'password');
  if (!passwordCheck.valid) {
    throw new Error(passwordCheck.reason || 'Admin password does not meet security requirements.');
  }
  const cleanCode = input.schoolCode.trim().toUpperCase();
  const baseSlug =
    input.schoolCode
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || `campus-${Date.now()}`;

  const throwOnCloudError = options?.throwOnCloudError ?? true;
  const client = getSupabaseClient();

  if (client) {
    const { data: existingCloud, error: checkError } = await client
      .from('saas_tenants')
      .select('id, school_code')
      .ilike('school_code', cleanCode)
      .limit(1);
    if (checkError && throwOnCloudError) {
      throw new Error(checkError.message || 'Failed to verify School Code uniqueness in Supabase.');
    }
    if (Array.isArray(existingCloud) && existingCloud.length > 0) {
      throw new Error(`School Code "${cleanCode}" is already registered to another campus.`);
    }
  }

  const [existingTenants, plans] = await Promise.all([
    fetchAllSaasTenants(),
    fetchSaasPlans(),
  ]);

  const codeTaken = existingTenants.some(
    (t) => t.schoolCode.trim().toUpperCase() === cleanCode
  );
  if (codeTaken) {
    throw new Error(`School Code "${cleanCode}" is already registered to another campus.`);
  }

  let tenantId = baseSlug;
  if (existingTenants.some((t) => t.id === tenantId)) {
    tenantId = `${baseSlug}-${Date.now().toString().slice(-4)}`;
  }

  const selectedPlan =
    plans.find((p) => p.id === input.planId) ||
    plans.find((p) => p.id === 'ai_enterprise') ||
    getDefaultSaasPlans()[2];

  const nowIso = new Date().toISOString();
  const initialStatus = input.status === 'trial' ? 'trial' : 'active';
  const trialEndsAt =
    initialStatus === 'trial'
      ? input.trialEndsAt || new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString()
      : null;
  const previousTenantsCache = readJsonCache<SaaSTenant[] | null>(TENANTS_CACHE_KEY, null);

  const tenant = await upsertSaasTenant(
    {
      id: tenantId,
      schoolCode: cleanCode,
      schoolName: input.schoolName.trim(),
      address: input.address?.trim() || '',
      phone: formatPkPhone(input.phone),
      email: input.adminEmail.trim(),
      academicYear: input.academicYear?.trim() || '2026-2027',
      planId: selectedPlan.id,
      status: initialStatus,
      trialEndsAt,
      enabledModules: { ...ALL_MODULES_ENABLED, ...(selectedPlan.defaultModules || {}) },
      aiCallsThisMonth: 0,
      aiQuotaResetMonth: nowIso.slice(0, 7),
      cloudSyncMode: selectedPlan.id === 'campus_offline' ? 'lan_only' : 'saas_postgres_gateway',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    { throwOnCloudError }
  );

  const passwordHash = await hashCredentialSecret(input.adminPassword);

  const adminUser: User = {
    id: `user-admin-${tenantId}`,
    name: input.adminName.trim(),
    role: 'admin',
    schoolId: 'ADM001',
    password: '',
    passwordHash,
    mustChangePassword: true,
    passwordUpdatedAt: nowIso,
    email: input.adminEmail.trim(),
    phone: formatPkPhone(input.phone),
    address: input.address?.trim() || input.schoolName.trim(),
    classId: '',
    studentIds: [],
    subjects: [],
    profilePic: '',
    status: 'active',
    tenantId,
    createdAt: nowIso,
  };

  try {
    reactiveStore.mutate('users', 'INSERT', adminUser, { superadminContext: true });
  } catch (err) {
    if (previousTenantsCache === null) {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(TENANTS_CACHE_KEY);
        } catch {
          /* ignore */
        }
      }
    } else {
      writeJsonCache(TENANTS_CACHE_KEY, previousTenantsCache);
    }
    if (client) {
      try {
        await client.from('saas_tenants').delete().eq('id', tenant.id);
      } catch {
        /* best-effort cloud rollback */
      }
    }
    throw err;
  }

  return { tenant, adminUser };
}
