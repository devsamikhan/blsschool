/**
 * firebaseSignaling.ts
 * ============================================================
 * FIREBASE USER CONNECTIVITY & WEBRTC SIGNALING
 * Used STRICTLY for connecting users (peer discovery, SDP offers/answers,
 * and ICE candidate exchange). No application payload is stored in Firebase.
 * ============================================================
 */

import { rtdb, ref, push, onChildAdded, remove, set, onDisconnect } from './firebaseConfig';

export interface SignalData {
  fromUserId: string;
  toUserId: string;
  type: 'offer' | 'answer' | 'candidate';
  payload: any;
  timestamp: number;
}

export type SignalHandler = (signal: SignalData) => void;

class FirebaseSignalingManager {
  private currentUserId: string | null = null;
  private signalListeners: Map<string, SignalHandler> = new Map();
  private broadcastChannel: BroadcastChannel | null = null;

  constructor() {
    // Cross-tab fallback signaling mechanism
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      this.broadcastChannel = new BroadcastChannel('bls_p2p_signaling');
      this.broadcastChannel.onmessage = (event) => {
        const signal: SignalData = event.data;
        if (signal && signal.toUserId === this.currentUserId) {
          this.notifySignal(signal);
        }
      };
    }
  }

  public init(userId: string) {
    if (this.currentUserId === userId) return;
    this.currentUserId = userId;
    console.log(`[FirebaseSignaling] Connected to Firebase RTDB for User: ${userId}`);

    this.registerOnlinePresence(userId);
    this.listenToFirebaseSignals(userId);
  }

  private registerOnlinePresence(userId: string) {
    try {
      const presenceRef = ref(rtdb, `presence/${userId}`);
      set(presenceRef, {
        userId,
        online: true,
        lastSeen: Date.now()
      });
      onDisconnect(presenceRef).remove();

      // Local fallback active peers list
      const activePeers = this.getOnlinePeers();
      if (!activePeers.includes(userId)) {
        activePeers.push(userId);
        localStorage.setItem('bls_active_peers', JSON.stringify(activePeers));
      }
    } catch (e) {
      console.warn('[FirebaseSignaling] Firebase Presence Warning:', e);
    }
  }

  private listenToFirebaseSignals(userId: string) {
    try {
      const userSignalsRef = ref(rtdb, `signals/${userId}`);
      onChildAdded(userSignalsRef, (snapshot) => {
        const signal: SignalData = snapshot.val();
        if (signal) {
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

  public getOnlinePeers(): string[] {
    try {
      const raw = localStorage.getItem('bls_active_peers');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  public sendSignal(toUserId: string, type: 'offer' | 'answer' | 'candidate', payload: any) {
    if (!this.currentUserId) return;

    const signal: SignalData = {
      fromUserId: this.currentUserId,
      toUserId,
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
    try {
      const targetSignalsRef = ref(rtdb, `signals/${signal.toUserId}`);
      push(targetSignalsRef, signal);
    } catch (e) {
      console.warn('[FirebaseSignaling] Firebase Signal Push Fallback:', e);
      // Fallback session buffer
      try {
        const key = `bls_signal_${signal.toUserId}`;
        const existingStr = sessionStorage.getItem(key);
        const existing: SignalData[] = existingStr ? JSON.parse(existingStr) : [];
        existing.push(signal);
        sessionStorage.setItem(key, JSON.stringify(existing));
      } catch {}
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
