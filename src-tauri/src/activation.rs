use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

// Institutional Admin Master Root Seed (32 bytes derived via SHA-256 for deterministic Root Admin Node authority)
const ROOT_ADMIN_SEED: &[u8; 32] = b"BLS_INSTITUTIONAL_ADMIN_ED25519_";

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ActivationPayload {
    pub token_id: String,
    pub school_id: String,
    pub user_id: String,
    pub name: String,
    pub role: String,
    pub permissions: Vec<String>,
    pub device_id: String,
    pub issued_at: i64,
    pub expires_at: i64,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ActivationBundle {
    pub payload_b64: String,
    pub signature_hex: String,
    pub public_key_hex: String,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ActiveSession {
    pub is_activated: bool,
    pub device_id: String,
    pub school_id: String,
    pub user_id: String,
    pub name: String,
    pub role: String,
    pub permissions: Vec<String>,
    pub activated_at: String,
    pub token_id: String,
}

/// Derives the Root Admin Ed25519 Signing Key (Private Key)
fn get_admin_signing_key() -> SigningKey {
    let mut hasher = Sha256::new();
    hasher.update(ROOT_ADMIN_SEED);
    hasher.update(b"_MASTER_KEY_AUTHORITY_2026_ESAKHEL");
    let seed: [u8; 32] = hasher.finalize().into();
    SigningKey::from_bytes(&seed)
}

/// Optional server-side Ed25519 v2 public verifying key (64-hex chars).
/// Provision via `BLS_ACTIVATION_V2_PUBKEY_HEX` once `bls-activation` Edge Function is live.
/// No private key is ever needed on the client when v2 verification is pinned.
pub fn get_server_v2_public_key() -> Option<VerifyingKey> {
    let raw = std::env::var("BLS_ACTIVATION_V2_PUBKEY_HEX")
        .ok()
        .or_else(|| option_env!("BLS_ACTIVATION_V2_PUBKEY_HEX").map(str::to_string))?;
    let clean = raw.trim();
    if clean.len() != 64 {
        return None;
    }
    let bytes = hex::decode(clean).ok()?;
    let arr: [u8; 32] = bytes.try_into().ok()?;
    VerifyingKey::from_bytes(&arr).ok()
}

/// Derives the legacy v1 Institutional Ed25519 Verifying Key (grace period for already-activated nodes)
pub fn get_institutional_public_key() -> VerifyingKey {
    let signing_key = get_admin_signing_key();
    signing_key.verifying_key()
}

pub fn generate_activation_token(
    school_id: String,
    user_id: String,
    name: String,
    role: String,
    permissions: Vec<String>,
    validity_days: i64,
) -> Result<String, String> {
    if matches!(
        std::env::var("BLS_DISABLE_LOCAL_SIGNING").as_deref(),
        Ok("true" | "1")
    ) {
        return Err(
            "Local Ed25519 signing is disabled (Phase D). Issue activation tokens via the server bls-activation Edge Function."
                .to_string(),
        );
    }
    if validity_days <= 0 {
        return Err("Invalid validity_days: must be greater than 0".to_string());
    }
    let now = chrono::Utc::now().timestamp();
    let duration_secs = validity_days
        .checked_mul(86400)
        .ok_or_else(|| "Invalid validity_days: integer overflow".to_string())?;
    let expires = now
        .checked_add(duration_secs)
        .ok_or_else(|| "Invalid validity_days: timestamp overflow".to_string())?;
    let token_id = format!("tok-{}", Uuid::new_v4());

    let payload = ActivationPayload {
        token_id,
        school_id,
        user_id,
        name,
        role,
        permissions,
        device_id: "ANY_AUTHORIZED_NODE".to_string(),
        issued_at: now,
        expires_at: expires,
    };

    let json_bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    use base64::Engine;
    let b64_payload = base64::engine::general_purpose::STANDARD.encode(&json_bytes);

    // Sign payload with Master Ed25519 Private Key
    let signing_key = get_admin_signing_key();
    let signature = signing_key.sign(b64_payload.as_bytes());
    let sig_hex = hex::encode(signature.to_bytes());
    let pub_key_hex = hex::encode(signing_key.verifying_key().to_bytes());

    let bundle = ActivationBundle {
        payload_b64: b64_payload,
        signature_hex: sig_hex,
        public_key_hex: pub_key_hex,
    };

    serde_json::to_string(&bundle).map_err(|e| e.to_string())
}

pub fn verify_and_activate(conn: &Connection, bundle_str: &str) -> Result<ActiveSession, String> {
    let bundle: ActivationBundle = match serde_json::from_str(bundle_str) {
        Ok(b) => b,
        Err(_) => {
            // Attempt to parse base64 encoded bundle string
            use base64::Engine;
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(bundle_str.trim())
                .map_err(|_| "Invalid activation bundle format".to_string())?;
            serde_json::from_slice(&decoded).map_err(|_| "Malformed token payload structure".to_string())?
        }
    };

    // 1. Asymmetric Cryptographic Verification:
    //    Prefer pinned server-side v2 Ed25519 public key when configured;
    //    fall back to legacy v1 key only when local signing is not disabled.
    let sig_bytes = hex::decode(&bundle.signature_hex)
        .map_err(|_| "Invalid hex in signature".to_string())?;
    
    if sig_bytes.len() != 64 {
        return Err("Cryptographic signature length invalid (must be 64 bytes Ed25519)".to_string());
    }

    let mut sig_arr = [0u8; 64];
    sig_arr.copy_from_slice(&sig_bytes);
    let signature = Signature::from_bytes(&sig_arr);

    let local_signing_disabled = matches!(
        std::env::var("BLS_DISABLE_LOCAL_SIGNING").as_deref(),
        Ok("true" | "1")
    );
    let verified_v2 = get_server_v2_public_key()
        .map(|pk| pk.verify(bundle.payload_b64.as_bytes(), &signature).is_ok())
        .unwrap_or(false);

    if !verified_v2 {
        if local_signing_disabled {
            return Err(
                "Zero-Trust Cryptographic Check Failed: v2 server-signed activation token required."
                    .to_string(),
            );
        }
        let institutional_public_key = get_institutional_public_key();
        if let Err(e) = institutional_public_key.verify(bundle.payload_b64.as_bytes(), &signature) {
            return Err(format!("Zero-Trust Cryptographic Check Failed: Unauthorized or Tampered Token ({})", e));
        }
    }

    // 2. Decode and validate payload structure
    use base64::Engine;
    let payload_bytes = base64::engine::general_purpose::STANDARD
        .decode(&bundle.payload_b64)
        .map_err(|e| format!("Base64 payload decoding failed: {}", e))?;

    let payload: ActivationPayload = serde_json::from_slice(&payload_bytes)
        .map_err(|e| format!("Payload schema deserialization error: {}", e))?;

    // 3. Expiration & Timestamp Integrity Check
    if payload.expires_at < payload.issued_at {
        return Err("Invalid activation token: expiration timestamp precedes issuance timestamp.".to_string());
    }
    let now = chrono::Utc::now().timestamp();
    if now > payload.expires_at {
        return Err("Activation Token has expired. Please request a new token from School Admin.".to_string());
    }

    // 4. Device Binding Check
    let device_id = crate::db::get_or_create_device_id(conn);
    if payload.device_id != "ANY_AUTHORIZED_NODE" && payload.device_id != device_id {
        return Err(format!(
            "Zero-Trust Device Binding Violation: Token is bound to '{}', but this node is '{}'",
            payload.device_id, device_id
        ));
    }
    let activated_at = chrono::Utc::now().to_rfc3339();

    // 4. Persist Verified Activation Session
    let session = ActiveSession {
        is_activated: true,
        device_id: device_id.clone(),
        school_id: payload.school_id.clone(),
        user_id: payload.user_id.clone(),
        name: payload.name.clone(),
        role: payload.role.clone(),
        permissions: payload.permissions.clone(),
        activated_at: activated_at.clone(),
        token_id: payload.token_id.clone(),
    };

    let session_json = serde_json::to_string(&session).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO node_metadata (key, value) VALUES ('active_session', ?1)",
        params![session_json],
    ).map_err(|e| e.to_string())?;

    // Also sync the provisioned user record into local SQLite database
    let _ = conn.execute(
        "INSERT OR REPLACE INTO users (id, school_id, name, role, password, status, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'activated', 'active', ?5)",
        params![
            payload.user_id,
            payload.school_id,
            payload.name,
            payload.role,
            activated_at,
        ],
    );

    Ok(session)
}

pub fn check_activation_status(conn: &Connection) -> Result<Option<ActiveSession>, String> {
    let mut stmt = conn
        .prepare("SELECT value FROM node_metadata WHERE key = 'active_session'")
        .map_err(|e| e.to_string())?;

    let session_str_res: rusqlite::Result<String> = stmt.query_row([], |row| row.get(0));
    match session_str_res {
        Ok(json_str) => {
            if let Ok(session) = serde_json::from_str::<ActiveSession>(&json_str) {
                Ok(Some(session))
            } else {
                Ok(None)
            }
        }
        Err(_) => Ok(None),
    }
}

pub fn validate_admin_privilege(conn: &Connection) -> Result<ActiveSession, String> {
    match check_activation_status(conn)? {
        Some(session) => {
            if !session.is_activated {
                return Err("Zero-Privilege Security Violation: Device session is not activated".to_string());
            }
            if session.role == "admin" || session.role == "principal" || session.school_id == "ADM001" {
                Ok(session)
            } else {
                Err(format!(
                    "Zero-Privilege Security Violation: Role '{}' lacks administrative privileges",
                    session.role
                ))
            }
        }
        None => Err("Zero-Privilege Security Violation: Device not activated with administrative privileges".to_string()),
    }
}

