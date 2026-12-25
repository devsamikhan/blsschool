use crate::db::{self, SyncMutation};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use subtle::ConstantTimeEq;
use tauri::{AppHandle, Emitter};
use tokio::net::UdpSocket;
use tokio::sync::RwLock;

const DISCOVERY_PORT: u16 = 53530;
const BROADCAST_ADDR: &str = "255.255.255.255:53530";
const LAN_ENVELOPE_MAX_SKEW_SECS: i64 = 300;

/// RFC-2104 HMAC-SHA256 using existing `sha2` crate (zero extra dependencies).
pub fn compute_hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    const BLOCK_SIZE: usize = 64;
    let mut k_block = [0u8; BLOCK_SIZE];
    if key.len() > BLOCK_SIZE {
        let digest = Sha256::digest(key);
        k_block[..32].copy_from_slice(&digest);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_digest);
    outer.finalize().into()
}

pub fn sign_lan_payload(secret: &str, timestamp: i64, payload_json: &str) -> String {
    let mut hasher_input = Vec::with_capacity(payload_json.len() + 32);
    hasher_input.extend_from_slice(timestamp.to_string().as_bytes());
    hasher_input.push(b':');
    hasher_input.extend_from_slice(payload_json.as_bytes());
    hex::encode(compute_hmac_sha256(secret.as_bytes(), &hasher_input))
}

pub fn verify_lan_payload(
    secret: &str,
    timestamp: i64,
    payload_json: &str,
    auth_tag_hex: &str,
    now_secs: i64,
) -> bool {
    if secret.trim().is_empty() {
        return false;
    }
    if (now_secs - timestamp).abs() > LAN_ENVELOPE_MAX_SKEW_SECS {
        return false;
    }
    let expected_hex = sign_lan_payload(secret, timestamp, payload_json);
    let expected = expected_hex.as_bytes();
    let actual = auth_tag_hex.trim().to_ascii_lowercase();
    let actual_bytes = actual.as_bytes();
    if expected.len() != actual_bytes.len() {
        return false;
    }
    bool::from(expected.ct_eq(actual_bytes))
}

fn get_or_init_lan_pairing_secret(conn: &Connection) -> String {
    if let Ok(env_secret) = std::env::var("BLS_LAN_PAIRING_SECRET") {
        let trimmed = env_secret.trim().to_string();
        if trimmed.len() >= 16 {
            return trimmed;
        }
    }
    let existing: Option<String> = conn
        .query_row(
            "SELECT value FROM node_metadata WHERE key = 'lan_pairing_secret'",
            [],
            |row| row.get(0),
        )
        .ok();
    if let Some(secret) = existing {
        if secret.len() >= 16 {
            return secret;
        }
    }
    let generated = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let _ = conn.execute(
        "INSERT OR REPLACE INTO node_metadata (key, value) VALUES ('lan_pairing_secret', ?1)",
        [&generated],
    );
    generated
}

fn is_strict_lan_auth_required(_conn: &Connection) -> bool {
    // Fail-closed by default: require HMAC-SHA256 SignedEnvelope authentication
    // for all LAN mutation/sync packets unless explicitly disabled for local dev.
    let dev_disable = std::env::var("BLS_ALLOW_UNSIGNED_LAN_DEV")
        .ok()
        .map(|v| v.trim().to_ascii_lowercase());
    !matches!(dev_disable.as_deref(), Some("true" | "1"))
}

fn is_strict_lan_auth_enabled_env_only() -> bool {
    let dev_disable = std::env::var("BLS_ALLOW_UNSIGNED_LAN_DEV")
        .ok()
        .map(|v| v.trim().to_ascii_lowercase());
    !matches!(dev_disable.as_deref(), Some("true" | "1"))
}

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
    if local_school_id.trim().is_empty() {
        return false;
    }
    match serde_json::from_str::<serde_json::Value>(&mutation.payload_json) {
        Ok(val) => val
            .get("school_id")
            .or_else(|| val.get("schoolId"))
            .and_then(|v| v.as_str())
            .map(|payload_school_id| !payload_school_id.is_empty() && payload_school_id == local_school_id)
            .unwrap_or(false),
        Err(_) => false,
    }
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
    SignedEnvelope {
        timestamp: i64,
        auth_tag: String,
        inner_json: String,
    },
}

fn wrap_signed_lan_packet(secret: &str, packet: &LanPacket) -> Option<Vec<u8>> {
    let inner_json = serde_json::to_string(packet).ok()?;
    let timestamp = chrono::Utc::now().timestamp();
    let auth_tag = sign_lan_payload(secret, timestamp, &inner_json);
    serde_json::to_vec(&LanPacket::SignedEnvelope {
        timestamp,
        auth_tag,
        inner_json,
    })
    .ok()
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

                                // A. Try Parsing as Structured LanPacket (verifying HMAC SignedEnvelope when present)
                                if let Ok(raw_packet) = serde_json::from_slice::<LanPacket>(packet_bytes) {
                                    let (pairing_secret, strict_auth) = if let Ok(conn) = db_arc.lock() {
                                        (
                                            get_or_init_lan_pairing_secret(&conn),
                                            is_strict_lan_auth_required(&conn),
                                        )
                                    } else {
                                        (String::new(), true)
                                    };

                                    let packet = match raw_packet {
                                        LanPacket::SignedEnvelope {
                                            timestamp,
                                            auth_tag,
                                            inner_json,
                                        } => {
                                            let now_secs = chrono::Utc::now().timestamp();
                                            if !verify_lan_payload(
                                                &pairing_secret,
                                                timestamp,
                                                &inner_json,
                                                &auth_tag,
                                                now_secs,
                                            ) {
                                                println!("[LAN Mesh] Rejected invalid or replayed SignedEnvelope from {}", src.ip());
                                                continue;
                                            }
                                            match serde_json::from_str::<LanPacket>(&inner_json) {
                                                Ok(inner) => inner,
                                                Err(_) => continue,
                                            }
                                        }
                                        other => {
                                            if strict_auth && !matches!(other, LanPacket::Beacon(_)) {
                                                println!("[LAN Mesh] Rejected unsigned LAN packet while strict LAN auth is enabled.");
                                                continue;
                                            }
                                            other
                                        }
                                    };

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
                                                let blocked_admin = if let Ok(conn) = db_arc.lock() {
                                                    db::is_protected_admin_mutation(&conn, &mutation)
                                                } else {
                                                    false
                                                };
                                                if blocked_admin {
                                                    println!("[LAN Mesh] Rejected protected admin overwrite delta for {}", mutation.entity_id);
                                                    continue;
                                                }
                                                println!("[LAN Mesh] Received Remote Delta ({} - {}): {}", mutation.entity_type, mutation.mutation_type, mutation.entity_id);
                                                if let Ok(mut conn) = db_arc.lock() {
                                                    let _ = db::apply_remote_delta(&mut conn, vec![mutation.clone()]);
                                                }

                                                let mut emit_mutation = mutation;
                                                emit_mutation.payload_json = db::sanitize_sync_payload(
                                                    &emit_mutation.entity_type,
                                                    &emit_mutation.payload_json,
                                                );

                                                // Emit to Webview
                                                let maybe_handle = {
                                                    let h = app_handle_arc.read().await;
                                                    h.clone()
                                                };
                                                if let Some(handle) = maybe_handle {
                                                    let _ = handle.emit("bls_native_lan_delta", &emit_mutation);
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
                                                let pending_mutations: Vec<SyncMutation> = {
                                                    if let Ok(conn) = db_arc.lock() {
                                                        db::get_pending_sync_mutations(&conn, since_clock)
                                                            .unwrap_or_default()
                                                            .into_iter()
                                                            .map(|mut m| {
                                                                m.payload_json = db::sanitize_sync_payload(&m.entity_type, &m.payload_json);
                                                                m
                                                            })
                                                            .collect()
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
                                                    let maybe_bytes = if !pairing_secret.is_empty() {
                                                        wrap_signed_lan_packet(&pairing_secret, &resp)
                                                    } else if strict_auth {
                                                        println!("[LAN Mesh] Refused to transmit unsigned BatchResponse while strict LAN auth is enabled.");
                                                        None
                                                    } else {
                                                        serde_json::to_vec(&resp).ok()
                                                    };
                                                    if let Some(resp_bytes) = maybe_bytes {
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
                                                let valid_mutations: Vec<SyncMutation> = {
                                                    let maybe_conn = db_arc.lock().ok();
                                                    mutations
                                                        .into_iter()
                                                        .filter(|m| {
                                                            mutation_matches_tenant(m, &local_school_id)
                                                                && maybe_conn
                                                                    .as_ref()
                                                                    .map(|c| !db::is_protected_admin_mutation(c, m))
                                                                    .unwrap_or(true)
                                                        })
                                                        .collect()
                                                };

                                                if !valid_mutations.is_empty() {
                                                    println!("[LAN Mesh] Received Batch Sync with {} mutations from {}", valid_mutations.len(), responder_node_id);
                                                    if let Ok(mut conn) = db_arc.lock() {
                                                        let _ = db::apply_remote_delta(&mut conn, valid_mutations.clone());
                                                    }

                                                    let sanitized_for_emit: Vec<SyncMutation> = valid_mutations
                                                        .into_iter()
                                                        .map(|mut m| {
                                                            m.payload_json = db::sanitize_sync_payload(&m.entity_type, &m.payload_json);
                                                            m
                                                        })
                                                        .collect();

                                                    let maybe_handle = {
                                                        let h = app_handle_arc.read().await;
                                                        h.clone()
                                                    };
                                                    if let Some(handle) = maybe_handle {
                                                        let _ = handle.emit("bls_native_lan_batch_sync", &sanitized_for_emit);
                                                    }
                                                }
                                            } else if responder_node_id != current_id {
                                                println!("[LAN Mesh] Rejected cross-school or unverified BatchResponse from {}", responder_node_id);
                                            }
                                        }
                                        LanPacket::SignedEnvelope { .. } => {
                                            // Reject nested signed envelopes
                                            continue;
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
        let pairing_secret = self
            .db
            .lock()
            .ok()
            .map(|conn| get_or_init_lan_pairing_secret(&conn))
            .unwrap_or_default();
        let strict_auth = is_strict_lan_auth_enabled_env_only();
        let bytes = if !pairing_secret.is_empty() {
            wrap_signed_lan_packet(&pairing_secret, &packet)
                .ok_or_else(|| "Failed to sign LAN delta envelope".to_string())?
        } else if strict_auth {
            return Err("Refusing to broadcast unsigned LAN delta while strict LAN auth is enabled.".to_string());
        } else {
            serde_json::to_vec(&packet).map_err(|e| e.to_string())?
        };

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
        let pairing_secret = self
            .db
            .lock()
            .ok()
            .map(|conn| get_or_init_lan_pairing_secret(&conn))
            .unwrap_or_default();
        let strict_auth = is_strict_lan_auth_enabled_env_only();
        let maybe_bytes = if !pairing_secret.is_empty() {
            wrap_signed_lan_packet(&pairing_secret, &packet)
        } else if strict_auth {
            println!("[LAN Mesh] Refused to send unsigned SyncPullRequest while strict LAN auth is enabled.");
            None
        } else {
            serde_json::to_vec(&packet).ok()
        };

        if let Some(bytes) = maybe_bytes {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_hmac_lan_envelope_sign_verify_and_replay_rejection() {
        let secret = "bls-campus-pairing-secret-2026-test";
        let payload = r#"{"type":"PullRequest","data":{"requester_node_id":"node-1","since_clock":0}}"#;
        let now = 1_797_700_000i64;
        let tag = sign_lan_payload(secret, now, payload);

        assert!(verify_lan_payload(secret, now, payload, &tag, now));
        assert!(verify_lan_payload(secret, now, payload, &tag, now + 120));
        // Wrong secret rejected
        assert!(!verify_lan_payload("wrong-secret-value", now, payload, &tag, now));
        // Tampered payload rejected
        assert!(!verify_lan_payload(secret, now, r#"{"tampered":true}"#, &tag, now));
        // Replayed/stale timestamp (> 300s) rejected
        assert!(!verify_lan_payload(secret, now, payload, &tag, now + 301));
        assert!(!verify_lan_payload(secret, now, payload, &tag, now - 301));
    }

    #[test]
    fn test_strict_lan_auth_defaults_on_and_rejects_empty_secret() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        let _ = conn.execute(
            "CREATE TABLE node_metadata (key TEXT PRIMARY KEY, value TEXT)",
            [],
        );
        // Even if legacy DB metadata sets require_lan_auth=false, fail-closed stays ON.
        let _ = conn.execute(
            "INSERT INTO node_metadata (key, value) VALUES ('require_lan_auth', 'false')",
            [],
        );
        std::env::remove_var("BLS_ALLOW_UNSIGNED_LAN_DEV");
        assert!(is_strict_lan_auth_required(&conn));
        // Empty secret must never verify SignedEnvelope packets.
        assert!(!verify_lan_payload("", 1_797_700_000, "{}", "deadbeef", 1_797_700_000));
    }
}
