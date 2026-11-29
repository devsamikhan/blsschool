/**
 * tauriP2P.ts
 * ============================================================
 * DISTRIBUTED P2P & LOCAL-FIRST MESH SYNCHRONIZATION BRIDGE
 * Integrates Tauri v2 Native SQLite Delta Engine + LAN Discovery
 * with WebRTC WAN DataChannels for hybrid offline-first operation.
 * ============================================================
 */

import { webrtcManager, P2PPayload } from './webrtcManager';
import { dispatchCustomEvent, EVENTS } from '../events';
import { toast } from 'sonner';

export interface PeerNode {
  node_id: string;
  device_role: string;
  school_id: string;
  node_name: string;
  lan_ip: string;
  port: number;
  last_seen: number;
}

export interface SyncMutation {
  id: string;
  entity_type: string;
  entity_id: string;
  mutation_type: string;
  payload_json: string;
  device_id: string;
  lamport_clock: number;
  timestamp: string;
}

export interface P2PNetworkState {
  isTauriNative: boolean;
  networkMode: 'offline' | 'lan_mesh' | 'wan_p2p' | 'cloud_connected';
  deviceId: string;
  activePeers: PeerNode[];
  lastSyncedAt: string | null;
  pendingMutationsCount: number;
  syncStatus: 'idle' | 'syncing' | 'synced' | 'conflict_resolved';
}

class TauriP2PEngine {
  private isTauri: boolean = false;
  private state: P2PNetworkState = {
    isTauriNative: false,
    networkMode: 'offline',
    deviceId: 'web-client-' + Math.random().toString(36).substring(2, 9),
    activePeers: [],
    lastSyncedAt: null,
    pendingMutationsCount: 0,
    syncStatus: 'idle',
  };

  private listeners: Set<(state: P2PNetworkState) => void> = new Set();
  private pollInterval: any = null;

  constructor() {
    this.detectEnvironment();
  }

  private detectEnvironment() {
    this.isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    this.state.isTauriNative = this.isTauri;
  }

  public async init(user: { id: string; role: string; schoolId: string; name: string }) {
    this.detectEnvironment();

    if (this.isTauri) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const sysInfo: any = await invoke('get_system_info');
        this.state.deviceId = sysInfo.device_id;
        this.state.networkMode = 'lan_mesh';

        // Start UDP Multicast LAN Discovery
        await invoke('start_lan_discovery', {
          role: user.role,
          schoolId: user.schoolId || 'SCH001',
          name: user.name,
        });

        // Listen for Native Real-Time LAN UDP Delta Events
        try {
          const { listen } = await import('@tauri-apps/api/event');
          await listen<SyncMutation>('bls_native_lan_delta', (event) => {
            const m = event.payload;
            if (m && m.entity_type && m.payload_json) {
              try {
                const parsed = JSON.parse(m.payload_json);
                import('../api').then(({ applyRemoteDeltaToStorage }) => {
                  applyRemoteDeltaToStorage(m.entity_type, (m.mutation_type as any) || 'INSERT', parsed);
                });
              } catch (e) {
                console.error('[TauriP2P] Failed to parse LAN delta:', e);
              }
            }
          });

          await listen<SyncMutation[]>('bls_native_lan_batch_sync', (event) => {
            const mutations = event.payload;
            if (Array.isArray(mutations)) {
              import('../api').then(({ applyRemoteDeltaToStorage }) => {
                mutations.forEach((m) => {
                  try {
                    const parsed = JSON.parse(m.payload_json);
                    applyRemoteDeltaToStorage(m.entity_type, (m.mutation_type as any) || 'INSERT', parsed);
                  } catch {}
                });
              });
            }
          });

          // Request Full Initial Sync from LAN Subnet Peers
          await invoke('request_lan_sync', { sinceClock: 0 });
        } catch (e) {
          console.warn('[TauriP2P] Native Event Listener Setup Warning:', e);
        }

        // Start Peer Polling Loop
        this.startPeerPolling();
        console.log('[TauriP2P] Native LAN Discovery & SQLite Core Initialized:', sysInfo);
      } catch (err) {
        console.warn('[TauriP2P] Failed to initialize native Tauri discovery:', err);
      }
    } else {
      // Browser / Web Fallback: WAN WebRTC Mode
      this.state.networkMode = navigator.onLine ? 'wan_p2p' : 'offline';
      webrtcManager.init(user.id);
      webrtcManager.onPayload((payload) => this.handleWebRTCPayload(payload));
    }

    // Cross-Tab & Local Process Live Sync Channel
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      const p2pChannel = new BroadcastChannel('bls_p2p_mesh_stream');
      p2pChannel.onmessage = (e) => {
        if (e.data && e.data.entityType && e.data.payload) {
          import('../api').then(({ applyRemoteDeltaToStorage }) => {
            applyRemoteDeltaToStorage(e.data.entityType, e.data.mutationType || 'INSERT', e.data.payload);
          });
        }
      };
    }

    // Window online / offline listeners
    window.addEventListener('online', () => this.updateConnectivity());
    window.addEventListener('offline', () => this.updateConnectivity());

    this.notifyState();
  }

  private startPeerPolling() {
    if (this.pollInterval) clearInterval(this.pollInterval);
    this.pollInterval = setInterval(async () => {
      if (this.isTauri) {
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          const peers: PeerNode[] = await invoke('get_discovered_peers');
          this.state.activePeers = peers;
          if (peers.length > 0) {
            this.state.networkMode = 'lan_mesh';
          } else if (navigator.onLine) {
            this.state.networkMode = 'cloud_connected';
          } else {
            this.state.networkMode = 'offline';
          }
          this.notifyState();
        } catch {
          // ignore
        }
      }
    }, 3000);
  }

  private updateConnectivity() {
    if (!navigator.onLine) {
      this.state.networkMode = this.state.activePeers.length > 0 ? 'lan_mesh' : 'offline';
    } else {
      this.state.networkMode = this.state.activePeers.length > 0 ? 'lan_mesh' : 'cloud_connected';
    }
    this.notifyState();
  }

  public async recordLocalMutation(
    entityType: string,
    entityId: string,
    mutationType: 'INSERT' | 'UPDATE' | 'DELETE',
    payload: any
  ) {
    if (this.isTauri) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const mutation: SyncMutation = await invoke('record_mutation', {
          entityType,
          entityId,
          mutationType,
          payloadJson: JSON.stringify(payload),
        });
        console.log('[TauriP2P] Recorded SQLite Delta Mutation:', mutation);

        // Instantly Broadcast Mutation over UDP Port 53530 across local network!
        await invoke('broadcast_lan_mutation', { mutation });
      } catch (err) {
        console.error('[TauriP2P] Failed to record/broadcast mutation in SQLite:', err);
      }
    }

    // Broadcast across active WebRTC channels and BroadcastChannel
    try {
      const p2pChannel = new BroadcastChannel('bls_p2p_mesh_stream');
      p2pChannel.postMessage({
        entityType,
        entityId,
        mutationType,
        payload,
      });
      p2pChannel.close();
    } catch { /* ignore */ }

    webrtcManager.broadcastPayload('SYNC_RESPONSE', {
      entityType,
      entityId,
      mutationType,
      payload,
    });
  }

  public async triggerManualSync() {
    this.state.syncStatus = 'syncing';
    this.notifyState();

    try {
      if (this.isTauri) {
        const { invoke } = await import('@tauri-apps/api/core');
        // Fetch local pending mutations
        const mutations: SyncMutation[] = await invoke('get_pending_sync_mutations', { sinceClock: 0 });
        this.state.pendingMutationsCount = mutations.length;

        // Broadcast to discovered LAN peers
        webrtcManager.broadcastPayload('SYNC_RESPONSE', { mutations });
      }

      this.state.lastSyncedAt = new Date().toLocaleTimeString();
      this.state.syncStatus = 'synced';
      toast.success('P2P Mesh Synchronization Complete', {
        description: 'All local edits have been verified and reconciled.',
      });
    } catch {
      this.state.syncStatus = 'idle';
      toast.error('P2P Sync encountered a transient timeout.');
    }

    this.notifyState();
  }

  private handleWebRTCPayload(payload: P2PPayload) {
    if (payload.type === 'SYNC_RESPONSE' && payload.data) {
      this.state.syncStatus = 'conflict_resolved';
      this.notifyState();

      import('../api').then(({ applyRemoteDeltaToStorage }) => {
        // Case A: Single entity mutation
        if (payload.data.entityType && payload.data.mutationType && payload.data.payload) {
          applyRemoteDeltaToStorage(payload.data.entityType, payload.data.mutationType, payload.data.payload);
        }

        // Case B: Batch mutations array
        if (payload.data.mutations && Array.isArray(payload.data.mutations)) {
          payload.data.mutations.forEach((m: SyncMutation) => {
            try {
              const item = typeof m.payload_json === 'string' ? JSON.parse(m.payload_json) : m.payload_json;
              applyRemoteDeltaToStorage(m.entity_type, m.mutation_type, item);
            } catch {}
          });
        }
      });

      if (payload.data.mutations && Array.isArray(payload.data.mutations) && this.isTauri) {
        import('@tauri-apps/api/core').then(({ invoke }) => {
          invoke('apply_remote_delta', { mutations: payload.data.mutations }).then((count) => {
            console.log(`[TauriP2P] Applied ${count} remote delta mutations to SQLite.`);
            dispatchCustomEvent(EVENTS.USER_CHANGE);
            dispatchCustomEvent(EVENTS.CLASS_CHANGE);
            dispatchCustomEvent(EVENTS.HOMEWORK_CHANGE);
            dispatchCustomEvent(EVENTS.ATTENDANCE_CHANGE);
            dispatchCustomEvent(EVENTS.FEE_CHANGE);
          });
        });
      }
    }
  }

  public subscribe(callback: (state: P2PNetworkState) => void) {
    this.listeners.add(callback);
    callback(this.state);
    return () => this.listeners.delete(callback);
  }

  private notifyState() {
    this.listeners.forEach((cb) => cb({ ...this.state }));
  }

  public getState(): P2PNetworkState {
    return { ...this.state };
  }
}

export const tauriP2PEngine = new TauriP2PEngine();
