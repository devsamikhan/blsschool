/**
 * Firebase Realtime Database client module (Option C foundation).
 *
 * Strictly scoped to:
 * - Zero-PII invalidation ticks: `tenants/{tenantId}/sync_ticks/{resource}`
 * - WebRTC presence: `tenants/{tenantId}/presence/{userId}`
 * - WebRTC signaling: `tenants/{tenantId}/signals/{userId}`
 *
 * NEVER write student PII, fee amounts, or credentials into RTDB.
 */

import { getDatabase, ref, type Database, type DatabaseReference } from 'firebase/database';
import { getFirebaseFoundationApp } from './app';

let cachedDb: Database | null = null;

function sanitizeSegment(segment: string): string {
  const cleaned = segment.trim();
  if (!cleaned || /[.#$[\]/]/.test(cleaned)) {
    throw new Error(`Invalid RTDB path segment: "${segment}"`);
  }
  return cleaned;
}

export function buildSyncTickPath(tenantId: string, resource: string): string {
  return `tenants/${sanitizeSegment(tenantId)}/sync_ticks/${sanitizeSegment(resource)}`;
}

export function buildPresencePath(tenantId: string, userId: string): string {
  return `tenants/${sanitizeSegment(tenantId)}/presence/${sanitizeSegment(userId)}`;
}

export function buildSignalPath(tenantId: string, userId: string): string {
  return `tenants/${sanitizeSegment(tenantId)}/signals/${sanitizeSegment(userId)}`;
}

export function getFirebaseFoundationRtdb(): Database | null {
  const app = getFirebaseFoundationApp();
  if (!app || !app.options.databaseURL) return null;
  if (!cachedDb || cachedDb.app.name !== app.name) {
    cachedDb = getDatabase(app);
  }
  return cachedDb;
}

export function getSyncTickRef(tenantId: string, resource: string): DatabaseReference | null {
  const db = getFirebaseFoundationRtdb();
  if (!db) return null;
  return ref(db, buildSyncTickPath(tenantId, resource));
}
