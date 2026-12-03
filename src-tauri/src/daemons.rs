use crate::db::{self, SyncMutation};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::net::UdpSocket;
use tokio::sync::RwLock;

const DISCOVERY_PORT: u16 = 53530;
const BROADCAST_ADDR: &str = "255.255.255.255:53530";

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ActivePeer {
    pub node_id: String,
    pub school_id: String,
    pub name: String,
    pub role: String,
    pub ip_address: String,
    pub port: u16,
    pub is_lan: bool,
    pub last_seen: u64,
}

fn mutation_matches_tenant(mutation: &SyncMutation, local_school_id: &str) -> bool {
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&mutation.payload_json) {
        if let Some(payload_school_id) = val
            .get("school_id")
            .or_else(|| val.get("schoolId"))
            .and_then(|v| v.as_str())
        {
            return !payload_school_id.is_empty() && payload_school_id == local_school_id;
        }
    }
    true
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(tag = "type", content = "data")]
pub enum LanPacket {
    Beacon(ActivePeer),
    Delta(SyncMutation),
    PullRequest { requester_node_id: String, since_clock: i64 },
    BatchResponse {
        responder_node_id: String,
        #[serde(default)]
        school_id: String,
        mutations: Vec<SyncMutation>,
    },
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct NetworkTopology {
    pub local_role: String,
    pub local_device_id: String,
    pub total_nodes_online: usize,
    pub lan_peers_count: usize,
    pub wan_peers_count: usize,
    pub nodes: Vec<ActivePeer>,
}

#[derive(Clone)]
pub struct RoleDaemonManager {
    pub active_peers: Arc<RwLock<HashMap<String, ActivePeer>>>,
    pub local_session: Arc<RwLock<Option<ActivePeer>>>,
    pub is_running: Arc<RwLock<bool>>,
    pub db: Arc<Mutex<Connection>>,
    pub app_handle: Arc<RwLock<Option<AppHandle>>>,
    pub outgoing_socket: Arc<RwLock<Option<Arc<UdpSocket>>>>,
}

impl RoleDaemonManager {
    pub fn new(db: Arc<Mutex<Connection>>) -> Self {
        Self {
            active_peers: Arc::new(RwLock::new(HashMap::new())),
            local_session: Arc::new(RwLock::new(None)),
            is_running: Arc::new(RwLock::new(false)),
            db,
            app_handle: Arc::new(RwLock::new(None)),
            outgoing_socket: Arc::new(RwLock::new(None)),
        }
    }

    pub async fn set_app_handle(&self, handle: AppHandle) {
        let mut h = self.app_handle.write().await;
        *h = Some(handle);
    }

    pub async fn boot_role_daemons(
        &self,
        node_id: String,
        school_id: String,
        name: String,
        role: String,
    ) {
        let peer_info = ActivePeer {
            node_id: node_id.clone(),
            school_id,
            name,
            role: role.clone(),
            ip_address: "127.0.0.1".to_string(),
            port: DISCOVERY_PORT,
            is_lan: true,
            last_seen: chrono::Utc::now().timestamp() as u64,
        };

        {
            let mut local = self.local_session.write().await;
            *local = Some(peer_info.clone());
        }

        // Initialize shared outgoing broadcast socket
        if self.outgoing_socket.read().await.is_none() {
            let bind_addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0);
            if let Ok(socket) = UdpSocket::bind(bind_addr).await {
                let _ = socket.set_broadcast(true);
                let mut out = self.outgoing_socket.write().await;
                *out = Some(Arc::new(socket));
            }
        }

        let mut running = self.is_running.write().await;
        if *running {
            // Already running listening daemon, send instant pull request on role switch
            self.request_lan_sync(0).await;
            return;
        }
        *running = true;

        println!("[RoleDaemonManager] Booting High-Throughput LAN Mesh Daemons for: {}", role.to_uppercase());

        let peers_map = self.active_peers.clone();
        let local_session_arc = self.local_session.clone();
        let db_arc = self.db.clone();
        let app_handle_arc = self.app_handle.clone();
        let outgoing_sock_arc = self.outgoing_socket.clone();

        // 1. Non-blocking Async Tokio UDP Listener & Mutation Ingestion
        tauri::async_runtime::spawn(async move {
            let bind_addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DISCOVERY_PORT);
            if let Ok(socket) = UdpSocket::bind(bind_addr).await {
                let _ = socket.set_broadcast(true);
                let mut buf = vec![0u8; 65535];

                loop {
                    tokio::select! {
                        recv_res = socket.recv_from(&mut buf) => {
                            if let Ok((len, src)) = recv_res {
                                let packet_bytes = &buf[..len];

                                // A. Try Parsing as Structured LanPacket
                                if let Ok(packet) = serde_json::from_slice::<LanPacket>(packet_bytes) {
                                    let (current_id, local_school_id) = {
                                        let local = local_session_arc.read().await;
                                        match local.as_ref() {
                                            Some(l) => (l.node_id.clone(), l.school_id.clone()),
                                            None => (String::new(), String::new()),
                                        }
                                    };

                                    if local_school_id.is_empty() {
                                        continue;
                                    }

                                    match packet {
                                        LanPacket::Beacon(peer) => {
                                            if peer.node_id != current_id && peer.school_id == local_school_id {
                                                let mut enriched = peer.clone();
                                                enriched.ip_address = src.ip().to_string();
                                                enriched.is_lan = true;
                                                enriched.last_seen = chrono::Utc::now().timestamp() as u64;

                                                let mut map = peers_map.write().await;
                                                map.insert(peer.node_id.clone(), enriched);
                                            }
                                        }
                                        LanPacket::Delta(mutation) => {
                                            let sender_authorized = {
                                                let map = peers_map.read().await;
                                                map.get(&mutation.device_id)
                                                    .map(|p| p.school_id == local_school_id)
                                                    .unwrap_or(false)
                                            };

                                            if mutation.device_id != current_id
                                                && sender_authorized
                                                && mutation_matches_tenant(&mutation, &local_school_id)
                                            {
                                                println!("[LAN Mesh] Received Remote Delta ({} - {}): {}", mutation.entity_type, mutation.mutation_type, mutation.entity_id);
                                                if let Ok(mut conn) = db_arc.lock() {
                                                    let _ = db::apply_remote_delta(&mut conn, vec![mutation.clone()]);
                                                }

                                                // Emit to Webview
                                                let maybe_handle = {
                                                    let h = app_handle_arc.read().await;
                                                    h.clone()
                                                };
                                                if let Some(handle) = maybe_handle {
                                                    let _ = handle.emit("bls_native_lan_delta", &mutation);
                                                }
                                            } else if mutation.device_id != current_id {
                                                println!("[LAN Mesh] Rejected cross-school or unverified Delta from {}", mutation.device_id);
                                            }
                                        }
                                        LanPacket::PullRequest { requester_node_id, since_clock } => {
                                            let requester_authorized = {
                                                let map = peers_map.read().await;
                                                map.get(&requester_node_id)
                                                    .map(|p| p.school_id == local_school_id)
                                                    .unwrap_or(false)
                                            };

                                            if requester_node_id != current_id && requester_authorized {
                                                println!("[LAN Mesh] Peer {} requested sync since clock {}", requester_node_id, since_clock);
                                                let pending_mutations = {
                                                    if let Ok(conn) = db_arc.lock() {
                                                        db::get_pending_sync_mutations(&conn, since_clock).unwrap_or_default()
                                                    } else {
                                                        Vec::new()
                                                    }
                                                };

                                                if !pending_mutations.is_empty() {
                                                    let resp = LanPacket::BatchResponse {
                                                        responder_node_id: current_id,
                                                        school_id: local_school_id,
                                                        mutations: pending_mutations,
                                                    };
                                                    if let Ok(resp_bytes) = serde_json::to_vec(&resp) {
                                                        let target_addr = format!("{}:{}", src.ip(), DISCOVERY_PORT);
                                                        let _ = socket.send_to(&resp_bytes, target_addr).await;
                                                    }
                                                }
                                            }
                                        }
                                        LanPacket::BatchResponse { responder_node_id, school_id, mutations } => {
                                            let responder_authorized = {
                                                let map = peers_map.read().await;
                                                map.get(&responder_node_id)
                                                    .map(|p| p.school_id == local_school_id)
                                                    .unwrap_or(false)
                                            };
                                            let header_school_ok = !school_id.is_empty() && school_id == local_school_id;

                                            if responder_node_id != current_id
                                                && responder_authorized
                                                && header_school_ok
                                                && !mutations.is_empty()
                                            {
                                                let valid_mutations: Vec<SyncMutation> = mutations
                                                    .into_iter()
                                                    .filter(|m| mutation_matches_tenant(m, &local_school_id))
                                                    .collect();

                                                if !valid_mutations.is_empty() {
                                                    println!("[LAN Mesh] Received Batch Sync with {} mutations from {}", valid_mutations.len(), responder_node_id);
                                                    if let Ok(mut conn) = db_arc.lock() {
                                                        let _ = db::apply_remote_delta(&mut conn, valid_mutations.clone());
                                                    }

                                                    let maybe_handle = {
                                                        let h = app_handle_arc.read().await;
                                                        h.clone()
                                                    };
                                                    if let Some(handle) = maybe_handle {
                                                        let _ = handle.emit("bls_native_lan_batch_sync", &valid_mutations);
                                                    }
                                                }
                                            } else if responder_node_id != current_id {
                                                println!("[LAN Mesh] Rejected cross-school or unverified BatchResponse from {}", responder_node_id);
                                            }
                                        }
                                    }
                                }
                                // B. Fallback: Parse as raw ActivePeer legacy packet
                                else if let Ok(peer) = serde_json::from_slice::<ActivePeer>(packet_bytes) {
                                    let (current_id, local_school_id) = {
                                        let local = local_session_arc.read().await;
                                        match local.as_ref() {
                                            Some(l) => (l.node_id.clone(), l.school_id.clone()),
                                            None => (String::new(), String::new()),
                                        }
                                    };

                                    if !local_school_id.is_empty() && peer.node_id != current_id && peer.school_id == local_school_id {
                                        let mut enriched = peer.clone();
                                        enriched.ip_address = src.ip().to_string();
                                        enriched.is_lan = true;
                                        enriched.last_seen = chrono::Utc::now().timestamp() as u64;

                                        let mut map = peers_map.write().await;
                                        map.insert(peer.node_id.clone(), enriched);
                                    }
                                }
                            }
                        }
                        _ = tokio::time::sleep(Duration::from_secs(5)) => {
                            // Evict stale peers older than 25 seconds
                            let now = chrono::Utc::now().timestamp() as u64;
                            let mut map = peers_map.write().await;
                            map.retain(|_, p| now.saturating_sub(p.last_seen) < 25);
                        }
                    }
                }
            }
        });

        // 2. Non-blocking Async Tokio UDP Heartbeat Broadcaster
        let broadcaster_local = self.local_session.clone();
        let broadcaster_sock = outgoing_sock_arc.clone();

        tauri::async_runtime::spawn(async move {
            loop {
                let maybe_node = {
                    let local = broadcaster_local.read().await;
                    local.clone()
                };

                if let Some(node) = maybe_node {
                    let packet = LanPacket::Beacon(node);
                    if let Ok(bytes) = serde_json::to_vec(&packet) {
                        let maybe_sock = {
                            let s = broadcaster_sock.read().await;
                            s.clone()
                        };
                        if let Some(socket) = maybe_sock {
                            let _ = socket.send_to(&bytes, BROADCAST_ADDR).await;
                        }
                    }
                }

                tokio::time::sleep(Duration::from_millis(1500)).await;
            }
        });

        // 3. Initial Sync Pull Request on startup
        self.request_lan_sync(0).await;
    }

    pub async fn broadcast_mutation_over_lan(&self, mut mutation: SyncMutation) -> Result<(), String> {
        mutation.payload_json = db::sanitize_sync_payload(&mutation.entity_type, &mutation.payload_json);
        let packet = LanPacket::Delta(mutation);
        let bytes = serde_json::to_vec(&packet).map_err(|e| e.to_string())?;

        let maybe_sock = {
            let s = self.outgoing_socket.read().await;
            s.clone()
        };

        if let Some(socket) = maybe_sock {
            socket.send_to(&bytes, BROADCAST_ADDR).await.map_err(|e| e.to_string())?;
            println!("[LAN Mesh] Broadcasted mutation over UDP port 53530.");
            Ok(())
        } else {
            // Fallback: create ad-hoc socket
            let bind_addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0);
            if let Ok(socket) = UdpSocket::bind(bind_addr).await {
                let _ = socket.set_broadcast(true);
                let _ = socket.send_to(&bytes, BROADCAST_ADDR).await;
                Ok(())
            } else {
                Err("Failed to bind UDP socket for LAN broadcast".to_string())
            }
        }
    }

    pub async fn request_lan_sync(&self, since_clock: i64) {
        let current_id = {
            let local = self.local_session.read().await;
            local.as_ref().map(|l| l.node_id.clone()).unwrap_or_default()
        };

        if current_id.is_empty() {
            return;
        }

        let packet = LanPacket::PullRequest {
            requester_node_id: current_id,
            since_clock,
        };

        if let Ok(bytes) = serde_json::to_vec(&packet) {
            let maybe_sock = {
                let s = self.outgoing_socket.read().await;
                s.clone()
            };
            if let Some(socket) = maybe_sock {
                let _ = socket.send_to(&bytes, BROADCAST_ADDR).await;
                println!("[LAN Mesh] Sent SyncPullRequest to subnet.");
            }
        }
    }

    pub async fn get_peers(&self) -> Vec<ActivePeer> {
        let map = self.active_peers.read().await;
        map.values().cloned().collect()
    }

    pub async fn get_topology(&self) -> NetworkTopology {
        let local = self.local_session.read().await;
        let map = self.active_peers.read().await;

        let nodes: Vec<ActivePeer> = map.values().cloned().collect();
        let lan_count = nodes.iter().filter(|n| n.is_lan).count();
        let wan_count = nodes.iter().filter(|n| !n.is_lan).count();

        NetworkTopology {
            local_role: local.as_ref().map(|l| l.role.clone()).unwrap_or_else(|| "unactivated".to_string()),
            local_device_id: local.as_ref().map(|l| l.node_id.clone()).unwrap_or_else(|| "unknown".to_string()),
            total_nodes_online: nodes.len(),
            lan_peers_count: lan_count,
            wan_peers_count: wan_count,
            nodes,
        }
    }
}
