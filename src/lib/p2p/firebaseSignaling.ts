/**
 * firebaseSignaling.ts
 * ============================================================
 * FIREBASE USER CONNECTIVITY & WEBRTC SIGNALING
 * Used STRICTLY for connecting users (peer discovery, SDP offers/answers,
 * and ICE candidate exchange). No application payload is stored in Firebase.
 * ============================================================
 */

import { rtdb, ref, push, onChildAdded, remove, set, onDisconnect } from './firebaseConfig';
import { getActiveTenantId, normalizeTenantId } from '../saas/tenantManager';

export interface SignalData {
  fromUserId: string;
  toUserId: string;
  tenantId?: string;
  type: 'offer' | 'answer' | 'candidate';
  payload: unknown;
  timestamp: number;
}

export type SignalHandler = (signal: SignalData) => void;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function safeParseStorageJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw, (key, value) => (DANGEROUS_KEYS.has(key) ? undefined : value)) as T;
  } catch {
    return fallback;
  }
}

class FirebaseSignalingManager {
  private currentUserId: string | null = null;
  private currentTenantId: string = getActiveTenantId();
  private signalListeners: Map<string, SignalHandler> = new Map();
  private broadcastChannel: BroadcastChannel | null = null;
  private signalsUnsubscribe: (() => void) | null = null;

  private setupBroadcastChannel(tenantId: string) {
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.close();
      } catch {
        /* ignore */
      }
      this.broadcastChannel = null;
    }

    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      this.broadcastChannel = new BroadcastChannel(`bls_p2p_signaling_${tenantId}`);
      this.broadcastChannel.onmessage = (event) => {
        const signal: SignalData = event.data;
        if (!signal || signal.toUserId !== this.currentUserId) return;
        if (signal.tenantId && normalizeTenantId(signal.tenantId) !== this.currentTenantId) {
          console.warn('[FirebaseSignaling] Rejected cross-tenant BroadcastChannel signal');
          return;
        }
        this.notifySignal(signal);
      };
    }
  }

  public init(userId: string, tenantId: string = getActiveTenantId()) {
    const resolvedTenantId = normalizeTenantId(tenantId || getActiveTenantId());
    if (this.currentUserId === userId && this.currentTenantId === resolvedTenantId) return;

    this.detachFirebaseListener();
    this.currentUserId = userId;
    this.currentTenantId = resolvedTenantId;
    this.setupBroadcastChannel(resolvedTenantId);

    console.log(`[FirebaseSignaling] Connected to Firebase RTDB for User: ${userId} (Tenant: ${resolvedTenantId})`);

    this.registerOnlinePresence(userId, resolvedTenantId);
    this.listenToFirebaseSignals(userId, resolvedTenantId);
  }

  public stop() {
    this.detachFirebaseListener();
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.close();
      } catch {
        /* ignore */
      }
      this.broadcastChannel = null;
    }
    this.currentUserId = null;
  }

  private detachFirebaseListener() {
    if (this.signalsUnsubscribe) {
      try {
        this.signalsUnsubscribe();
      } catch {
        /* ignore */
      }
      this.signalsUnsubscribe = null;
    }
  }

  private registerOnlinePresence(userId: string, tenantId: string) {
    try {
      const presenceRef = ref(rtdb, `tenants/${tenantId}/presence/${userId}`);
      set(presenceRef, {
        userId,
        tenantId,
        online: true,
        lastSeen: Date.now()
      });
      onDisconnect(presenceRef).remove();

      // Local fallback active peers list (tenant-namespaced)
      const activePeers = this.getOnlinePeers(tenantId);
      if (!activePeers.includes(userId)) {
        activePeers.push(userId);
        localStorage.setItem(`bls_active_peers_${tenantId}`, JSON.stringify(activePeers));
      }
    } catch (e) {
      console.warn('[FirebaseSignaling] Firebase Presence Warning:', e);
    }
  }

  private listenToFirebaseSignals(userId: string, tenantId: string) {
    try {
      this.detachFirebaseListener();
      const userSignalsRef = ref(rtdb, `tenants/${tenantId}/signals/${userId}`);
      this.signalsUnsubscribe = onChildAdded(userSignalsRef, (snapshot) => {
        const signal: SignalData = snapshot.val();
        if (signal) {
          if (signal.tenantId && normalizeTenantId(signal.tenantId) !== this.currentTenantId) {
            console.warn('[FirebaseSignaling] Rejected cross-tenant Firebase signal');
            remove(snapshot.ref).catch(() => {});
            return;
          }
          console.log(`[FirebaseSignaling] Incoming Firebase signal (${signal.type}) from ${signal.fromUserId}`);
          this.notifySignal(signal);
          // Clean up signal after receiving
          remove(snapshot.ref).catch(() => {});
        }
      });
    } catch (e) {
      console.warn('[FirebaseSignaling] Firebase Listener Warning:', e);
    }
  }

  public getOnlinePeers(tenantId: string = this.currentTenantId || getActiveTenantId()): string[] {
    const resolvedTenantId = normalizeTenantId(tenantId);
    const raw = localStorage.getItem(`bls_active_peers_${resolvedTenantId}`);
    const parsed = safeParseStorageJson<unknown>(raw, []);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  }

  public sendSignal(toUserId: string, type: 'offer' | 'answer' | 'candidate', payload: unknown) {
    if (!this.currentUserId) return;

    const signal: SignalData = {
      fromUserId: this.currentUserId,
      toUserId,
      tenantId: this.currentTenantId,
      type,
      payload,
      timestamp: Date.now(),
    };

    // 1. Broadcast via local cross-tab channel
    if (this.broadcastChannel) {
      this.broadcastChannel.postMessage(signal);
    }

    // 2. Transmit via Firebase signaling node
    this.pushFirebaseSignal(signal);
  }

  private pushFirebaseSignal(signal: SignalData) {
    const tenantId = normalizeTenantId(signal.tenantId || this.currentTenantId);
    try {
      const targetSignalsRef = ref(rtdb, `tenants/${tenantId}/signals/${signal.toUserId}`);
      push(targetSignalsRef, signal);
    } catch (e) {
      console.warn('[FirebaseSignaling] Firebase Signal Push Fallback:', e);
      // Fallback session buffer (tenant-namespaced)
      try {
        const key = `bls_signal_${tenantId}_${signal.toUserId}`;
        const existingStr = sessionStorage.getItem(key);
        const existing = safeParseStorageJson<SignalData[]>(existingStr, []);
        existing.push(signal);
        sessionStorage.setItem(key, JSON.stringify(existing));
      } catch {
        /* ignore */
      }
    }
  }

  public onSignal(id: string, handler: SignalHandler) {
    this.signalListeners.set(id, handler);
  }

  public offSignal(id: string) {
    this.signalListeners.delete(id);
  }

  private notifySignal(signal: SignalData) {
    this.signalListeners.forEach((handler) => handler(signal));
  }
}

export const firebaseSignaling = new FirebaseSignalingManager();
