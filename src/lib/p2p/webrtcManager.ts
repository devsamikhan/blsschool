/**
 * webrtcManager.ts
 * ============================================================
 * WEBRTC PEER-TO-PEER DATA CHANNEL ENGINE
 * Direct data transmission between users using WebRTC RTCDataChannel.
 * No central server payload dependency.
 * ============================================================
 */

import { firebaseSignaling, SignalData } from './firebaseSignaling';

export interface P2PPayload {
  type: 'HOMEWORK_CREATE' | 'SUBMISSION_CREATE' | 'SUBMISSION_UPDATE' | 'ATTENDANCE_MARK' | 'ANNOUNCEMENT_BROADCAST' | 'SYNC_REQUEST' | 'SYNC_RESPONSE';
  senderId: string;
  data: any;
  timestamp: number;
}

export type PayloadHandler = (payload: P2PPayload) => void;

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

class WebRTCManager {
  private currentUserId: string | null = null;
  private peerConnections: Map<string, RTCPeerConnection> = new Map();
  private dataChannels: Map<string, RTCDataChannel> = new Map();
  private payloadListeners: Set<PayloadHandler> = new Set();

  public init(userId: string) {
    this.currentUserId = userId;
    firebaseSignaling.init(userId);

    firebaseSignaling.onSignal('webrtc_manager', (signal) => {
      this.handleIncomingSignal(signal);
    });

    console.log(`[WebRTCManager] P2P Engine Ready for user ${userId}`);
  }

  public async connectToPeer(targetUserId: string): Promise<RTCDataChannel> {
    if (!this.currentUserId) throw new Error('WebRTCManager not initialized');
    if (this.dataChannels.has(targetUserId)) {
      return this.dataChannels.get(targetUserId)!;
    }

    const pc = new RTCPeerConnection(ICE_SERVERS);
    this.peerConnections.set(targetUserId, pc);

    const channel = pc.createDataChannel('bls_school_data');
    this.setupDataChannel(targetUserId, channel);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        firebaseSignaling.sendSignal(targetUserId, 'candidate', event.candidate);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    firebaseSignaling.sendSignal(targetUserId, 'offer', offer);
    return channel;
  }

  private async handleIncomingSignal(signal: SignalData) {
    const { fromUserId, type, payload } = signal;

    if (type === 'offer') {
      const pc = new RTCPeerConnection(ICE_SERVERS);
      this.peerConnections.set(fromUserId, pc);

      pc.ondatachannel = (event) => {
        this.setupDataChannel(fromUserId, event.channel);
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          firebaseSignaling.sendSignal(fromUserId, 'candidate', event.candidate);
        }
      };

      await pc.setRemoteDescription(new RTCSessionDescription(payload));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      firebaseSignaling.sendSignal(fromUserId, 'answer', answer);

    } else if (type === 'answer') {
      const pc = this.peerConnections.get(fromUserId);
      if (pc) {
        await pc.setRemoteDescription(new RTCSessionDescription(payload));
      }

    } else if (type === 'candidate') {
      const pc = this.peerConnections.get(fromUserId);
      if (pc && payload) {
        await pc.addIceCandidate(new RTCIceCandidate(payload));
      }
    }
  }

  private setupDataChannel(peerId: string, channel: RTCDataChannel) {
    channel.onopen = () => {
      console.log(`[WebRTCManager] Data Channel OPEN with peer: ${peerId}`);
      this.dataChannels.set(peerId, channel);
    };

    channel.onclose = () => {
      console.log(`[WebRTCManager] Data Channel CLOSED with peer: ${peerId}`);
      this.dataChannels.delete(peerId);
    };

    channel.onmessage = (event) => {
      try {
        const payload: P2PPayload = JSON.parse(event.data);
        console.log(`[WebRTCManager] Received P2P Payload (${payload.type}) from ${peerId}`);
        this.notifyPayload(payload);
      } catch (e) {
        console.warn('[WebRTCManager] Payload parse error:', e);
      }
    };
  }

  public broadcastPayload(type: P2PPayload['type'], data: any) {
    if (!this.currentUserId) return;

    const payload: P2PPayload = {
      type,
      senderId: this.currentUserId,
      data,
      timestamp: Date.now(),
    };

    const messageStr = JSON.stringify(payload);
    let sentCount = 0;

    this.dataChannels.forEach((channel, peerId) => {
      if (channel.readyState === 'open') {
        channel.send(messageStr);
        sentCount++;
      }
    });

    // Also trigger local event bus for smooth multi-tab sync
    window.dispatchEvent(new CustomEvent('bls_p2p_local_broadcast', { detail: payload }));
    console.log(`[WebRTCManager] Broadcasted ${type} to ${sentCount} open P2P peers.`);
  }

  public onPayload(handler: PayloadHandler) {
    this.payloadListeners.add(handler);
  }

  public offPayload(handler: PayloadHandler) {
    this.payloadListeners.delete(handler);
  }

  private notifyPayload(payload: P2PPayload) {
    this.payloadListeners.forEach((handler) => handler(payload));
  }
}

export const webrtcManager = new WebRTCManager();
