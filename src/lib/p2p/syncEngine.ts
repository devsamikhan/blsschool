/**
 * syncEngine.ts
 * ============================================================
 * P2P & LOCAL DEVICE CACHE SYNC ENGINE
 * Synchronizes incoming WebRTC data with local IndexedDB storage
 * and emits UI update events across components.
 * ============================================================
 */

import { saveToCache, STORES } from '../storage/localSecureCache';
import { webrtcManager, P2PPayload } from './webrtcManager';
import { EVENTS } from '../events';
import { getActiveTenantId, normalizeTenantId } from '../saas/tenantManager';

class SyncEngine {
  private isRunning: boolean = false;
  private currentUserId: string | null = null;
  private currentTenantId: string = getActiveTenantId();
  private payloadHandler: ((payload: P2PPayload) => void) | null = null;
  private localBroadcastHandler: ((event: Event) => void) | null = null;

  public start(userId: string, tenantId: string = getActiveTenantId()) {
    const resolvedTenantId = normalizeTenantId(tenantId || getActiveTenantId());
    if (this.isRunning && this.currentUserId === userId && this.currentTenantId === resolvedTenantId) {
      return;
    }

    if (this.isRunning) {
      this.stop();
    }

    this.isRunning = true;
    this.currentUserId = userId;
    this.currentTenantId = resolvedTenantId;

    // 1. Initialize WebRTC Manager
    webrtcManager.init(userId, resolvedTenantId);

    // 2. Listen for incoming P2P WebRTC data payloads
    this.payloadHandler = (payload) => {
      this.handleIncomingPayload(payload);
    };
    webrtcManager.onPayload(this.payloadHandler);

    // 3. Listen for cross-tab local broadcasts
    this.localBroadcastHandler = (event: Event) => {
      const customEvent = event as CustomEvent<P2PPayload>;
      if (customEvent.detail) {
        this.handleIncomingPayload(customEvent.detail);
      }
    };
    window.addEventListener('bls_p2p_local_broadcast', this.localBroadcastHandler);

    console.log(`[SyncEngine] Started P2P Sync Engine for user ${userId} (Tenant: ${resolvedTenantId})`);
  }

  public reinitialize(userId: string, role?: string, tenantId: string = getActiveTenantId()) {
    this.stop();
    if (!userId) return;
    const resolvedTenantId = normalizeTenantId(tenantId || getActiveTenantId());
    if (role === 'superadmin' && resolvedTenantId === 'platform-superadmin') {
      return;
    }
    this.start(userId, resolvedTenantId);
  }

  public stop() {
    if (this.payloadHandler) {
      webrtcManager.offPayload(this.payloadHandler);
      this.payloadHandler = null;
    }
    if (this.localBroadcastHandler) {
      window.removeEventListener('bls_p2p_local_broadcast', this.localBroadcastHandler);
      this.localBroadcastHandler = null;
    }
    this.isRunning = false;
    this.currentUserId = null;
  }

  private async handleIncomingPayload(payload: P2PPayload) {
    if (!payload) return;
    if (payload.tenantId && normalizeTenantId(payload.tenantId) !== this.currentTenantId) {
      console.warn(`[SyncEngine] Rejected cross-tenant payload (${payload.tenantId})`);
      return;
    }

    const { type, data } = payload;
    const dataObj = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    if (typeof dataObj?.tenantId === 'string' && normalizeTenantId(dataObj.tenantId) !== this.currentTenantId) {
      console.warn(`[SyncEngine] Rejected cross-tenant data item (${dataObj.tenantId})`);
      return;
    }

    const scopedData = dataObj
      ? ({ ...dataObj, tenantId: (typeof dataObj.tenantId === 'string' && dataObj.tenantId) || this.currentTenantId } as { id: string; tenantId: string })
      : null;

    switch (type) {
      case 'HOMEWORK_CREATE':
        if (scopedData && scopedData.id) {
          await saveToCache(STORES.HOMEWORK, scopedData);
          window.dispatchEvent(new CustomEvent(EVENTS.HOMEWORK_CHANGE));
        }
        break;

      case 'SUBMISSION_CREATE':
      case 'SUBMISSION_UPDATE':
        if (scopedData && scopedData.id) {
          await saveToCache(STORES.SUBMISSIONS, scopedData);
          window.dispatchEvent(new CustomEvent(EVENTS.SUBMISSION_CHANGE));
        }
        break;

      case 'ATTENDANCE_MARK':
        if (scopedData && scopedData.id) {
          await saveToCache(STORES.ATTENDANCE, scopedData);
          window.dispatchEvent(new CustomEvent(EVENTS.ATTENDANCE_CHANGE));
        }
        break;

      case 'ANNOUNCEMENT_BROADCAST':
        if (scopedData && scopedData.id) {
          await saveToCache(STORES.ANNOUNCEMENTS, scopedData);
          window.dispatchEvent(new CustomEvent(EVENTS.ANNOUNCEMENT_CHANGE));
        }
        break;

      default:
        console.log('[SyncEngine] Received unhandled payload type:', type);
        break;
    }
  }

  private stampTenant<T extends Record<string, unknown>>(item: T): T & { tenantId: string } {
    return item && typeof item === 'object'
      ? { ...item, tenantId: (typeof item.tenantId === 'string' && item.tenantId) || this.currentTenantId }
      : item;
  }

  public broadcastHomeworkCreated(homework: Record<string, unknown>) {
    const stamped = this.stampTenant(homework);
    saveToCache(STORES.HOMEWORK, stamped as { id: string });
    webrtcManager.broadcastPayload('HOMEWORK_CREATE', stamped);
  }

  public broadcastSubmissionCreated(submission: Record<string, unknown>) {
    const stamped = this.stampTenant(submission);
    saveToCache(STORES.SUBMISSIONS, stamped as { id: string });
    webrtcManager.broadcastPayload('SUBMISSION_CREATE', stamped);
  }

  public broadcastSubmissionUpdated(submission: Record<string, unknown>) {
    const stamped = this.stampTenant(submission);
    saveToCache(STORES.SUBMISSIONS, stamped as { id: string });
    webrtcManager.broadcastPayload('SUBMISSION_UPDATE', stamped);
  }

  public broadcastAttendanceMarked(attendance: Record<string, unknown>) {
    const stamped = this.stampTenant(attendance);
    saveToCache(STORES.ATTENDANCE, stamped as { id: string });
    webrtcManager.broadcastPayload('ATTENDANCE_MARK', stamped);
  }
}

export const syncEngine = new SyncEngine();

export function reinitializeSyncEngine(
  userId: string,
  role?: string,
  tenantId: string = getActiveTenantId()
): void {
  syncEngine.reinitialize(userId, role, tenantId);
}
