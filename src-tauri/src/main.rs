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
use std::sync::{Arc, Mutex};
use tauri::{command, Manager, State};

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
        version: "2.0.0".to_string(),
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
    _state: State<'_, AppState>,
) -> Result<String, String> {
    let perms = permissions.unwrap_or_else(|| vec!["all".to_string()]);
    let days = validity_days.unwrap_or(365);
    activation::generate_activation_token(school_id, user_id, name, role, perms, days)
}

#[command]
fn admin_purge_all_mock_data(state: State<'_, AppState>) -> Result<String, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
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
    name: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dev_id = {
        let conn = state.db.lock().map_err(|e| e.to_string())?;
        db::get_or_create_device_id(&conn)
    };
    let sch_id = school_id.unwrap_or_else(|| "SCH001".to_string());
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
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let column_names: Vec<String> = stmt.column_names().into_iter().map(|s| s.to_string()).collect();

    let rows = stmt
        .query_map([], |row| {
            let mut obj = serde_json::Map::new();
            for (i, col) in column_names.iter().enumerate() {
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
    db::record_mutation(&conn, &entity_type, &entity_id, &mutation_type, &payload_json)
        .map_err(|e| e.to_string())
}

#[command]
fn get_pending_sync_mutations(since_clock: i64, state: State<'_, AppState>) -> Result<Vec<SyncMutation>, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    db::get_pending_sync_mutations(&conn, since_clock).map_err(|e| e.to_string())
}

#[command]
fn apply_remote_delta(mutations: Vec<SyncMutation>, state: State<'_, AppState>) -> Result<usize, String> {
    let mut conn = state.db.lock().map_err(|e| e.to_string())?;
    db::apply_remote_delta(&mut conn, mutations).map_err(|e| e.to_string())
}

#[command]
fn compact_sync_changelog(keep_days: i64, state: State<'_, AppState>) -> Result<usize, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    db::compact_sync_changelog(&conn, keep_days).map_err(|e| e.to_string())
}

#[command]
fn get_academic_report(state: State<'_, AppState>) -> Result<AcademicSummaryReport, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    reports::generate_academic_report(&conn)
}

#[command]
fn get_financial_report(state: State<'_, AppState>) -> Result<FinancialAuditReport, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
    reports::generate_financial_report(&conn)
}

#[command]
fn get_student_card_report(student_id: String, state: State<'_, AppState>) -> Result<StudentProgressReport, String> {
    let conn = state.db.lock().map_err(|e| e.to_string())?;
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
            get_student_card_report
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri distributed application");
}
