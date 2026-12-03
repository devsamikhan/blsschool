/**
 * Realtime WebSocket Signaling Service for Local-First School Communication.
 * Handles auto-reconnect, JWT authentication, ping/pong heartbeats, message routing,
 * and automatic IndexedDB persistence.
 */

import { localChatDb, LocalMessage } from './localChatDb';
import { safeParseJson } from '../lib/p2p/webrtcManager';
import { sanitizeMessageText, isValidAudioDataUri, isValidImageDataUri } from '../lib/messengerEngine';

export interface SignalMessage {
  type: 'auth' | 'ping' | 'pong' | 'presence_update' | 'relay' | 'ack_delivery';
  token?: string;
  user_id?: string;
  status?: string;
  id?: string;
  sender_id?: string;
  recipient_id?: string;
  payload?: unknown;
  timestamp?: string;
  message_id?: string;
}

type MessageCallback = (msg: SignalMessage) => void;
type PresenceCallback = (userId: string, status: string) => void;

const ALLOWED_SIGNAL_TYPES = new Set<SignalMessage['type']>([
  'auth',
  'ping',
  'pong',
  'presence_update',
  'relay',
  'ack_delivery',
]);

const AUTH_CLOSE_CODES = new Set([4001, 1008]);
const HEARTBEAT_INTERVAL_MS = 15000;
const PONG_TIMEOUT_MS = 10000;

class WebSocketService {
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private currentUserId: string | null = null;
  private messageListeners: Set<MessageCallback> = new Set();
  private presenceListeners: Set<PresenceCallback> = new Set();
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private maxReconnectDelay = 30000;
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private pongTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  public isConnected = false;

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private resolveWsUrl(): string {
    const envUrl = import.meta.env.VITE_WS_URL;
    if (envUrl && typeof envUrl === 'string' && envUrl.trim()) {
      return envUrl.trim();
    }
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.hostname;
    return `${protocol}//${host}/ws`;
  }

  public connect(token: string, userId?: string) {
    if (!token || typeof token !== 'string') return;
    this.clearReconnectTimer();
    this.token = token;
    if (userId) {
      this.currentUserId = userId;
    }

    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }

    const wsUrl = this.resolveWsUrl();
    console.log('[WS] Connecting to signaling server:', wsUrl);

    try {
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        console.log('[WS] Signaling WebSocket Connected');
        this.isConnected = true;
        this.reconnectAttempts = 0;
        if (this.token) {
          this.send({ type: 'auth', token: this.token });
        }
        this.startHeartbeat();
      };

      this.ws.onmessage = async (event) => {
        const data = safeParseJson<SignalMessage>(event.data);
        if (!data || typeof data !== 'object' || !ALLOWED_SIGNAL_TYPES.has(data.type)) {
          console.warn('[WS] Rejected invalid or malformed WebSocket frame');
          return;
        }
        try {
          await this.handleIncomingSignal(data);
        } catch (err) {
          console.error('[WS] Failed to handle frame:', err);
        }
      };

      this.ws.onclose = (event) => {
        console.warn('[WS] Signaling connection closed', event.code);
        this.isConnected = false;
        this.stopHeartbeat();
        if (AUTH_CLOSE_CODES.has(event.code)) {
          console.warn('[WS] Authentication rejected by signaling server; stopping reconnects.');
          this.token = null;
          return;
        }
        this.scheduleReconnect();
      };

      this.ws.onerror = (err) => {
        console.error('[WS] Connection error:', err);
        this.ws?.close();
      };
    } catch (err) {
      console.error('[WS] Initialization failed:', err);
      this.scheduleReconnect();
    }
  }

  private clearPongTimeout() {
    if (this.pongTimeout) {
      clearTimeout(this.pongTimeout);
      this.pongTimeout = null;
    }
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.pingInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.send({ type: 'ping' });
        this.clearPongTimeout();
        this.pongTimeout = setTimeout(() => {
          console.warn('[WS] Pong timeout exceeded; closing stale socket.');
          this.ws?.close();
        }, PONG_TIMEOUT_MS);
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    this.clearPongTimeout();
  }

  private scheduleReconnect() {
    if (!this.token) return;
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.warn('[WS] Max reconnect attempts reached; giving up.');
      return;
    }
    this.clearReconnectTimer();
    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), this.maxReconnectDelay);
    console.log(`[WS] Reconnecting in ${delay}ms (Attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.token) this.connect(this.token, this.currentUserId || undefined);
    }, delay);
  }

  private async handleIncomingSignal(msg: SignalMessage) {
    if (msg.type === 'pong') {
      this.clearPongTimeout();
      return;
    }

    if (msg.type === 'presence_update' && msg.user_id && msg.status) {
      this.presenceListeners.forEach(cb => cb(msg.user_id!, msg.status!));
    }

    if (msg.type === 'relay') {
      if (!msg.id || !msg.sender_id || !msg.recipient_id || typeof msg.recipient_id !== 'string' || !msg.recipient_id.trim()) {
        console.warn('[WS] Rejected relay frame missing sender_id or recipient_id');
        return;
      }
      if (this.currentUserId && msg.recipient_id !== this.currentUserId) {
        console.warn('[WS] Rejected relay frame addressed to another recipient_id');
        return;
      }

      const payloadObj = typeof msg.payload === 'object' && msg.payload !== null
        ? (msg.payload as Record<string, unknown>)
        : null;
      const rawText = typeof msg.payload === 'string'
        ? msg.payload
        : (typeof payloadObj?.text === 'string' ? payloadObj.text : '[Encrypted Packet]');
      const safeContent = sanitizeMessageText(rawText) || '[Message]';

      const rawMediaUrl = typeof payloadObj?.media_url === 'string' ? payloadObj.media_url : undefined;
      const rawMediaType = typeof payloadObj?.media_type === 'string' ? payloadObj.media_type : undefined;
      const isSafeMedia =
        (rawMediaType === 'audio' && isValidAudioDataUri(rawMediaUrl)) ||
        (rawMediaType === 'image' && isValidImageDataUri(rawMediaUrl));

      const localMsg: LocalMessage = {
        id: msg.id,
        conversation_id: msg.sender_id,
        sender_id: msg.sender_id,
        recipient_id: msg.recipient_id,
        content: safeContent,
        timestamp: msg.timestamp || new Date().toISOString(),
        status: 'delivered',
        is_mine: false,
        ...(isSafeMedia ? { media_url: rawMediaUrl, media_type: rawMediaType } : {}),
      };
      await localChatDb.saveMessage(localMsg);
    }

    if (msg.type === 'ack_delivery' && msg.message_id && msg.status) {
      await localChatDb.updateMessageStatus(
        msg.message_id,
        msg.status === 'delivered' ? 'delivered' : 'sent'
      );
    }

    this.messageListeners.forEach(cb => cb(msg));
  }

  public send(msg: SignalMessage) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    console.warn('[WS] Message queued / ws offline');
    return false;
  }

  public async relayPayload(recipientId: string, payload: unknown, senderId: string) {
    if (!recipientId || typeof recipientId !== 'string' || !recipientId.trim()) {
      throw new Error('recipient_id is required for relayPayload');
    }
    if (!senderId || typeof senderId !== 'string' || !senderId.trim()) {
      throw new Error('sender_id is required for relayPayload');
    }

    const messageId = `msg_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    const timestamp = new Date().toISOString();

    const payloadObj = typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)
      : null;
    const rawText = typeof payload === 'string'
      ? payload
      : (typeof payloadObj?.text === 'string' ? payloadObj.text : '[Encrypted Payload]');
    const safeContent = sanitizeMessageText(rawText) || '[Encrypted Payload]';

    const mediaUrl = typeof payloadObj?.media_url === 'string' ? payloadObj.media_url : undefined;
    const mediaType = typeof payloadObj?.media_type === 'string' ? payloadObj.media_type : undefined;

    const localMsg: LocalMessage = {
      id: messageId,
      conversation_id: recipientId,
      sender_id: senderId,
      recipient_id: recipientId,
      content: safeContent,
      timestamp,
      status: 'sending',
      is_mine: true,
      ...(mediaUrl && ((mediaType === 'audio' && isValidAudioDataUri(mediaUrl)) || (mediaType === 'image' && isValidImageDataUri(mediaUrl)))
        ? { media_url: mediaUrl, media_type: mediaType }
        : {}),
    };

    await localChatDb.saveMessage(localMsg);

    const frame: SignalMessage = {
      type: 'relay',
      id: messageId,
      sender_id: senderId,
      recipient_id: recipientId,
      payload,
      timestamp
    };

    const sent = this.send(frame);
    if (sent) {
      await localChatDb.updateMessageStatus(messageId, 'sent');
    }

    return { success: sent, messageId };
  }

  public subscribeMessages(cb: MessageCallback) {
    this.messageListeners.add(cb);
    return () => this.messageListeners.delete(cb);
  }

  public subscribePresence(cb: PresenceCallback) {
    this.presenceListeners.add(cb);
    return () => this.presenceListeners.delete(cb);
  }

  public disconnect() {
    this.token = null;
    this.currentUserId = null;
    this.clearReconnectTimer();
    this.stopHeartbeat();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.isConnected = false;
  }
}

export const wsService = new WebSocketService();
