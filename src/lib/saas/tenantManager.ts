/**
 * tenantManager.ts
 * ============================================================
 * MULTI-TENANT SAAS CONTROL PLANE & HYBRID SYNC BRIDGE
 * Manages tenant isolation, subscription tiers, feature flags,
 * quota enforcement (graceful offline degradation), and cloud relay.
 * ============================================================
 */

import { reactiveStore } from '@/lib/reactiveStore';
import { User } from '@/types';

export type SaaSTierId = 'campus_offline' | 'finance_pro' | 'ai_enterprise';

export interface SaaSTierSpec {
  id: SaaSTierId;
  name: string;
  monthlyPricePkr: number;
  maxStudents: number;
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
    maxLanPeers: 25,
    aiMonthlyCallQuota: 200,
    cloudSyncEnabled: false,
    agentsEnabled: true, // Local deterministic guardrails always active
    proPrintEnabled: true,
  },
  finance_pro: {
    id: 'finance_pro',
    name: 'Finance & Print Pro',
    monthlyPricePkr: 4500,
    maxStudents: 2500,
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
    maxLanPeers: 500,
    aiMonthlyCallQuota: 50000,
    cloudSyncEnabled: true,
    agentsEnabled: true,
    proPrintEnabled: true,
  },
};

export interface TenantConfig {
  tenantId: string;
  schoolName: string;
  tier: SaaSTierId;
  cloudEndpointUrl: string;
  cloudSyncMode: 'lan_only' | 'firebase_rtdb' | 'saas_postgres_gateway';
  aiCallsThisMonth: number;
  status: 'active' | 'grace_period';
  updatedAt: string;
}

const TENANT_STORAGE_KEY = 'bls_saas_tenant_config';

export function getTenantConfig(): TenantConfig {
  try {
    const raw = localStorage.getItem(TENANT_STORAGE_KEY);
    if (raw) return JSON.parse(raw) as TenantConfig;
  } catch {
    /* ignore */
  }
  return {
    tenantId: 'BLS-ESAKHEL-01',
    schoolName: 'BLS School System (Esakhel Campus)',
    tier: 'ai_enterprise',
    cloudEndpointUrl: 'https://bls-school-system-default-rtdb.firebaseio.com',
    cloudSyncMode: 'firebase_rtdb',
    aiCallsThisMonth: 0,
    status: 'active',
    updatedAt: new Date().toISOString(),
  };
}

export function saveTenantConfig(config: Partial<TenantConfig>): TenantConfig {
  const current = getTenantConfig();
  const next: TenantConfig = {
    ...current,
    ...config,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(TENANT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  return next;
}

export function incrementTenantAiUsage(): { allowed: boolean; used: number; quota: number } {
  const cfg = getTenantConfig();
  const spec = SAAS_TIERS[cfg.tier] || SAAS_TIERS.ai_enterprise;
  if (cfg.aiCallsThisMonth >= spec.aiMonthlyCallQuota) {
    return { allowed: false, used: cfg.aiCallsThisMonth, quota: spec.aiMonthlyCallQuota };
  }
  const updated = saveTenantConfig({ aiCallsThisMonth: cfg.aiCallsThisMonth + 1 });
  return { allowed: true, used: updated.aiCallsThisMonth, quota: spec.aiMonthlyCallQuota };
}

export function getTenantUsageMetrics() {
  const cfg = getTenantConfig();
  const spec = SAAS_TIERS[cfg.tier] || SAAS_TIERS.ai_enterprise;
  const users = reactiveStore.getCollection<User>('users');
  const activeStudents = users.filter((u) => u.role === 'student' && u.status === 'active').length;
  const teachers = users.filter((u) => u.role === 'teacher').length;

  return {
    tenantId: cfg.tenantId,
    schoolName: cfg.schoolName,
    tier: spec,
    activeStudents,
    teachers,
    studentUtilizationPct: Math.min(100, Math.round((activeStudents / spec.maxStudents) * 100)),
    aiCallsUsed: cfg.aiCallsThisMonth,
    aiMonthlyQuota: spec.aiMonthlyCallQuota,
    aiUtilizationPct: Math.min(100, Math.round((cfg.aiCallsThisMonth / spec.aiMonthlyCallQuota) * 100)),
    cloudSyncMode: cfg.cloudSyncMode,
    status: cfg.status,
  };
}

export function assertTenantIsolation(recordTenantId: string | undefined, activeTenantId: string): boolean {
  if (!recordTenantId) return true; // Legacy single-campus records belong to active campus
  return recordTenantId === activeTenantId;
}
