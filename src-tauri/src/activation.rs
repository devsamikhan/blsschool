use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

// =============================================================================
// SECURITY / R-02 MIGRATION NOTICE — CLIENT-SIDE SIGNING SECRET REMOVAL PATH
// -----------------------------------------------------------------------------
// Legacy v1 desktop builds retain ROOT_ADMIN_SEED only so already-installed
// Windows EXE nodes can keep verifying existing v1 activation bundles without
// lockout. Because any symmetric/private seed embedded in a client binary can
// be extracted, DO NOT rely on local signing for new security boundaries.
//
// Phase D removal roadmap:
//   1. Deploy the server-side `bls-activation` Edge Function holding the Ed25519
//      private signing key strictly in Supabase Edge Function secrets.
//   2. Build desktop releases with `BLS_ACTIVATION_V2_PUBKEY_HEX` pinned and
//      `BLS_DISABLE_LOCAL_SIGNING=true` so only server-signed v2 bundles pass.
//   3. After all installed school nodes re-activate on v2, delete
//      ROOT_ADMIN_SEED, get_admin_signing_key(), and generate_activation_token().
// =============================================================================
const ROOT_ADMIN_SEED: &[u8; 32] = b"BLS_INSTITUTIONAL_ADMIN_ED25519_";

pub const ALLOWED_PROVISIONABLE_ROLES: &[&str] = &[
    "admin",
    "principal",
    "vice_principal",
    "accountant",
    "teacher",
    "parent",
    "student",
];

pub const ALLOWED_PERMISSION_KEYS: &[&str] = &[
    "users.view",
    "users.create",
    "users.edit",
    "users.archive",
    "users.reset_credentials",
    "users.manage_permissions",
    "approvals.review",
    "fees.collect",
    "fees.waive",
    "salary.disburse",
    "attendance.unlock",
    "reports.export",
];

pub const MAX_LOCAL_TOKEN_VALIDITY_DAYS: i64 = 3650;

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

/// Caps locally minted tokens strictly below superadmin and enforces caller role & permission ceilings (R-02 / R-12).
pub fn validate_role_and_permissions_ceiling(
    caller: &ActiveSession,
    target_role: &str,
    requested_perms: &[String],
) -> Result<(String, Vec<String>), String> {
    let normalized_role = target_role.trim().to_ascii_lowercase();
    if normalized_role == "superadmin" {
        return Err(
            "Security Violation: local admin_create_user cannot mint 'superadmin' tokens. Use server-side bls-activation."
                .to_string(),
        );
    }
    if !ALLOWED_PROVISIONABLE_ROLES.contains(&normalized_role.as_str()) {
        return Err(format!(
            "Security Violation: unsupported or unauthorized target role '{}'.",
            target_role
        ));
    }

    let caller_is_root_admin = caller.role == "admin" || caller.school_id == "ADM001";
    if !caller_is_root_admin && normalized_role == "admin" {
        return Err(
            "Security Violation: only Root Admin (ADM001/admin) can provision admin accounts."
                .to_string(),
        );
    }

    let caller_has_all = caller_is_root_admin
        || caller
            .permissions
            .iter()
            .any(|p| p.eq_ignore_ascii_case("all"));

    let expanded_perms: Vec<String> = if requested_perms.is_empty() {
        if normalized_role == "parent" || normalized_role == "student" {
            Vec::new()
        } else if normalized_role == "admin" {
            ALLOWED_PERMISSION_KEYS.iter().map(|s| s.to_string()).collect()
        } else {
            vec!["users.view".to_string()]
        }
    } else if requested_perms.len() == 1 && requested_perms[0].eq_ignore_ascii_case("all") {
        if !caller_is_root_admin {
            return Err(
                "Security Violation: non-admin callers cannot grant wildcard 'all' permissions."
                    .to_string(),
            );
        }
        ALLOWED_PERMISSION_KEYS.iter().map(|s| s.to_string()).collect()
    } else {
        let mut out = Vec::new();
        for perm in requested_perms {
            let clean = perm.trim();
            if clean.eq_ignore_ascii_case("all") {
                return Err(
                    "Security Violation: wildcard 'all' permission is not allowed in local provisioning."
                        .to_string(),
                );
            }
            if !ALLOWED_PERMISSION_KEYS.contains(&clean) {
                return Err(format!(
                    "Security Violation: unknown permission key '{}'.",
                    clean
                ));
            }
            if !caller_has_all && !caller.permissions.iter().any(|cp| cp == clean) {
                return Err(format!(
                    "Security Violation: caller cannot grant permission '{}' beyond own ceiling.",
                    clean
                ));
            }
            if !out.iter().any(|existing| existing == clean) {
                out.push(clean.to_string());
            }
        }
        out
    };

    Ok((normalized_role, expanded_perms))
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
    if role.trim().eq_ignore_ascii_case("superadmin") {
        return Err(
            "Security Violation: local signing cannot mint 'superadmin' activation tokens."
                .to_string(),
        );
    }
    if validity_days <= 0 || validity_days > MAX_LOCAL_TOKEN_VALIDITY_DAYS {
        return Err(format!(
            "Invalid validity_days: must be between 1 and {}",
            MAX_LOCAL_TOKEN_VALIDITY_DAYS
        ));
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

pub fn validate_active_session(conn: &Connection) -> Result<ActiveSession, String> {
    match check_activation_status(conn)? {
        Some(session) if session.is_activated => Ok(session),
        _ => Err(
            "Zero-Privilege Security Violation: Device must be activated with a valid session."
                .to_string(),
        ),
    }
}

pub fn validate_root_admin_privilege(conn: &Connection) -> Result<ActiveSession, String> {
    let session = validate_active_session(conn)?;
    if session.role == "admin" || session.role == "superadmin" || session.school_id == "ADM001" {
        Ok(session)
    } else {
        Err(format!(
            "Zero-Privilege Security Violation: Role '{}' lacks root administrative privileges for destructive reset.",
            session.role
        ))
    }
}

pub fn validate_admin_privilege(conn: &Connection) -> Result<ActiveSession, String> {
    let session = validate_active_session(conn)?;
    if session.role == "admin" || session.role == "principal" || session.school_id == "ADM001" {
        Ok(session)
    } else {
        Err(format!(
            "Zero-Privilege Security Violation: Role '{}' lacks administrative privileges",
            session.role
        ))
    }
}

