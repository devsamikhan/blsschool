/**
 * webrtcManager.ts
 * ============================================================
 * WEBRTC PEER-TO-PEER DATA CHANNEL ENGINE
 * Direct data transmission between users using WebRTC RTCDataChannel.
 * No central server payload dependency.
 * ============================================================
 */

import { firebaseSignaling, SignalData } from './firebaseSignaling';
import { getActiveTenantId, normalizeTenantId } from '../saas/tenantManager';

export interface P2PPayload {
  type: 'HOMEWORK_CREATE' | 'SUBMISSION_CREATE' | 'SUBMISSION_UPDATE' | 'ATTENDANCE_MARK' | 'ANNOUNCEMENT_BROADCAST' | 'SYNC_REQUEST' | 'SYNC_RESPONSE';
  senderId: string;
  tenantId?: string;
  data: unknown;
  timestamp: number;
}

export type PayloadHandler = (payload: P2PPayload) => void;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeParsedValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitizeParsedValue);
  }
  if (value !== null && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      clean[k] = sanitizeParsedValue(v);
    }
    return clean;
  }
  return value;
}

export function safeParseJson<T = unknown>(raw: string): T | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw, (key, value) => {
      if (DANGEROUS_KEYS.has(key)) return undefined;
      return value;
    });
    return sanitizeParsedValue(parsed) as T;
  } catch {
    return null;
  }
}

export const ALLOWED_ENTITY_TYPES = new Set<string>([
  'users', 'user',
  'classes', 'class',
  'homework', 'homeworks',
  'submissions', 'submission',
  'attendance', 'attendance_records', 'attendanceRecords',
  'feeRecords', 'fee', 'fees', 'fee_records',
  'expenses', 'expense', 'ledger',
  'announcements', 'announcement',
  'teacherClasses', 'teacher_class', 'teacherClass',
  'examResults', 'exam_result', 'examResult', 'grade_records', 'gradeRecords',
  'news', 'news_items', 'newsItems',
  'inventory', 'inventory_items', 'inventoryItems',
  'admissions', 'admission',
  'contactInquiries', 'contact_inquiry', 'contact_inquiries', 'inquiries',
  'dailyClosings', 'daily_closing', 'daily_closings',
  'activityLogs', 'activity_log', 'activity_logs',
  'parentNotifications', 'parent_notification', 'parent_notifications', 'parentNotification',
  'messages',
]);

export const ALLOWED_MUTATION_TYPES = new Set<string>(['INSERT', 'UPDATE', 'DELETE']);

export function isValidEntityType(entityType: unknown): entityType is string {
  return typeof entityType === 'string' && ALLOWED_ENTITY_TYPES.has(entityType);
}

export function isValidMutationType(mutationType: unknown): mutationType is 'INSERT' | 'UPDATE' | 'DELETE' {
  return typeof mutationType === 'string' && ALLOWED_MUTATION_TYPES.has(mutationType);
}

const ALLOWED_P2P_PAYLOAD_TYPES = new Set<P2PPayload['type']>([
  'HOMEWORK_CREATE',
  'SUBMISSION_CREATE',
  'SUBMISSION_UPDATE',
  'ATTENDANCE_MARK',
  'ANNOUNCEMENT_BROADCAST',
  'SYNC_REQUEST',
  'SYNC_RESPONSE',
]);

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

class WebRTCManager {
  private currentUserId: string | null = null;
  private currentTenantId: string = getActiveTenantId();
  private peerConnections: Map<string, RTCPeerConnection> = new Map();
  private dataChannels: Map<string, RTCDataChannel> = new Map();
  private payloadListeners: Set<PayloadHandler> = new Set();

  public init(userId: string, tenantId: string = getActiveTenantId()) {
    const resolvedTenantId = normalizeTenantId(tenantId || getActiveTenantId());
    if (
      (this.currentUserId && this.currentUserId !== userId) ||
      this.currentTenantId !== resolvedTenantId
    ) {
      this.peerConnections.forEach((pc) => {
        try { pc.close(); } catch { /* ignore */ }
      });
      this.peerConnections.clear();
      this.dataChannels.clear();
    }

    this.currentUserId = userId;
    this.currentTenantId = resolvedTenantId;
    firebaseSignaling.init(userId, resolvedTenantId);

    firebaseSignaling.onSignal('webrtc_manager', (signal) => {
      this.handleIncomingSignal(signal);
    });

    console.log(`[WebRTCManager] P2P Engine Ready for user ${userId} (Tenant: ${resolvedTenantId})`);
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
    if (!signal || !signal.fromUserId || signal.toUserId !== this.currentUserId) return;
    if (signal.tenantId && normalizeTenantId(signal.tenantId) !== this.currentTenantId) {
      console.warn(`[WebRTCManager] Rejected cross-tenant signal from ${signal.fromUserId} (${signal.tenantId})`);
      return;
    }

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

      await pc.setRemoteDescription(new RTCSessionDescription(payload as RTCSessionDescriptionInit));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      firebaseSignaling.sendSignal(fromUserId, 'answer', answer);

    } else if (type === 'answer') {
      const pc = this.peerConnections.get(fromUserId);
      if (pc) {
        await pc.setRemoteDescription(new RTCSessionDescription(payload as RTCSessionDescriptionInit));
      }

    } else if (type === 'candidate') {
      const pc = this.peerConnections.get(fromUserId);
      if (pc && payload) {
        await pc.addIceCandidate(new RTCIceCandidate(payload as RTCIceCandidateInit));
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
        const payload = safeParseJson<P2PPayload>(event.data);
        if (!payload || typeof payload !== 'object') {
          console.warn('[WebRTCManager] Rejected malformed P2P payload');
          return;
        }
        if (!ALLOWED_P2P_PAYLOAD_TYPES.has(payload.type)) {
          console.warn('[WebRTCManager] Rejected disallowed P2P payload type:', payload.type);
          return;
        }
        if (payload.senderId !== peerId) {
          console.warn(`[WebRTCManager] Spoofed senderId rejected: expected ${peerId}, got ${payload.senderId}`);
          return;
        }
        if (payload.tenantId && normalizeTenantId(payload.tenantId) !== this.currentTenantId) {
          console.warn(`[WebRTCManager] Rejected cross-tenant P2P payload from ${peerId} (${payload.tenantId})`);
          return;
        }
        const dataObj = payload.data && typeof payload.data === 'object'
          ? (payload.data as Record<string, unknown>)
          : null;
        if (typeof dataObj?.tenantId === 'string' && normalizeTenantId(dataObj.tenantId) !== this.currentTenantId) {
          console.warn(`[WebRTCManager] Rejected cross-tenant P2P data from ${peerId} (${dataObj.tenantId})`);
          return;
        }

        console.log(`[WebRTCManager] Received P2P Payload (${payload.type}) from ${peerId}`);
        this.notifyPayload(payload);
      } catch (e) {
        console.warn('[WebRTCManager] Payload parse error:', e);
      }
    };
  }

  public broadcastPayload(type: P2PPayload['type'], data: unknown) {
    if (!this.currentUserId) return;

    const payload: P2PPayload = {
      type,
      senderId: this.currentUserId,
      tenantId: this.currentTenantId,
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
