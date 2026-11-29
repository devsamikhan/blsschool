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

class SyncEngine {
  private isRunning: boolean = false;

  public start(userId: string) {
    if (this.isRunning) return;
    this.isRunning = true;

    // 1. Initialize WebRTC Manager
    webrtcManager.init(userId);

    // 2. Listen for incoming P2P WebRTC data payloads
    webrtcManager.onPayload((payload) => {
      this.handleIncomingPayload(payload);
    });

    // 3. Listen for cross-tab local broadcasts
    window.addEventListener('bls_p2p_local_broadcast', (event: any) => {
      if (event.detail) {
        this.handleIncomingPayload(event.detail);
      }
    });

    console.log(`[SyncEngine] Started P2P Sync Engine for user ${userId}`);
  }

  private async handleIncomingPayload(payload: P2PPayload) {
    const { type, data } = payload;

    switch (type) {
      case 'HOMEWORK_CREATE':
        if (data && data.id) {
          await saveToCache(STORES.HOMEWORK, data);
          window.dispatchEvent(new CustomEvent(EVENTS.HOMEWORK_CHANGE));
        }
        break;

      case 'SUBMISSION_CREATE':
      case 'SUBMISSION_UPDATE':
        if (data && data.id) {
          await saveToCache(STORES.SUBMISSIONS, data);
          window.dispatchEvent(new CustomEvent(EVENTS.SUBMISSION_CHANGE));
        }
        break;

      case 'ATTENDANCE_MARK':
        if (data && data.id) {
          await saveToCache(STORES.ATTENDANCE, data);
          window.dispatchEvent(new CustomEvent(EVENTS.ATTENDANCE_CHANGE));
        }
        break;

      case 'ANNOUNCEMENT_BROADCAST':
        if (data && data.id) {
          await saveToCache(STORES.ANNOUNCEMENTS, data);
          window.dispatchEvent(new CustomEvent('bls_announcement_change'));
        }
        break;

      default:
        console.log('[SyncEngine] Received unhandled payload type:', type);
        break;
    }
  }

  public broadcastHomeworkCreated(homework: any) {
    saveToCache(STORES.HOMEWORK, homework);
    webrtcManager.broadcastPayload('HOMEWORK_CREATE', homework);
  }

  public broadcastSubmissionCreated(submission: any) {
    saveToCache(STORES.SUBMISSIONS, submission);
    webrtcManager.broadcastPayload('SUBMISSION_CREATE', submission);
  }

  public broadcastSubmissionUpdated(submission: any) {
    saveToCache(STORES.SUBMISSIONS, submission);
    webrtcManager.broadcastPayload('SUBMISSION_UPDATE', submission);
  }

  public broadcastAttendanceMarked(attendance: any) {
    saveToCache(STORES.ATTENDANCE, attendance);
    webrtcManager.broadcastPayload('ATTENDANCE_MARK', attendance);
  }
}

export const syncEngine = new SyncEngine();
