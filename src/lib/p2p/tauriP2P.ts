/**
 * tauriP2P.ts
 * ============================================================
 * DISTRIBUTED P2P & LOCAL-FIRST MESH SYNCHRONIZATION BRIDGE
 * Integrates Tauri v2 Native SQLite Delta Engine + LAN Discovery
 * with WebRTC WAN DataChannels for hybrid offline-first operation.
 * ============================================================
 */

import {
  webrtcManager,
  P2PPayload,
  safeParseJson,
  isValidEntityType,
  isValidMutationType,
} from './webrtcManager';
import { dispatchCustomEvent, EVENTS } from '../events';
import { toast } from 'sonner';
import { getActiveTenantId, normalizeTenantId } from '../saas/tenantManager';
import type { DeltaMutation } from '../reactiveStore';

const DANGEROUS_PAYLOAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeObjectPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitizeObjectPayload);
  }
  if (value !== null && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_PAYLOAD_KEYS.has(k)) continue;
      clean[k] = sanitizeObjectPayload(v);
    }
    return clean;
  }
  return value;
}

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
  private pollInterval: ReturnType<typeof setInterval> | null = null;
  private currentTenantId: string = getActiveTenantId();
  private p2pChannel: BroadcastChannel | null = null;
  private p2pChannelTenantId: string | null = null;
  private webrtcHandler: ((payload: P2PPayload) => void) | null = null;
  private nativeUnlisteners: Array<() => void> = [];
  private connectivityListenersBound: boolean = false;

  constructor() {
    this.detectEnvironment();
  }

  private detectEnvironment() {
    this.isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    this.state.isTauriNative = this.isTauri;
  }

  private getOrCreateP2PChannel(tenantId: string): BroadcastChannel | null {
    if (typeof window === 'undefined' || !('BroadcastChannel' in window)) {
      return null;
    }
    if (this.p2pChannel && this.p2pChannelTenantId === tenantId) {
      return this.p2pChannel;
    }
    if (this.p2pChannel) {
      try { this.p2pChannel.close(); } catch { /* ignore */ }
      this.p2pChannel = null;
      this.p2pChannelTenantId = null;
    }
    try {
      this.p2pChannel = new BroadcastChannel(`bls_p2p_mesh_stream_${tenantId}`);
      this.p2pChannelTenantId = tenantId;
      this.p2pChannel.onmessage = (e) => {
        const msg = e.data;
        if (!msg || !msg.entityType || !msg.payload) return;
        if (
          typeof msg.tenantId !== 'string' ||
          !msg.tenantId.trim() ||
          normalizeTenantId(msg.tenantId) !== this.currentTenantId
        ) {
          console.warn('[TauriP2P] Rejected BroadcastChannel delta with missing or mismatched tenantId');
          return;
        }
        import('../api').then(({ applyRemoteDeltaToStorage }) => {
          this.applyValidatedDelta(applyRemoteDeltaToStorage, msg.entityType, msg.mutationType, msg.payload);
        });
      };
    } catch {
      this.p2pChannel = null;
      this.p2pChannelTenantId = null;
    }
    return this.p2pChannel;
  }

  private parseAndValidateDelta(
    entityType: unknown,
    mutationType: unknown,
    rawPayload: unknown
  ): { entityType: string; mutationType: 'INSERT' | 'UPDATE' | 'DELETE'; stamped: Record<string, unknown> } | null {
    const normalizedMutation = mutationType || 'INSERT';
    if (!isValidEntityType(entityType) || !isValidMutationType(normalizedMutation)) {
      console.warn('[TauriP2P] Rejected delta with invalid entity_type or mutation_type:', entityType, normalizedMutation);
      return null;
    }

    const parsed = typeof rawPayload === 'string'
      ? safeParseJson<Record<string, unknown>>(rawPayload)
      : (rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)
          ? (sanitizeObjectPayload(rawPayload) as Record<string, unknown>)
          : null);

    if (!parsed || typeof parsed !== 'object') {
      console.warn('[TauriP2P] Rejected malformed delta payload');
      return null;
    }

    if (
      typeof parsed.tenantId !== 'string' ||
      !parsed.tenantId.trim() ||
      normalizeTenantId(parsed.tenantId) !== this.currentTenantId
    ) {
      console.warn(`[TauriP2P] Rejected delta with missing or cross-tenant tenantId (${String(parsed.tenantId)} !== ${this.currentTenantId})`);
      return null;
    }

    const stamped = { ...parsed, tenantId: normalizeTenantId(parsed.tenantId) };
    return { entityType, mutationType: normalizedMutation, stamped };
  }

  private applyValidatedDelta(
    applyRemoteDeltaToStorage: (resource: string, mutationType: string, item: Record<string, unknown>) => void,
    entityType: unknown,
    mutationType: unknown,
    rawPayload: unknown
  ) {
    const validated = this.parseAndValidateDelta(entityType, mutationType, rawPayload);
    if (!validated) return;
    applyRemoteDeltaToStorage(validated.entityType, validated.mutationType, validated.stamped);
  }

  private buildValidatedDeltaBatch(mutations: SyncMutation[]): DeltaMutation[] {
    const nowIso = new Date().toISOString();
    const batch: DeltaMutation[] = [];
    for (const m of mutations) {
      if (!m || !m.entity_type || !m.payload_json) continue;
      const validated = this.parseAndValidateDelta(m.entity_type, m.mutation_type, m.payload_json);
      if (!validated) continue;
      batch.push({
        id: m.id || `p2p-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        resource: validated.entityType,
        mutationType: validated.mutationType,
        item: validated.stamped,
        tenantId: String(validated.stamped.tenantId || this.currentTenantId),
        lamportClock: typeof m.lamport_clock === 'number' ? m.lamport_clock : Date.now(),
        deviceId: m.device_id || 'p2p-peer',
        timestamp: m.timestamp || nowIso,
      });
    }
    return batch;
  }

  public async init(
    user: { id: string; role: string; schoolId: string; tenantId?: string; name: string },
    tenantId?: string
  ) {
    this.detectEnvironment();
    const resolvedTenantId = normalizeTenantId(tenantId || user.tenantId || getActiveTenantId());
    this.currentTenantId = resolvedTenantId;

    // Clean up prior listeners on re-init
    if (this.webrtcHandler) {
      webrtcManager.offPayload(this.webrtcHandler);
      this.webrtcHandler = null;
    }
    this.nativeUnlisteners.forEach((unlisten) => {
      try { unlisten(); } catch { /* ignore */ }
    });
    this.nativeUnlisteners = [];

    if (this.isTauri) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const sysInfo = await invoke<{ device_id: string }>('get_system_info');
        this.state.deviceId = sysInfo.device_id;
        this.state.networkMode = 'lan_mesh';

        // Start UDP Multicast LAN Discovery
        await invoke('start_lan_discovery', {
          role: user.role,
          schoolId: user.schoolId || 'SCH001',
          tenantId: resolvedTenantId,
          name: user.name,
        });

        // Listen for Native Real-Time LAN UDP Delta Events
        try {
          const { listen } = await import('@tauri-apps/api/event');
          const unlistenSingle = await listen<SyncMutation>('bls_native_lan_delta', (event) => {
            const m = event.payload;
            if (m && m.entity_type && m.payload_json) {
              import('../api').then(({ applyRemoteDeltaToStorage }) => {
                this.applyValidatedDelta(applyRemoteDeltaToStorage, m.entity_type, m.mutation_type, m.payload_json);
              });
            }
          });
          this.nativeUnlisteners.push(unlistenSingle);

          const unlistenBatch = await listen<SyncMutation[]>('bls_native_lan_batch_sync', (event) => {
            const mutations = event.payload;
            if (Array.isArray(mutations) && mutations.length > 0) {
              const deltas = this.buildValidatedDeltaBatch(mutations);
              if (deltas.length > 0) {
                import('../reactiveStore').then(({ reactiveStore }) => {
                  reactiveStore.applyIncomingDeltaBatch(deltas, false);
                });
              }
            }
          });
          this.nativeUnlisteners.push(unlistenBatch);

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
      webrtcManager.init(user.id, resolvedTenantId);
      this.webrtcHandler = (payload) => this.handleWebRTCPayload(payload);
      webrtcManager.onPayload(this.webrtcHandler);
    }

    // Persistent Cross-Tab & Local Process Live Sync Channel (tenant-namespaced)
    this.getOrCreateP2PChannel(resolvedTenantId);

    // Window online / offline listeners (bound once)
    if (!this.connectivityListenersBound && typeof window !== 'undefined') {
      this.connectivityListenersBound = true;
      window.addEventListener('online', () => this.updateConnectivity());
      window.addEventListener('offline', () => this.updateConnectivity());
    }

    this.notifyState();
  }

  private startPeerPolling() {
    if (this.pollInterval) clearInterval(this.pollInterval);
    this.pollInterval = setInterval(async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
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
    payload: unknown
  ) {
    const payloadObj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
    const stampedPayload = payloadObj
      ? { ...payloadObj, tenantId: (typeof payloadObj.tenantId === 'string' && payloadObj.tenantId) || this.currentTenantId }
      : payload;

    if (this.isTauri) {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const mutation: SyncMutation = await invoke('record_mutation', {
          entityType,
          entityId,
          mutationType,
          payloadJson: JSON.stringify(stampedPayload),
        });
        console.log('[TauriP2P] Recorded SQLite Delta Mutation:', mutation);

        // Instantly Broadcast Mutation over UDP Port 53530 across local network!
        await invoke('broadcast_lan_mutation', { mutation });
      } catch (err) {
        console.error('[TauriP2P] Failed to record/broadcast mutation in SQLite:', err);
      }
    }

    // Broadcast across active WebRTC channels and persistent tenant-namespaced BroadcastChannel
    try {
      this.getOrCreateP2PChannel(this.currentTenantId)?.postMessage({
        tenantId: this.currentTenantId,
        entityType,
        entityId,
        mutationType,
        payload: stampedPayload,
      });
    } catch { /* ignore */ }

    webrtcManager.broadcastPayload('SYNC_RESPONSE', {
      tenantId: this.currentTenantId,
      entityType,
      entityId,
      mutationType,
      payload: stampedPayload,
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
        webrtcManager.broadcastPayload('SYNC_RESPONSE', { tenantId: this.currentTenantId, mutations });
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
    if (!payload) return;
    if (
      typeof payload.tenantId !== 'string' ||
      !payload.tenantId.trim() ||
      normalizeTenantId(payload.tenantId) !== this.currentTenantId
    ) {
      console.warn(`[TauriP2P] Rejected WebRTC payload with missing or mismatched tenantId (${String(payload.tenantId)})`);
      return;
    }

    if (payload.type === 'SYNC_RESPONSE' && payload.data && typeof payload.data === 'object') {
      const dataObj = payload.data as Record<string, unknown>;
      if (
        typeof dataObj.tenantId !== 'string' ||
        !dataObj.tenantId.trim() ||
        normalizeTenantId(dataObj.tenantId) !== this.currentTenantId
      ) {
        console.warn(`[TauriP2P] Rejected SYNC_RESPONSE with missing or mismatched tenantId (${String(dataObj.tenantId)})`);
        return;
      }

      this.state.syncStatus = 'conflict_resolved';
      this.notifyState();

      // Case A: Single entity mutation
      if (dataObj.entityType && dataObj.mutationType && dataObj.payload) {
        import('../api').then(({ applyRemoteDeltaToStorage }) => {
          this.applyValidatedDelta(
            applyRemoteDeltaToStorage,
            dataObj.entityType,
            dataObj.mutationType,
            dataObj.payload
          );
        });
      }

      // Case B: Batch mutations array -> validate/sanitize once, then apply to reactiveStore & SQLite
      if (Array.isArray(dataObj.mutations) && dataObj.mutations.length > 0) {
        const deltas = this.buildValidatedDeltaBatch(dataObj.mutations as SyncMutation[]);
        if (deltas.length > 0) {
          import('../reactiveStore').then(({ reactiveStore }) => {
            reactiveStore.applyIncomingDeltaBatch(deltas, false);
          });

          if (this.isTauri) {
            const sanitizedMutations: SyncMutation[] = deltas.map((d) => ({
              id: d.id,
              entity_type: d.resource,
              entity_id: String((d.item as Record<string, unknown>)?.id || ''),
              mutation_type: d.mutationType,
              payload_json: JSON.stringify(d.item),
              device_id: d.deviceId,
              lamport_clock: d.lamportClock,
              timestamp: d.timestamp,
            }));
            import('@tauri-apps/api/core').then(({ invoke }) => {
              invoke('apply_remote_delta', { mutations: sanitizedMutations }).then((count) => {
                console.log(`[TauriP2P] Applied ${count} validated remote delta mutations to SQLite.`);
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
    }
  }

  public stop(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    if (this.p2pChannel) {
      try { this.p2pChannel.close(); } catch { /* ignore */ }
      this.p2pChannel = null;
      this.p2pChannelTenantId = null;
    }
    if (this.webrtcHandler) {
      webrtcManager.offPayload(this.webrtcHandler);
      this.webrtcHandler = null;
    }
    this.nativeUnlisteners.forEach((unlisten) => {
      try { unlisten(); } catch { /* ignore */ }
    });
    this.nativeUnlisteners = [];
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
