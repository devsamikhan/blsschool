#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod activation;
mod daemons;
mod db;
mod reports;

use activation::ActiveSession;
use daemons::{ActivePeer, NetworkTopology, RoleDaemonManager};
use db::SyncMutation;
use reports::{AcademicSummaryReport, FinancialAuditReport, StudentProgressReport};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{command, Emitter, Manager, State};
use tokio::io::AsyncWriteExt;

#[derive(Serialize, Deserialize, Debug)]
struct SystemInfo {
    app_name: String,
    version: String,
    os: String,
    device_id: String,
    native_db_status: String,
    activation_status: Option<ActiveSession>,
}

struct AppState {
    db: Arc<Mutex<Connection>>,
    daemon_mgr: RoleDaemonManager,
}

#[command]
fn get_system_info(state: State<'_, AppState>) -> SystemInfo {
    let (db_status, dev_id, activation) = match state.db.lock() {
        Ok(conn) => {
            let id = db::get_or_create_device_id(&conn);
            let act = activation::check_activation_status(&conn).unwrap_or(None);
            ("SQLite Embedded Operational (WAL Mode)".to_string(), id, act)
        }
        Err(e) => (format!("SQLite Lock Error: {}", e), "unknown-node".to_string(), None),
    };

    SystemInfo {
        app_name: "BLS School Distributed P2P System — Desktop & Mobile Core".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        device_id: dev_id,
        native_db_status: db_status,
        activation_status: activation,
    }
}

#[command]
fn check_activation_status(state: State<'_, AppState>) -> Result<Option<ActiveSession>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    activation::check_activation_status(&conn)
}

#[command]
async fn activate_user_session(
    token_bundle: String,
    state: State<'_, AppState>,
) -> Result<ActiveSession, String> {
    let session = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        activation::verify_and_activate(&conn, &token_bundle)?
    };

    // Boot role-specific local daemons immediately upon verified activation
    state
        .daemon_mgr
        .boot_role_daemons(
            session.device_id.clone(),
            session.school_id.clone(),
            session.name.clone(),
            session.role.clone(),
        )
        .await;

    Ok(session)
}

#[command]
fn admin_create_user(
    name: String,
    role: String,
    school_id: String,
    user_id: String,
    permissions: Option<Vec<String>>,
    validity_days: Option<i64>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let caller = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        activation::validate_admin_privilege(&conn)?
    };
    if school_id.trim().is_empty() || user_id.trim().is_empty() || name.trim().is_empty() {
        return Err("Invalid user provisioning payload: name, school_id, and user_id are required.".to_string());
    }
    let raw_perms = permissions.unwrap_or_default();
    let (capped_role, capped_perms) =
        activation::validate_role_and_permissions_ceiling(&caller, &role, &raw_perms)?;
    let days = validity_days
        .unwrap_or(365)
        .clamp(1, activation::MAX_LOCAL_TOKEN_VALIDITY_DAYS);
    activation::generate_activation_token(
        school_id.trim().to_string(),
        user_id.trim().to_string(),
        name.trim().to_string(),
        capped_role,
        capped_perms,
        days,
    )
}

#[command]
fn admin_purge_all_mock_data(state: State<'_, AppState>) -> Result<String, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    activation::validate_root_admin_privilege(&conn)?;
    db::purge_all_mock_data(&conn).map_err(|e| e.to_string())?;
    Ok("Mock data wiped. Only Root Admin (ADM001) retained.".to_string())
}

#[command]
async fn get_network_topology(state: State<'_, AppState>) -> Result<NetworkTopology, String> {
    Ok(state.daemon_mgr.get_topology().await)
}

#[command]
async fn start_lan_discovery(
    role: String,
    school_id: Option<String>,
    tenant_id: Option<String>,
    name: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dev_id = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        db::get_or_create_device_id(&conn)
    };
    let sch_id = school_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            tenant_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "SCH001".to_string());
    state.daemon_mgr.boot_role_daemons(dev_id, sch_id, name, role).await;
    Ok("LAN Discovery Daemon Started".to_string())
}

#[command]
async fn get_discovered_peers(state: State<'_, AppState>) -> Result<Vec<ActivePeer>, String> {
    Ok(state.daemon_mgr.get_peers().await)
}

#[command]
fn query_native_sqlite(
    table: String,
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let valid_tables = [
        "users",
        "classes",
        "homework",
        "submissions",
        "attendance_records",
        "attendance",
        "fee_records",
        "feeRecords",
        "grade_records",
        "gradeRecords",
        "examResults",
        "announcements",
        "ledger",
        "expenses",
        "messenger",
        "messages",
        "daily_closings",
        "dailyClosings",
        "activity_logs",
        "activityLogs",
        "sync_changelog",
        "node_metadata",
    ];

    if !valid_tables.contains(&table.as_str()) {
        return Err(format!("Unauthorized table access or table does not exist: {}", table));
    }

    let actual_table = match table.as_str() {
        "expenses" => "ledger",
        "messages" => "messenger",
        "attendance" => "attendance_records",
        "feeRecords" => "fee_records",
        "gradeRecords" | "examResults" => "grade_records",
        "dailyClosings" => "daily_closings",
        "activityLogs" => "activity_logs",
        _ => table.as_str(),
    };

    let lim = limit.unwrap_or(100).max(1).min(1000);
    let sql = format!("SELECT * FROM {} LIMIT {}", actual_table, lim);

    let conn = state.db.lock().map_err(|e| e.to_string())?;
    // R-12: Require an activated session and enforce table-level role gates before exposing SQLite rows
    let session = activation::validate_active_session(&conn)?;
    let is_admin_or_principal =
        session.role == "superadmin" || session.role == "admin" || session.role == "principal" || session.school_id == "ADM001";
    let is_finance_role =
        is_admin_or_principal || session.role == "vice_principal" || session.role == "accountant";
    if (actual_table == "node_metadata" || actual_table == "sync_changelog") && !is_admin_or_principal {
        return Err(format!(
            "Security Violation: role '{}' cannot query internal table '{}'.",
            session.role, actual_table
        ));
    }
    if (actual_table == "ledger" || actual_table == "daily_closings" || actual_table == "fee_records")
        && !is_finance_role
    {
        return Err(format!(
            "Security Violation: role '{}' cannot query financial table '{}'.",
            session.role, actual_table
        ));
    }
    if actual_table == "activity_logs" && !is_admin_or_principal {
        return Err(format!(
            "Security Violation: role '{}' cannot query audit log table '{}'.",
            session.role, actual_table
        ));
    }

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let column_names: Vec<String> = stmt.column_names().into_iter().map(|s| s.to_string()).collect();

    let rows = stmt
        .query_map([], |row| {
            let mut obj = serde_json::Map::new();
            for (i, col) in column_names.iter().enumerate() {
                if actual_table == "users" && col.eq_ignore_ascii_case("password") {
                    obj.insert(col.clone(), serde_json::Value::String("[REDACTED]".to_string()));
                    continue;
                }
                if actual_table == "users" && col.eq_ignore_ascii_case("data_json") {
                    let val: rusqlite::types::Value = row.get(i)?;
                    let json_val = match val {
                        rusqlite::types::Value::Text(s) => {
                            if s.trim().is_empty() {
                                serde_json::Value::String(s)
                            } else {
                                match serde_json::from_str::<serde_json::Value>(&s) {
                                    Ok(mut parsed) => {
                                        if let Some(map) = parsed.as_object_mut() {
                                            for secret_key in [
                                                "passwordHash",
                                                "pinHash",
                                                "parentAccessPassword",
                                                "password",
                                                "pin",
                                            ] {
                                                if map.contains_key(secret_key) {
                                                    map.insert(
                                                        secret_key.to_string(),
                                                        serde_json::Value::String("[REDACTED]".to_string()),
                                                    );
                                                }
                                            }
                                        }
                                        serde_json::Value::String(
                                            serde_json::to_string(&parsed).unwrap_or_else(|_| "{}".to_string()),
                                        )
                                    }
                                    Err(_) => serde_json::Value::String("{}".to_string()),
                                }
                            }
                        }
                        rusqlite::types::Value::Null => serde_json::Value::Null,
                        _ => serde_json::Value::String("{}".to_string()),
                    };
                    obj.insert(col.clone(), json_val);
                    continue;
                }
                let val: rusqlite::types::Value = row.get(i)?;
                let json_val = match val {
                    rusqlite::types::Value::Null => serde_json::Value::Null,
                    rusqlite::types::Value::Integer(n) => serde_json::Value::Number(n.into()),
                    rusqlite::types::Value::Real(f) => serde_json::Number::from_f64(f)
                        .map(serde_json::Value::Number)
                        .unwrap_or(serde_json::Value::Null),
                    rusqlite::types::Value::Text(s) => serde_json::Value::String(s),
                    rusqlite::types::Value::Blob(b) => serde_json::Value::String(hex::encode(b)),
                };
                obj.insert(col.clone(), json_val);
            }
            Ok(serde_json::Value::Object(obj))
        })
        .map_err(|e| e.to_string())?;

    let mut results = Vec::new();
    for r in rows {
        if let Ok(v) = r {
            results.push(v);
        }
    }

    serde_json::to_string(&results).map_err(|e| e.to_string())
}

#[command]
fn record_mutation(
    entity_type: String,
    entity_id: String,
    mutation_type: String,
    payload_json: String,
    state: State<'_, AppState>,
) -> Result<SyncMutation, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let session = activation::validate_active_session(&conn)?;
    let mt = mutation_type.trim().to_ascii_uppercase();
    if mt != "INSERT" && mt != "UPDATE" && mt != "DELETE" {
        return Err(format!("Invalid mutation_type '{}'", mutation_type));
    }
    if entity_type.trim().is_empty() || entity_id.trim().is_empty() {
        return Err("entity_type and entity_id are required".to_string());
    }
    let et = entity_type.trim().to_ascii_lowercase();
    let is_admin_or_principal =
        session.role == "superadmin" || session.role == "admin" || session.role == "principal" || session.school_id == "ADM001";
    let is_finance_role =
        is_admin_or_principal || session.role == "vice_principal" || session.role == "accountant";
    if (et == "users" || et == "classes" || et == "node_metadata") && !is_admin_or_principal {
        return Err(format!(
            "Security Violation: role '{}' cannot mutate '{}'.",
            session.role, entity_type
        ));
    }
    if (et == "expenses" || et == "ledger" || et == "dailyclosings" || et == "daily_closings")
        && !(is_admin_or_principal || session.role == "accountant")
    {
        return Err(format!(
            "Security Violation: role '{}' cannot mutate financial entity '{}'.",
            session.role, entity_type
        ));
    }
    if (et == "feerecords" || et == "fee_records") && !is_finance_role {
        return Err(format!(
            "Security Violation: role '{}' cannot mutate fee records.",
            session.role
        ));
    }
    db::record_mutation(&conn, &entity_type, &entity_id, &mt, &payload_json)
        .map_err(|e| e.to_string())
}

#[command]
fn get_pending_sync_mutations(since_clock: i64, state: State<'_, AppState>) -> Result<Vec<SyncMutation>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    activation::validate_active_session(&conn)?;
    db::get_pending_sync_mutations(&conn, since_clock.max(0)).map_err(|e| e.to_string())
}

#[command]
fn apply_remote_delta(mutations: Vec<SyncMutation>, state: State<'_, AppState>) -> Result<usize, String> {
    let mut conn = state.db.lock().map_err(|e| e.to_string())?;
    activation::validate_active_session(&conn)?;
    if mutations.len() > 2000 {
        return Err("Remote delta batch exceeds maximum allowed size (2000 mutations).".to_string());
    }
    db::apply_remote_delta(&mut conn, mutations).map_err(|e| e.to_string())
}

#[command]
fn compact_sync_changelog(keep_days: i64, state: State<'_, AppState>) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    activation::validate_admin_privilege(&conn)?;
    if keep_days < 1 {
        return Err("Invalid keep_days: must be at least 1.".to_string());
    }
    db::compact_sync_changelog(&conn, keep_days).map_err(|e| e.to_string())
}

#[command]
fn get_academic_report(state: State<'_, AppState>) -> Result<AcademicSummaryReport, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    activation::validate_active_session(&conn)?;
    reports::generate_academic_report(&conn)
}

#[command]
fn get_financial_report(state: State<'_, AppState>) -> Result<FinancialAuditReport, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    let session = activation::validate_active_session(&conn)?;
    let is_allowed = matches!(
        session.role.as_str(),
        "superadmin" | "admin" | "principal" | "vice_principal" | "accountant"
    ) || session.school_id == "ADM001";
    if !is_allowed {
        return Err(format!(
            "Security Violation: role '{}' cannot access financial audit reports.",
            session.role
        ));
    }
    reports::generate_financial_report(&conn)
}

#[command]
fn get_student_card_report(student_id: String, state: State<'_, AppState>) -> Result<StudentProgressReport, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    activation::validate_active_session(&conn)?;
    reports::generate_student_card(&conn, &student_id)
}

#[command]
async fn broadcast_lan_mutation(
    mutation: SyncMutation,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.daemon_mgr.broadcast_mutation_over_lan(mutation).await
}

#[command]
async fn request_lan_sync(
    since_clock: Option<i64>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.daemon_mgr.request_lan_sync(since_clock.unwrap_or(0)).await;
    Ok(())
}

#[derive(Serialize, Clone, Debug)]
struct InstallerDownloadProgress {
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    percent: u8,
    stage: String,
}

#[derive(Serialize, Debug)]
struct InstallerLaunchResult {
    file_path: String,
    sha256: String,
    verified: bool,
    launched: bool,
}

fn sanitize_installer_filename(raw: Option<String>) -> Result<String, String> {
    let fallback = "BLS-School-Setup.exe".to_string();
    let candidate = match raw {
        Some(v) if !v.trim().is_empty() => v.trim().to_string(),
        _ => return Ok(fallback),
    };
    if candidate.contains("..") || candidate.contains('/') || candidate.contains('\\') {
        return Err("Invalid installer filename: path traversal characters are not allowed".to_string());
    }
    let clean: String = candidate
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .collect();
    let base = PathBuf::from(&clean)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    if base.is_empty() || base == "." || base == ".." || base.contains("..") {
        return Err("Invalid installer filename".to_string());
    }
    let stem = base.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = [
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if reserved.contains(&stem.as_str()) {
        return Err(format!(
            "Invalid installer filename: '{}' is a reserved Windows device name",
            stem
        ));
    }
    if base.ends_with(".exe") || base.ends_with(".msi") {
        Ok(base)
    } else {
        Ok(format!("{}.exe", base))
    }
}

#[derive(Serialize, Deserialize, Debug)]
struct SavedPdfResult {
    file_path: String,
    filename: String,
    bytes_written: usize,
    opened: bool,
    #[serde(default)]
    opened_in_browser: bool,
}

fn percent_encode_uri_path(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 16);
    for (i, b) in raw.bytes().enumerate() {
        let is_drive_colon = i == 1 && b == b':' && raw.as_bytes()[0].is_ascii_alphabetic();
        if b.is_ascii_alphanumeric()
            || b == b'-'
            || b == b'_'
            || b == b'.'
            || b == b'~'
            || b == b'/'
            || is_drive_colon
        {
            out.push(b as char);
        } else {
            out.push('%');
            let hex_chars = b"0123456789ABCDEF";
            out.push(hex_chars[(b >> 4) as usize] as char);
            out.push(hex_chars[(b & 0x0F) as usize] as char);
        }
    }
    out
}

fn path_to_safe_pdf_file_uri(path: &std::path::Path) -> Result<String, String> {
    let raw = path.to_string_lossy();
    let stripped = if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!("//{}", unc.replace('\\', "/"))
    } else if let Some(local) = raw.strip_prefix(r"\\?\") {
        local.replace('\\', "/")
    } else {
        raw.replace('\\', "/")
    };

    if stripped.chars().any(|c| c.is_control()) {
        return Err("Refusing to open PDF path containing control characters".to_string());
    }
    if !stripped.to_ascii_lowercase().ends_with(".pdf") {
        return Err("Refusing to open non-PDF file in external browser".to_string());
    }

    let encoded = percent_encode_uri_path(&stripped);
    let uri = if encoded.starts_with("//") {
        format!("file:{}", encoded)
    } else if encoded.starts_with('/') {
        format!("file://{}", encoded)
    } else {
        format!("file:///{}", encoded)
    };

    if !uri.starts_with("file:///") && !uri.starts_with("file://") {
        return Err("Constructed file URI is invalid".to_string());
    }
    Ok(uri)
}

#[cfg(target_os = "windows")]
fn find_windows_browser_executables() -> Vec<PathBuf> {
    let pf_x86 = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from);
    let pf = std::env::var_os("ProgramFiles").map(PathBuf::from);
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);

    let mut candidates: Vec<PathBuf> = Vec::new();
    let relative_paths = [
        r"Microsoft\Edge\Application\msedge.exe",
        r"Google\Chrome\Application\chrome.exe",
        r"Mozilla Firefox\firefox.exe",
        r"BraveSoftware\Brave-Browser\Application\brave.exe",
    ];

    for rel in relative_paths {
        if let Some(ref base) = pf_x86 {
            candidates.push(base.join(rel));
        }
        if let Some(ref base) = pf {
            candidates.push(base.join(rel));
        }
        if let Some(ref base) = local_app_data {
            candidates.push(base.join(rel));
        }
    }

    candidates.into_iter().filter(|p| p.is_file()).collect()
}

#[cfg(target_os = "windows")]
fn open_pdf_in_external_browser(
    dest_path: &std::path::Path,
    reports_dir: &std::path::Path,
) -> (bool, bool) {
    use std::process::{Command, Stdio};

    // Canonicalize & confine strictly within BLS-Reports directory (prevents symlink/junction escape)
    let canonical_reports = match std::fs::canonicalize(reports_dir) {
        Ok(p) => p,
        Err(_) => return (false, false),
    };
    let canonical_dest = match std::fs::canonicalize(dest_path) {
        Ok(p) => p,
        Err(_) => return (false, false),
    };
    if !canonical_dest.starts_with(&canonical_reports) {
        return (false, false);
    }

    let file_uri = match path_to_safe_pdf_file_uri(&canonical_dest) {
        Ok(uri) => uri,
        Err(_) => return (false, false),
    };

    // Direct argv array spawn (ZERO cmd /C, ZERO shell interpolation)
    for browser_exe in find_windows_browser_executables() {
        let spawned = Command::new(&browser_exe)
            .arg(&file_uri)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        if spawned.is_ok() {
            return (true, true);
        }
    }

    // Safe fallback to Windows Explorer / default PDF handler if no browser binary was detected
    let fallback_ok = Command::new("explorer.exe")
        .arg(&canonical_dest)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .is_ok();
    (fallback_ok, false)
}

fn sanitize_pdf_filename(raw: Option<String>) -> Result<String, String> {
    let fallback = "BLS_Document.pdf".to_string();
    let candidate = match raw {
        Some(v) if !v.trim().is_empty() => v.trim().to_string(),
        _ => return Ok(fallback),
    };
    if candidate.contains("..") || candidate.contains('/') || candidate.contains('\\') {
        return Err("Invalid PDF filename: path traversal characters are not allowed".to_string());
    }
    let clean: String = candidate
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let base = clean.trim_matches('.').to_string();
    if base.is_empty() {
        return Ok(fallback);
    }
    let stem = base.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = [
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if reserved.contains(&stem.as_str()) {
        return Err(format!("Reserved Windows filename: {}", stem));
    }
    if base.to_ascii_lowercase().ends_with(".pdf") {
        Ok(base)
    } else {
        Ok(format!("{}.pdf", base))
    }
}

fn decode_base64_clean(input: &str) -> Result<Vec<u8>, String> {
    let stripped = input
        .split("base64,")
        .last()
        .unwrap_or(input)
        .trim();
    let mut val: u32 = 0;
    let mut valb: i32 = -8;
    let mut out = Vec::with_capacity((stripped.len() * 3) / 4);
    for b in stripped.bytes() {
        if b == b'=' || b.is_ascii_whitespace() {
            continue;
        }
        let d: u8 = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err("Invalid base64 character in PDF payload".to_string()),
        };
        val = (val << 6) + (d as u32);
        valb += 6;
        if valb >= 0 {
            out.push(((val >> valb) & 0xFF) as u8);
            valb -= 8;
        }
    }
    Ok(out)
}

#[command]
async fn save_and_open_pdf(
    app: tauri::AppHandle,
    filename: String,
    base64_data: String,
    open_after_save: Option<bool>,
    open_folder: Option<bool>,
    open_in_browser: Option<bool>,
) -> Result<SavedPdfResult, String> {
    let safe_name = sanitize_pdf_filename(Some(filename))?;
    let bytes = decode_base64_clean(&base64_data)?;
    if bytes.is_empty() {
        return Err("PDF payload is empty".to_string());
    }
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("PDF payload exceeds 32 MB limit".to_string());
    }
    if !bytes.starts_with(b"%PDF-") {
        return Err("Invalid PDF payload: missing %PDF- header".to_string());
    }

    let base_dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_local_data_dir())
        .map_err(|e| format!("Failed to resolve Downloads folder: {}", e))?;
    let reports_dir = base_dir.join("BLS-Reports");
    tokio::fs::create_dir_all(&reports_dir)
        .await
        .map_err(|e| format!("Failed to prepare BLS-Reports folder: {}", e))?;

    let dest_path = reports_dir.join(&safe_name);
    tokio::fs::write(&dest_path, &bytes)
        .await
        .map_err(|e| format!("Failed to write PDF file: {}", e))?;

    let mut opened = false;
    let mut opened_in_browser = false;
    let should_open = open_after_save.unwrap_or(true);
    let highlight_folder = open_folder.unwrap_or(false);
    let should_open_in_browser = open_in_browser.unwrap_or(should_open) && !highlight_folder;

    #[cfg(target_os = "windows")]
    {
        if highlight_folder {
            let select_arg = format!("/select,{}", dest_path.display());
            if std::process::Command::new("explorer.exe").arg(select_arg).spawn().is_ok() {
                opened = true;
            }
        } else if should_open_in_browser {
            let (ok, in_browser) = open_pdf_in_external_browser(&dest_path, &reports_dir);
            opened = ok;
            opened_in_browser = in_browser;
        } else if should_open {
            if std::process::Command::new("explorer.exe").arg(&dest_path).spawn().is_ok() {
                opened = true;
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    let _ = (should_open, highlight_folder, should_open_in_browser);

    Ok(SavedPdfResult {
        file_path: dest_path.to_string_lossy().to_string(),
        filename: safe_name,
        bytes_written: bytes.len(),
        opened,
        opened_in_browser,
    })
}

const MAX_INSTALLER_BYTES: u64 = 250 * 1024 * 1024; // 250 MB

fn is_disallowed_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let octets = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
                || octets[0] == 0
                || (octets[0] == 100 && (64..=127).contains(&octets[1]))
                || octets[0] >= 240
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_disallowed_ip(std::net::IpAddr::V4(v4));
            }
            let seg0 = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg0 & 0xfe00) == 0xfc00
                || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

fn validate_installer_url(url: &reqwest::Url) -> Result<(), String> {
    if url.scheme() != "https" {
        return Err("Invalid installer download URL: HTTPS (https://) is required".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Invalid installer download URL: credentials in URL are not allowed".to_string());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "Invalid installer download URL: missing host".to_string())?
        .to_ascii_lowercase();

    if let Ok(ip) = host.trim_matches(|c| c == '[' || c == ']').parse::<std::net::IpAddr>() {
        if is_disallowed_ip(ip) {
            return Err("Blocked installer download target IP address".to_string());
        }
        return Err(format!("Installer host '{}' is not on the allowlist", host));
    }

    let path = url.path();
    let allowed = (host == "github.com" && path.starts_with("/devsamikhan/blsschool/releases/"))
        || host == "objects.githubusercontent.com";

    if !allowed {
        return Err(format!(
            "Installer download URL is not allowed (must be github.com/devsamikhan/blsschool/releases/ or objects.githubusercontent.com): {}",
            host
        ));
    }
    Ok(())
}

async fn verify_url_resolves_public(url: &reqwest::Url) -> Result<(), String> {
    let host = url
        .host_str()
        .ok_or_else(|| "Missing host in installer URL".to_string())?;
    let port = url.port_or_known_default().unwrap_or(443);
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("Failed to resolve installer host '{}': {}", host, e))?;
    let mut saw_addr = false;
    for addr in addrs {
        saw_addr = true;
        if is_disallowed_ip(addr.ip()) {
            return Err(format!(
                "Blocked private/loopback/metadata IP address for host '{}'",
                host
            ));
        }
    }
    if !saw_addr {
        return Err(format!("Installer host '{}' did not resolve to any address", host));
    }
    Ok(())
}

#[command]
async fn download_and_launch_installer(
    app: tauri::AppHandle,
    url: String,
    expected_sha256: Option<String>,
    filename: Option<String>,
) -> Result<InstallerLaunchResult, String> {
    let trimmed_url = url.trim().to_string();
    let parsed_url = reqwest::Url::parse(&trimmed_url)
        .map_err(|e| format!("Invalid installer download URL: {}", e))?;
    validate_installer_url(&parsed_url)?;
    verify_url_resolves_public(&parsed_url).await?;

    let expected_sha256_normalized = match expected_sha256 {
        Some(ref s) => {
            let norm = s.trim().to_ascii_lowercase();
            if norm.len() != 64 || !norm.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("Invalid expected_sha256: must be a non-empty 64-character hexadecimal SHA-256 digest".to_string());
            }
            norm
        }
        None => {
            return Err("Missing expected_sha256: a valid 64-character SHA-256 digest is required".to_string());
        }
    };

    let safe_name = sanitize_installer_filename(filename)?;
    let local_data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| format!("Failed to resolve app local data directory: {}", e))?;
    let updates_dir = local_data_dir.join("updates");
    tokio::fs::create_dir_all(&updates_dir)
        .await
        .map_err(|e| format!("Failed to prepare updates directory: {}", e))?;

    let dest_path = updates_dir.join(&safe_name);
    let _ = app.emit(
        "updater-download-progress",
        InstallerDownloadProgress {
            downloaded_bytes: 0,
            total_bytes: None,
            percent: 0,
            stage: "connecting".to_string(),
        },
    );

    let client = reqwest::Client::builder()
        .user_agent(format!("BLS-School-Updater/{}", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if let Err(err) = validate_installer_url(attempt.url()) {
                attempt.error(err)
            } else if attempt.previous().len() > 5 {
                attempt.error("Too many redirects during installer download")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;

    let mut response = client
        .get(parsed_url)
        .send()
        .await
        .map_err(|e| format!("Download request failed: {}", e))?;

    validate_installer_url(response.url())?;
    verify_url_resolves_public(response.url()).await?;

    if !response.status().is_success() {
        return Err(format!(
            "Installer server returned HTTP {}",
            response.status().as_u16()
        ));
    }

    let total_bytes = response.content_length();
    if let Some(len) = total_bytes {
        if len > MAX_INSTALLER_BYTES {
            return Err("Installer exceeds maximum allowed size (250 MB)".to_string());
        }
    }
    let mut file = tokio::fs::File::create(&dest_path)
        .await
        .map_err(|e| format!("Failed to create installer file: {}", e))?;

    let mut hasher = Sha256::new();
    let mut downloaded_bytes: u64 = 0;
    let mut last_percent: u8 = 0;

    loop {
        let chunk_res = response.chunk().await;
        match chunk_res {
            Ok(Some(chunk)) => {
                downloaded_bytes = downloaded_bytes.saturating_add(chunk.len() as u64);
                if downloaded_bytes > MAX_INSTALLER_BYTES {
                    drop(file);
                    let _ = tokio::fs::remove_file(&dest_path).await;
                    return Err("Installer download exceeded maximum allowed size (250 MB)".to_string());
                }
                if let Err(e) = file.write_all(&chunk).await {
                    drop(file);
                    let _ = tokio::fs::remove_file(&dest_path).await;
                    return Err(format!("Failed writing installer chunk: {}", e));
                }
                hasher.update(&chunk);

                let percent = match total_bytes {
                    Some(total) if total > 0 => ((downloaded_bytes.saturating_mul(100)) / total).min(100) as u8,
                    _ => 0,
                };

                if percent != last_percent || total_bytes.is_none() {
                    last_percent = percent;
                    let _ = app.emit(
                        "updater-download-progress",
                        InstallerDownloadProgress {
                            downloaded_bytes,
                            total_bytes,
                            percent,
                            stage: "downloading".to_string(),
                        },
                    );
                }
            }
            Ok(None) => break,
            Err(e) => {
                drop(file);
                let _ = tokio::fs::remove_file(&dest_path).await;
                return Err(format!("Error reading download stream: {}", e));
            }
        }
    }

    if let Err(e) = file.flush().await {
        drop(file);
        let _ = tokio::fs::remove_file(&dest_path).await;
        return Err(format!("Failed to flush installer file: {}", e));
    }
    drop(file);

    let actual_sha256 = hex::encode(hasher.finalize());
    if actual_sha256 != expected_sha256_normalized {
        let _ = tokio::fs::remove_file(&dest_path).await;
        return Err(format!(
            "SHA-256 verification failed. Expected {}, got {}",
            expected_sha256_normalized, actual_sha256
        ));
    }
    let verified = true;

    let _ = app.emit(
        "updater-download-progress",
        InstallerDownloadProgress {
            downloaded_bytes,
            total_bytes: total_bytes.or(Some(downloaded_bytes)),
            percent: 100,
            stage: "launching".to_string(),
        },
    );

    std::process::Command::new(&dest_path)
        .spawn()
        .map_err(|e| format!("Failed to launch installer {}: {}", dest_path.display(), e))?;

    Ok(InstallerLaunchResult {
        file_path: dest_path.to_string_lossy().to_string(),
        sha256: actual_sha256,
        verified,
        launched: true,
    })
}

fn main() {
    println!("[Rust Core] Initializing BLS School Engine (SQLite + Cloud Sync)...");

    let conn = match db::init_db() {
        Ok(c) => {
            println!("[Rust Core] Local SQLite DB initialized successfully with changelog tracking.");
            c
        }
        Err(e) => {
            panic!("[Rust Core] Fatal: SQLite DB Initialization Failed: {}", e);
        }
    };

    let db_arc = Arc::new(Mutex::new(conn));
    let daemon_mgr = RoleDaemonManager::new(db_arc.clone());

    // If device is already activated, boot its local session daemons at startup
    {
        if let Ok(c) = db_arc.lock() {
            if let Ok(Some(session)) = activation::check_activation_status(&c) {
                let mgr_clone = daemon_mgr.clone();
                let s_dev = session.device_id.clone();
                let s_sch = session.school_id.clone();
                let s_name = session.name.clone();
                let s_role = session.role.clone();

                tauri::async_runtime::spawn(async move {
                    mgr_clone
                        .boot_role_daemons(
                            s_dev.clone(),
                            s_sch.clone(),
                            s_name.clone(),
                            s_role.clone(),
                        )
                        .await;
                });
            }
        }
    }

    let app_state = AppState {
        db: db_arc,
        daemon_mgr,
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(app_state)
        .setup(|app| {
            let handle = app.handle().clone();
            let daemon_mgr = app.state::<AppState>().daemon_mgr.clone();
            tauri::async_runtime::spawn(async move {
                daemon_mgr.set_app_handle(handle).await;
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_system_info,
            check_activation_status,
            activate_user_session,
            admin_create_user,
            admin_purge_all_mock_data,
            get_network_topology,
            start_lan_discovery,
            get_discovered_peers,
            query_native_sqlite,
            record_mutation,
            get_pending_sync_mutations,
            apply_remote_delta,
            compact_sync_changelog,
            broadcast_lan_mutation,
            request_lan_sync,
            get_academic_report,
            get_financial_report,
            get_student_card_report,
            download_and_launch_installer,
            save_and_open_pdf
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri distributed application");
}

#[cfg(test)]
mod pdf_delivery_tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn encodes_windows_pdf_path_to_safe_file_uri() {
        let path = Path::new(r"\\?\C:\Users\Latif Ullah Khan\Downloads\BLS-Reports\Fee Challan #1.pdf");
        let uri = path_to_safe_pdf_file_uri(path).expect("valid pdf uri");
        assert_eq!(
            uri,
            "file:///C:/Users/Latif%20Ullah%20Khan/Downloads/BLS-Reports/Fee%20Challan%20%231.pdf"
        );
    }

    #[test]
    fn rejects_non_pdf_and_control_chars_in_file_uri() {
        assert!(path_to_safe_pdf_file_uri(Path::new(r"C:\Temp\evil.exe")).is_err());
        assert!(path_to_safe_pdf_file_uri(Path::new("C:\\Temp\\bad\nname.pdf")).is_err());
    }

    #[test]
    fn rejects_path_traversal_and_reserved_names_in_pdf_filename() {
        assert!(sanitize_pdf_filename(Some("../secret.pdf".to_string())).is_err());
        assert!(sanitize_pdf_filename(Some(r"foo\bar.pdf".to_string())).is_err());
        assert!(sanitize_pdf_filename(Some("CON.pdf".to_string())).is_err());
        assert_eq!(
            sanitize_pdf_filename(Some("Fee Challan 01".to_string())).unwrap(),
            "Fee_Challan_01.pdf"
        );
    }
}
