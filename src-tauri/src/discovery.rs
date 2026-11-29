use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;

const DISCOVERY_PORT: u16 = 53530;
const BROADCAST_ADDR: &str = "255.255.255.255:53530";

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PeerNode {
    pub node_id: String,
    pub device_role: String,
    pub school_id: String,
    pub node_name: String,
    pub lan_ip: String,
    pub port: u16,
    pub last_seen: u64,
}

#[derive(Clone, Default)]
pub struct PeerDiscoveryService {
    pub active_peers: Arc<RwLock<HashMap<String, PeerNode>>>,
    pub local_node: Arc<RwLock<Option<PeerNode>>>,
}

impl PeerDiscoveryService {
    pub fn new() -> Self {
        Self {
            active_peers: Arc::new(RwLock::new(HashMap::new())),
            local_node: Arc::new(RwLock::new(None)),
        }
    }

    pub async fn start(&self, role: String, school_id: String, name: String, node_id: String) {
        let node = PeerNode {
            node_id: node_id.clone(),
            device_role: role,
            school_id,
            node_name: name,
            lan_ip: "0.0.0.0".to_string(),
            port: DISCOVERY_PORT,
            last_seen: chrono::Utc::now().timestamp() as u64,
        };

        {
            let mut local = self.local_node.write().await;
            *local = Some(node.clone());
        }

        let peers_map = self.active_peers.clone();
        let local_node_arc = self.local_node.clone();

        // 1. UDP Listener Task
        tokio::spawn(async move {
            let bind_addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DISCOVERY_PORT);
            if let Ok(socket) = UdpSocket::bind(bind_addr) {
                let _ = socket.set_broadcast(true);
                let _ = socket.set_read_timeout(Some(Duration::from_millis(500)));
                let mut buf = [0u8; 2048];

                loop {
                    if let Ok((len, src)) = socket.recv_from(&mut buf) {
                        if let Ok(peer) = serde_json::from_slice::<PeerNode>(&buf[..len]) {
                            let mut current_local_id = String::new();
                            if let Some(ref l) = *local_node_arc.read().await {
                                current_local_id = l.node_id.clone();
                            }

                            // Don't add ourselves to peer list
                            if peer.node_id != current_local_id {
                                let mut peer_with_ip = peer.clone();
                                peer_with_ip.lan_ip = src.ip().to_string();
                                peer_with_ip.last_seen = chrono::Utc::now().timestamp() as u64;

                                let mut map = peers_map.write().await;
                                map.insert(peer.node_id.clone(), peer_with_ip);
                            }
                        }
                    }

                    // Expire peers older than 20 seconds
                    let now = chrono::Utc::now().timestamp() as u64;
                    let mut map = peers_map.write().await;
                    map.retain(|_, p| now - p.last_seen < 20);

                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        });

        // 2. UDP Broadcaster Task
        let local_node_bc = self.local_node.clone();
        tokio::spawn(async move {
            let bind_addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0);
            if let Ok(socket) = UdpSocket::bind(bind_addr) {
                let _ = socket.set_broadcast(true);

                loop {
                    let maybe_node = {
                        let local = local_node_bc.read().await;
                        local.clone()
                    };

                    if let Some(node) = maybe_node {
                        if let Ok(json_bytes) = serde_json::to_vec(&node) {
                            let _ = socket.send_to(&json_bytes, BROADCAST_ADDR);
                        }
                    }

                    tokio::time::sleep(Duration::from_secs(3)).await;
                }
            }
        });
    }

    pub async fn get_peers(&self) -> Vec<PeerNode> {
        let map = self.active_peers.read().await;
        map.values().cloned().collect()
    }
}
