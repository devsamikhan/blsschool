/**
 * Realtime WebSocket Signaling Service for Local-First School Communication.
 * Handles auto-reconnect, JWT authentication, ping/pong heartbeats, message routing,
 * and automatic IndexedDB persistence.
 */

import { localChatDb, LocalMessage } from './localChatDb';

export interface SignalMessage {
  type: 'ping' | 'pong' | 'presence_update' | 'relay' | 'ack_delivery';
  user_id?: string;
  status?: string;
  id?: string;
  sender_id?: string;
  recipient_id?: string;
  payload?: any;
  timestamp?: string;
  message_id?: string;
}

type MessageCallback = (msg: SignalMessage) => void;
type PresenceCallback = (userId: string, status: string) => void;

class WebSocketService {
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private messageListeners: Set<MessageCallback> = new Set();
  private presenceListeners: Set<PresenceCallback> = new Set();
  private reconnectAttempts = 0;
  private maxReconnectDelay = 30000;
  private pingInterval: any = null;
  public isConnected = false;

  public connect(token: string) {
    this.token = token;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const host = window.location.hostname;
    const port = '3001';
    const wsUrl = `${protocol}//${host}:${port}/ws?token=${encodeURIComponent(token)}`;

    console.log('[WS] Connecting to signaling server:', wsUrl);

    try {
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        console.log('[WS] Signaling WebSocket Connected');
        this.isConnected = true;
        this.reconnectAttempts = 0;
        this.startHeartbeat();
      };

      this.ws.onmessage = async (event) => {
        try {
          const data: SignalMessage = JSON.parse(event.data);
          await this.handleIncomingSignal(data);
        } catch (err) {
          console.error('[WS] Failed to parse frame:', err);
        }
      };

      this.ws.onclose = () => {
        console.warn('[WS] Signaling connection closed');
        this.isConnected = false;
        this.stopHeartbeat();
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

  private startHeartbeat() {
    this.stopHeartbeat();
    this.pingInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.send({ type: 'ping' });
      }
    }, 15000);
  }

  private stopHeartbeat() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  private scheduleReconnect() {
    if (!this.token) return;
    this.reconnectAttempts++;
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), this.maxReconnectDelay);
    console.log(`[WS] Reconnecting in ${delay}ms (Attempt ${this.reconnectAttempts})`);
    setTimeout(() => {
      if (this.token) this.connect(this.token);
    }, delay);
  }

  private async handleIncomingSignal(msg: SignalMessage) {
    if (msg.type === 'presence_update' && msg.user_id && msg.status) {
      this.presenceListeners.forEach(cb => cb(msg.user_id!, msg.status!));
    }

    if (msg.type === 'relay' && msg.id && msg.sender_id && msg.recipient_id) {
      const localMsg: LocalMessage = {
        id: msg.id,
        conversation_id: msg.sender_id,
        sender_id: msg.sender_id,
        recipient_id: msg.recipient_id,
        content: typeof msg.payload === 'string' ? msg.payload : (msg.payload?.text || '[Encrypted Packet]'),
        timestamp: msg.timestamp || new Date().toISOString(),
        status: 'delivered',
        is_mine: false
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

  public async relayPayload(recipientId: string, payload: any, senderId: string) {
    const messageId = `msg_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    const timestamp = new Date().toISOString();

    const localMsg: LocalMessage = {
      id: messageId,
      conversation_id: recipientId,
      sender_id: senderId,
      recipient_id: recipientId,
      content: typeof payload === 'string' ? payload : (payload?.text || '[Encrypted Payload]'),
      timestamp,
      status: 'sending',
      is_mine: true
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
    this.stopHeartbeat();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.isConnected = false;
  }
}

export const wsService = new WebSocketService();
