import { io, Socket } from 'socket.io-client';
import { dispatchCustomEvent, EVENTS } from './events';
import { toast } from 'sonner';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3001';
const LOCAL_WS_ENABLED = import.meta.env.VITE_ENABLE_LOCAL_API === 'true';

// 1. Optional Legacy Socket.IO Client (disabled when Supabase Realtime is active)
export const socket: Socket = io(API_BASE, {
  reconnectionAttempts: 3,
  reconnectionDelay: 2000,
  autoConnect: LOCAL_WS_ENABLED,
  transports: ['websocket', 'polling'],
});

socket.on('connect', () => {
  console.log('[Real-time] Connected to institutional data sync channel.');
  dispatchCustomEvent('socket-connected');
});

socket.on('disconnect', () => {
  console.log('[Real-time] Disconnected from sync channel.');
  dispatchCustomEvent('socket-disconnected');
});

// Real-time Socket.IO Event Bridge
socket.on('data-updated', (payload: { resource: string; action: string }) => {
  handleDataUpdated(payload);
});

// 2. Native WebSocket Relay Connection (for direct Rust Axum WS)
class RustWsRelay {
  private ws: WebSocket | null = null;
  private reconnectTimeout: any = null;

  connect() {
    try {
      const token = localStorage.getItem('bls_session') || '';
      const wsUrl = API_BASE.replace(/^http/, 'ws') + `/ws?token=${encodeURIComponent(token)}`;
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        console.log('[Rust WS] Connected to backend WebSocket relay.');
      };

      this.ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'data_updated' && data.resource) {
            handleDataUpdated({ resource: data.resource, action: data.action || 'sync' });
          }
        } catch {
          // ignore heartbeat / ping frames
        }
      };

      this.ws.onclose = () => {
        this.reconnectTimeout = setTimeout(() => this.connect(), 3000);
      };

      this.ws.onerror = () => {
        this.ws?.close();
      };
    } catch {
      // offline fallback
    }
  }

  disconnect() {
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.ws?.close();
  }
}

export const wsRelay = new RustWsRelay();
if (typeof window !== 'undefined' && LOCAL_WS_ENABLED) {
  wsRelay.connect();
}

function handleDataUpdated(payload: { resource: string; action: string }) {
  const { resource, action } = payload;
  console.log(`[Real-time] Server Push: ${resource} ${action}`);

  const eventMap: Record<string, string> = {
    users: EVENTS.USER_CHANGE,
    classes: EVENTS.CLASS_CHANGE,
    homework: EVENTS.HOMEWORK_CHANGE,
    submissions: EVENTS.SUBMISSION_CHANGE,
    feeRecords: EVENTS.FEE_CHANGE,
    expenses: EVENTS.EXPENSE_CHANGE,
    announcements: EVENTS.ANNOUNCEMENT_CHANGE,
    attendance: EVENTS.ATTENDANCE_CHANGE,
    admissions: EVENTS.ADMISSION_CHANGE,
    contactInquiries: EVENTS.INQUIRY_CHANGE,
    news: EVENTS.NEWS_CHANGE,
    inventory: EVENTS.INVENTORY_CHANGE,
    teacherClasses: EVENTS.CLASS_CHANGE,
    diaries: EVENTS.HOMEWORK_CHANGE,
  };

  const eventToFire = eventMap[resource];
  if (eventToFire) {
    console.log(`[Real-time] Orchestrating local sync for ${eventToFire}`);
    dispatchCustomEvent(eventToFire);
  }
}
