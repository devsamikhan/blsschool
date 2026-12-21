use rusqlite::{params, Connection, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use uuid::Uuid;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SyncMutation {
    pub id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub mutation_type: String, // "INSERT", "UPDATE", "DELETE"
    pub payload_json: String,
    pub device_id: String,
    pub lamport_clock: i64,
    pub timestamp: String,
}

pub fn get_db_path() -> PathBuf {
    let mut path = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    path.push("BLSSchool");
    if !path.exists() {
        let _ = fs::create_dir_all(&path);
    }
    path.push("bls_distributed.db");
    path
}

pub fn get_or_create_device_id(conn: &Connection) -> String {
    let mut stmt = match conn.prepare("SELECT value FROM node_metadata WHERE key = 'device_id'") {
        Ok(s) => s,
        Err(_) => return format!("node-{}", Uuid::new_v4()),
    };
    let existing: Result<String> = stmt.query_row([], |row| row.get(0));
    match existing {
        Ok(id) => id,
        Err(_) => {
            let new_id = format!("node-{}", Uuid::new_v4());
            let _ = conn.execute(
                "INSERT OR REPLACE INTO node_metadata (key, value) VALUES ('device_id', ?)",
                params![new_id],
            );
            new_id
        }
    }
}

pub fn get_next_lamport_clock(conn: &Connection) -> i64 {
    let mut stmt = match conn.prepare("SELECT COALESCE(MAX(lamport_clock), 0) + 1 FROM sync_changelog") {
        Ok(s) => s,
        Err(_) => return 1,
    };
    stmt.query_row([], |row| row.get(0)).unwrap_or(1)
}

pub fn purge_all_mock_data(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        DELETE FROM users WHERE school_id != 'ADM001';
        DELETE FROM classes;
        DELETE FROM homework;
        DELETE FROM submissions;
        DELETE FROM attendance_records;
        DELETE FROM fee_records;
        DELETE FROM grade_records;
        DELETE FROM announcements;
        DELETE FROM ledger;
        DELETE FROM messenger;
        DELETE FROM sync_changelog;
        "
    )?;

    // Ensure Root Admin exists
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT OR REPLACE INTO users (id, school_id, name, role, password, email, phone, status, updated_at) VALUES 
         ('user-root-admin', 'ADM001', 'Institutional Root Admin', 'admin', 'welcome123', 'admin@blsschool.edu', '0300-0000000', 'active', ?1)",
        params![now],
    )?;

    Ok(())
}

pub fn compact_sync_changelog(conn: &Connection, keep_days: i64) -> Result<usize> {
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(keep_days)).to_rfc3339();
    let deleted = conn.execute(
        "DELETE FROM sync_changelog WHERE is_synced = 1 AND timestamp < ?1",
        params![cutoff],
    )?;
    let _ = conn.execute_batch("PRAGMA optimize;");
    Ok(deleted)
}

pub fn init_db() -> Result<Connection> {
    let db_path = get_db_path();
    let conn = Connection::open(db_path)?;

    // High-Concurrency Performance & WAL Settings
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;
         PRAGMA cache_size = -64000;
         PRAGMA temp_store = MEMORY;"
    )?;

    // Create Robust Relational Schema
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS node_metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            school_id TEXT NOT NULL,
            name TEXT NOT NULL,
            role TEXT NOT NULL,
            password TEXT NOT NULL,
            email TEXT,
            phone TEXT,
            address TEXT,
            class_id TEXT,
            status TEXT DEFAULT 'active',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS classes (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            section TEXT NOT NULL,
            max_students INTEGER DEFAULT 40,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS homework (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            subject TEXT NOT NULL,
            description TEXT,
            class_id TEXT NOT NULL,
            due_date TEXT NOT NULL,
            created_by TEXT NOT NULL,
            teacher_name TEXT NOT NULL,
            total_marks INTEGER DEFAULT 10,
            status TEXT DEFAULT 'active',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS submissions (
            id TEXT PRIMARY KEY,
            homework_id TEXT NOT NULL,
            student_id TEXT NOT NULL,
            student_name TEXT NOT NULL,
            submission_text TEXT,
            marks INTEGER,
            total_marks INTEGER DEFAULT 10,
            feedback TEXT,
            status TEXT DEFAULT 'pending',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS attendance_records (
            id TEXT PRIMARY KEY,
            class_id TEXT NOT NULL,
            date TEXT NOT NULL,
            records_json TEXT NOT NULL,
            marked_by TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS fee_records (
            id TEXT PRIMARY KEY,
            student_id TEXT NOT NULL,
            student_name TEXT NOT NULL,
            class_id TEXT NOT NULL,
            fee_type TEXT NOT NULL,
            month TEXT NOT NULL,
            year TEXT NOT NULL,
            total_fee REAL NOT NULL,
            paid REAL DEFAULT 0,
            balance REAL NOT NULL,
            status TEXT DEFAULT 'pending',
            due_date TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS grade_records (
            id TEXT PRIMARY KEY,
            student_id TEXT NOT NULL,
            class_id TEXT NOT NULL,
            exam_title TEXT NOT NULL,
            subject TEXT NOT NULL,
            obtained_marks REAL NOT NULL,
            total_marks REAL NOT NULL,
            grade TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS announcements (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            type TEXT NOT NULL,
            created_by TEXT NOT NULL,
            created_by_name TEXT NOT NULL,
            target_classes_json TEXT,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ledger (
            id TEXT PRIMARY KEY,
            title TEXT,
            category TEXT NOT NULL,
            amount REAL NOT NULL,
            date TEXT NOT NULL,
            description TEXT,
            paid_to TEXT,
            payment_method TEXT,
            receipt_no TEXT,
            recorded_by TEXT,
            approved_by TEXT,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messenger (
            id TEXT PRIMARY KEY,
            channel_id TEXT NOT NULL,
            sender_id TEXT NOT NULL,
            sender_name TEXT NOT NULL,
            sender_role TEXT NOT NULL,
            content TEXT,
            message_type TEXT DEFAULT 'text',
            audio_base64 TEXT,
            audio_duration_seconds REAL,
            attachment_name TEXT,
            attachment_size TEXT,
            attachment_base64 TEXT,
            recipient_id TEXT,
            status TEXT DEFAULT 'sent',
            updated_at TEXT NOT NULL
        );

        -- Daily Business Closing Ledger (Ported from BLS Cash Record)
        CREATE TABLE IF NOT EXISTS daily_closings (
            id TEXT PRIMARY KEY,
            date_string TEXT NOT NULL,
            opening_cash REAL DEFAULT 0,
            opening_bank REAL DEFAULT 0,
            total_income_cash REAL DEFAULT 0,
            total_income_bank REAL DEFAULT 0,
            total_expense_cash REAL DEFAULT 0,
            total_expense_bank REAL DEFAULT 0,
            closing_cash REAL DEFAULT 0,
            closing_bank REAL DEFAULT 0,
            is_closed INTEGER DEFAULT 0,
            closed_by TEXT,
            closed_at TEXT,
            updated_at TEXT NOT NULL
        );

        -- Append-Only Security & Financial Audit Trail
        CREATE TABLE IF NOT EXISTS activity_logs (
            id TEXT PRIMARY KEY,
            action TEXT NOT NULL,
            user_name TEXT NOT NULL,
            role TEXT NOT NULL,
            log_type TEXT NOT NULL,
            timestamp TEXT NOT NULL
        );

        -- CRDT Delta-Sync Mutation Log
        CREATE TABLE IF NOT EXISTS sync_changelog (
            id TEXT PRIMARY KEY,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            mutation_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            device_id TEXT NOT NULL,
            lamport_clock INTEGER NOT NULL,
            timestamp TEXT NOT NULL,
            is_synced INTEGER DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_sync_changelog_clock ON sync_changelog(lamport_clock);
        CREATE INDEX IF NOT EXISTS idx_sync_changelog_entity ON sync_changelog(entity_type, entity_id);
        CREATE INDEX IF NOT EXISTS idx_ledger_date ON ledger(date);
        CREATE INDEX IF NOT EXISTS idx_messenger_channel ON messenger(channel_id);

        -- IMMUTABLE ROOT ADMIN GUARD TRIGGERS
        DROP TRIGGER IF EXISTS prevent_root_admin_delete;
        CREATE TRIGGER prevent_root_admin_delete
        BEFORE DELETE ON users
        FOR EACH ROW
        WHEN OLD.school_id IN ('ADM001', 'SUP001')
          OR OLD.role IN ('admin', 'superadmin')
          OR OLD.id IN ('user-root-admin', 'user-superadmin')
        BEGIN
            SELECT RAISE(ABORT, 'CRITICAL SECURITY VIOLATION: Root Admin account is immutable and cannot be deleted.');
        END;

        DROP TRIGGER IF EXISTS prevent_root_admin_update;
        CREATE TRIGGER prevent_root_admin_update
        BEFORE UPDATE ON users
        FOR EACH ROW
        WHEN (OLD.id IN ('user-root-admin', 'user-superadmin') OR OLD.school_id IN ('ADM001', 'SUP001'))
          AND (
            NEW.role != OLD.role
            OR LOWER(COALESCE(NEW.status, '')) IN ('inactive', 'archived')
            OR LOWER(COALESCE(CAST(json_extract(CASE WHEN NEW.data_json IS NOT NULL AND json_valid(NEW.data_json) THEN NEW.data_json ELSE '{}' END, '$.is_archived') AS TEXT), '')) IN ('1', 'true')
            OR LOWER(COALESCE(CAST(json_extract(CASE WHEN NEW.data_json IS NOT NULL AND json_valid(NEW.data_json) THEN NEW.data_json ELSE '{}' END, '$.isArchived') AS TEXT), '')) IN ('1', 'true')
          )
        BEGIN
            SELECT RAISE(ABORT, 'CRITICAL SECURITY VIOLATION: Protected Root/Super Admin role or active status cannot be altered.');
        END;
        "
    )?;

    // Ensure additive schema migrations for existing SQLite databases
    ensure_users_data_json_column(&conn)?;

    // Ensure node has a unique device ID
    let _ = get_or_create_device_id(&conn);

    // Self-Healing: Guarantee Root Admin ALWAYS exists
    let admin_count: i64 = conn
        .query_row(
            "SELECT count(*) FROM users WHERE school_id = 'ADM001' OR role = 'admin'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    if admin_count == 0 {
        let now = chrono::Utc::now().to_rfc3339();
        let _ = conn.execute(
            "INSERT OR REPLACE INTO users (id, school_id, name, role, password, email, phone, status, updated_at) VALUES 
             ('user-root-admin', 'ADM001', 'Institutional Root Admin', 'admin', 'welcome123', 'admin@blsschool.edu', '0300-0000000', 'active', ?1)",
            params![now],
        );
        println!("[Rust Core] Self-Healing: Restored Immutable Root Admin (ADM001).");
    }

    Ok(conn)
}

fn ensure_users_data_json_column(conn: &Connection) -> Result<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(users)")?;
    let has_col = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|name| name == "data_json");
    if !has_col {
        if let Err(err) = conn.execute("ALTER TABLE users ADD COLUMN data_json TEXT", []) {
            if !err.to_string().contains("duplicate column name") {
                return Err(err);
            }
        }
    }
    Ok(())
}

fn non_empty_str_field<'a>(val: &'a serde_json::Value, key: &str) -> Option<&'a str> {
    val.get(key).and_then(|x| x.as_str()).filter(|s| !s.is_empty())
}

fn parse_ts_ms(raw: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(raw)
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0)
}

fn is_newer_timestamp(incoming: &serde_json::Value, existing: &serde_json::Map<String, serde_json::Value>, key: &str) -> bool {
    let incoming_raw = incoming.get(key).and_then(|x| x.as_str()).unwrap_or("");
    let existing_raw = existing.get(key).and_then(|x| x.as_str()).unwrap_or("");
    if incoming_raw.is_empty() {
        return false;
    }
    let inc_ms = parse_ts_ms(incoming_raw);
    let ext_ms = parse_ts_ms(existing_raw);
    if inc_ms > 0 {
        return inc_ms > ext_ms;
    }
    incoming_raw > existing_raw
}

fn merge_user_data_json(
    existing_json: Option<&str>,
    incoming: &serde_json::Value,
) -> (String, String) {
    let mut merged_obj = existing_json
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    let has_newer_pwd_ts = is_newer_timestamp(incoming, &merged_obj, "passwordUpdatedAt");
    let has_newer_pin_ts = is_newer_timestamp(incoming, &merged_obj, "pinUpdatedAt");
    let has_newer_parent_pwd_ts = is_newer_timestamp(incoming, &merged_obj, "parentAccessUpdatedAt");

    let existing_has_password = merged_obj.get("hasPassword").and_then(|x| x.as_bool()).unwrap_or(false);
    let existing_has_pin = merged_obj.get("hasPin").and_then(|x| x.as_bool()).unwrap_or(false);
    let existing_has_parent_pin = merged_obj.get("hasParentPin").and_then(|x| x.as_bool()).unwrap_or(false);

    let preserved_password_hash = non_empty_str_field(&serde_json::Value::Object(merged_obj.clone()), "passwordHash")
        .map(str::to_string);
    let preserved_pin_hash = non_empty_str_field(&serde_json::Value::Object(merged_obj.clone()), "pinHash")
        .map(str::to_string);
    let preserved_parent_pass = non_empty_str_field(&serde_json::Value::Object(merged_obj.clone()), "parentAccessPassword")
        .map(str::to_string);
    let preserved_plain_pwd = non_empty_str_field(&serde_json::Value::Object(merged_obj.clone()), "password")
        .map(str::to_string);
    let preserved_plain_pin = non_empty_str_field(&serde_json::Value::Object(merged_obj.clone()), "pin")
        .map(str::to_string);

    if let Some(inc_obj) = incoming.as_object() {
        for (k, val) in inc_obj {
            merged_obj.insert(k.clone(), val.clone());
        }
    }

    let has_inc_pwd_hash = non_empty_str_field(incoming, "passwordHash").is_some();
    if !has_inc_pwd_hash {
        if let Some(prev_hash) = preserved_password_hash {
            if !incoming.as_object().map(|o| o.contains_key("passwordHash")).unwrap_or(false)
                || !has_newer_pwd_ts
            {
                merged_obj.insert(
                    "passwordHash".to_string(),
                    serde_json::Value::String(prev_hash),
                );
            }
        }
        if non_empty_str_field(incoming, "password").is_none() && !has_newer_pwd_ts {
            if let Some(prev_pwd) = preserved_plain_pwd {
                merged_obj.insert("password".to_string(), serde_json::Value::String(prev_pwd));
            }
        }
    }

    let has_inc_pin_hash = non_empty_str_field(incoming, "pinHash").is_some();
    if !has_inc_pin_hash {
        if let Some(prev_pin_hash) = preserved_pin_hash {
            if !incoming.as_object().map(|o| o.contains_key("pinHash")).unwrap_or(false)
                || !has_newer_pin_ts
            {
                merged_obj.insert(
                    "pinHash".to_string(),
                    serde_json::Value::String(prev_pin_hash),
                );
            }
        }
        if non_empty_str_field(incoming, "pin").is_none() && !has_newer_pin_ts {
            if let Some(prev_pin) = preserved_plain_pin {
                merged_obj.insert("pin".to_string(), serde_json::Value::String(prev_pin));
            }
        }
    }

    if non_empty_str_field(incoming, "parentAccessPassword").is_none() {
        if let Some(prev_parent) = preserved_parent_pass {
            if !incoming
                .as_object()
                .map(|o| o.contains_key("parentAccessPassword"))
                .unwrap_or(false)
                || !has_newer_parent_pwd_ts
            {
                merged_obj.insert(
                    "parentAccessPassword".to_string(),
                    serde_json::Value::String(prev_parent),
                );
            }
        }
    }

    let merged_val = serde_json::Value::Object(merged_obj.clone());
    if non_empty_str_field(&merged_val, "password").is_some()
        || non_empty_str_field(&merged_val, "passwordHash").is_some()
        || existing_has_password
    {
        merged_obj.insert("hasPassword".to_string(), serde_json::Value::Bool(true));
    }
    if non_empty_str_field(&merged_val, "pin").is_some()
        || non_empty_str_field(&merged_val, "pinHash").is_some()
        || existing_has_pin
    {
        merged_obj.insert("hasPin".to_string(), serde_json::Value::Bool(true));
    }
    if non_empty_str_field(&merged_val, "parentAccessPassword").is_some() || existing_has_parent_pin {
        merged_obj.insert("hasParentPin".to_string(), serde_json::Value::Bool(true));
    }

    let resolved_col_password = if let Some(inc_pwd) = non_empty_str_field(incoming, "password") {
        inc_pwd.to_string()
    } else if has_inc_pwd_hash {
        String::new()
    } else {
        merged_obj
            .get("password")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string()
    };

    let json_str = serde_json::to_string(&serde_json::Value::Object(merged_obj))
        .unwrap_or_else(|_| "{}".to_string());
    (resolved_col_password, json_str)
}

pub fn sanitize_sync_payload(entity_type: &str, payload_json: &str) -> String {
    if entity_type == "users" || entity_type == "user" {
        match serde_json::from_str::<serde_json::Value>(payload_json) {
            Ok(mut val) => {
                if let Some(obj) = val.as_object_mut() {
                    for secret_key in [
                        "password",
                        "passwordHash",
                        "pin",
                        "pinHash",
                        "parentAccessPassword",
                    ] {
                        obj.remove(secret_key);
                    }
                    return serde_json::to_string(&val).unwrap_or_else(|_| "{}".to_string());
                }
                return "{}".to_string();
            }
            Err(_) => {
                // Fail closed: never leak raw unparseable user payload over sync channels.
                return "{}".to_string();
            }
        }
    }
    payload_json.to_string()
}

fn is_protected_admin_id_or_school(id: &str, school_id: &str) -> bool {
    matches!(id, "user-root-admin" | "user-superadmin")
        || matches!(school_id, "ADM001" | "SUP001")
}

fn is_archived_flag_true(v: &serde_json::Value) -> bool {
    for key in ["is_archived", "isArchived"] {
        if let Some(flag) = v.get(key) {
            if flag.as_bool() == Some(true)
                || flag.as_i64() == Some(1)
                || flag
                    .as_str()
                    .map(|s| s.eq_ignore_ascii_case("true") || s == "1")
                    .unwrap_or(false)
            {
                return true;
            }
        }
    }
    false
}

pub fn is_protected_admin_mutation(conn: &Connection, m: &SyncMutation) -> bool {
    if m.entity_type != "users" && m.entity_type != "user" {
        return false;
    }

    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT school_id, role FROM users WHERE id = ?1",
            params![m.entity_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok();

    let existing_school_id = existing.as_ref().map(|r| r.0.as_str()).unwrap_or("");
    let existing_role = existing.as_ref().map(|r| r.1.as_str()).unwrap_or("");
    let is_protected = is_protected_admin_id_or_school(&m.entity_id, existing_school_id);

    if !is_protected {
        return false;
    }

    if m.mutation_type == "DELETE" {
        return true;
    }

    let v = match serde_json::from_str::<serde_json::Value>(&m.payload_json) {
        Ok(val) => val,
        Err(_) => return true,
    };

    if let Some(new_role) = v.get("role").and_then(|x| x.as_str()) {
        if !existing_role.is_empty() && new_role != existing_role {
            return true;
        }
        if existing_role.is_empty()
            && !matches!(new_role, "admin" | "superadmin")
        {
            return true;
        }
    }

    if let Some(new_status) = v.get("status").and_then(|x| x.as_str()) {
        if new_status.eq_ignore_ascii_case("inactive")
            || new_status.eq_ignore_ascii_case("archived")
        {
            return true;
        }
    }

    if is_archived_flag_true(&v) {
        return true;
    }

    false
}

pub fn record_mutation(
    conn: &Connection,
    entity_type: &str,
    entity_id: &str,
    mutation_type: &str,
    payload_json: &str,
) -> Result<SyncMutation> {
    let mutation_id = format!("mut-{}", Uuid::new_v4());
    let device_id = get_or_create_device_id(conn);
    let lamport_clock = get_next_lamport_clock(conn);
    let timestamp = chrono::Utc::now().to_rfc3339();
    let sanitized_payload = sanitize_sync_payload(entity_type, payload_json);

    conn.execute(
        "INSERT INTO sync_changelog (id, entity_type, entity_id, mutation_type, payload_json, device_id, lamport_clock, timestamp, is_synced)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0)",
        params![
            mutation_id,
            entity_type,
            entity_id,
            mutation_type,
            sanitized_payload,
            device_id,
            lamport_clock,
            timestamp,
        ],
    )?;

    Ok(SyncMutation {
        id: mutation_id,
        entity_type: entity_type.to_string(),
        entity_id: entity_id.to_string(),
        mutation_type: mutation_type.to_string(),
        payload_json: sanitized_payload,
        device_id,
        lamport_clock,
        timestamp,
    })
}

pub fn get_pending_sync_mutations(conn: &Connection, since_clock: i64) -> Result<Vec<SyncMutation>> {
    let mut stmt = conn.prepare(
        "SELECT id, entity_type, entity_id, mutation_type, payload_json, device_id, lamport_clock, timestamp
         FROM sync_changelog
         WHERE lamport_clock > ?1
         ORDER BY lamport_clock ASC"
    )?;

    let mutation_iter = stmt.query_map(params![since_clock], |row| {
        let entity_type: String = row.get(1)?;
        let raw_payload: String = row.get(4)?;
        let payload_json = sanitize_sync_payload(&entity_type, &raw_payload);
        Ok(SyncMutation {
            id: row.get(0)?,
            entity_type,
            entity_id: row.get(2)?,
            mutation_type: row.get(3)?,
            payload_json,
            device_id: row.get(5)?,
            lamport_clock: row.get(6)?,
            timestamp: row.get(7)?,
        })
    })?;

    let mut mutations = Vec::new();
    for m in mutation_iter {
        mutations.push(m?);
    }
    Ok(mutations)
}

pub fn apply_remote_delta(conn: &mut Connection, mutations: Vec<SyncMutation>) -> Result<usize> {
    let tx = conn.transaction()?;
    let mut applied_count = 0;

    for m in mutations {
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sync_changelog WHERE id = ?1)",
                params![m.id],
                |row| row.get(0),
            )
            .unwrap_or(false);

        if exists {
            continue;
        }

        match m.entity_type.as_str() {
            "users" | "user" => {
                if is_protected_admin_mutation(&tx, &m) {
                    continue;
                }
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    if m.mutation_type == "DELETE" {
                        let _ = tx.execute("DELETE FROM users WHERE id = ?1", params![m.entity_id]);
                    } else {
                        let existing_row: Option<(String, Option<String>)> = tx
                            .query_row(
                                "SELECT password, data_json FROM users WHERE id = ?1",
                                params![m.entity_id],
                                |row| Ok((row.get(0)?, row.get(1)?)),
                            )
                            .ok();

                        let existing_col_pwd = existing_row.as_ref().map(|r| r.0.clone());
                        let mut existing_data_json = existing_row.and_then(|r| r.1);
                        if existing_data_json.is_none() {
                            if let Some(prev_pwd) = existing_col_pwd.filter(|p| !p.is_empty()) {
                                existing_data_json = Some(
                                    serde_json::json!({ "password": prev_pwd }).to_string(),
                                );
                            }
                        }

                        let (password, data_json) =
                            merge_user_data_json(existing_data_json.as_deref(), &v);
                        let school_id = v.get("school_id").or_else(|| v.get("schoolId")).and_then(|x| x.as_str()).unwrap_or("STU-ID");
                        let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("");
                        let role = v.get("role").and_then(|x| x.as_str()).unwrap_or("student");
                        let email = v.get("email").and_then(|x| x.as_str());
                        let phone = v.get("phone").and_then(|x| x.as_str());
                        let address = v.get("address").and_then(|x| x.as_str());
                        let class_id = v.get("class_id").or_else(|| v.get("classId")).and_then(|x| x.as_str());
                        let status = v.get("status").and_then(|x| x.as_str()).unwrap_or("active");

                        let _ = tx.execute(
                            "INSERT INTO users (id, school_id, name, role, password, email, phone, address, class_id, status, updated_at, data_json)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                             ON CONFLICT(id) DO UPDATE SET
                               school_id = excluded.school_id,
                               name = excluded.name,
                               role = excluded.role,
                               password = excluded.password,
                               email = excluded.email,
                               phone = excluded.phone,
                               address = excluded.address,
                               class_id = excluded.class_id,
                               status = excluded.status,
                               updated_at = excluded.updated_at,
                               data_json = excluded.data_json",
                            params![
                                m.entity_id,
                                school_id,
                                name,
                                role,
                                password,
                                email,
                                phone,
                                address,
                                class_id,
                                status,
                                m.timestamp,
                                data_json,
                            ],
                        );
                    }
                }
            }
            "classes" | "class" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    if m.mutation_type == "DELETE" {
                        let _ = tx.execute("DELETE FROM classes WHERE id = ?1", params![m.entity_id]);
                    } else {
                        let name = v.get("name").and_then(|x| x.as_str()).unwrap_or("");
                        let section = v.get("section").and_then(|x| x.as_str()).unwrap_or("A");
                        let max_students = v.get("max_students").or_else(|| v.get("maxStudents")).and_then(|x| x.as_i64()).unwrap_or(40);

                        let _ = tx.execute(
                            "INSERT OR REPLACE INTO classes (id, name, section, max_students, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5)",
                            params![
                                m.entity_id,
                                name,
                                section,
                                max_students,
                                m.timestamp,
                            ],
                        );
                    }
                }
            }
            "homework" | "homeworks" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    if m.mutation_type == "DELETE" {
                        let _ = tx.execute("DELETE FROM homework WHERE id = ?1", params![m.entity_id]);
                    } else {
                        let title = v.get("title").and_then(|x| x.as_str()).unwrap_or("");
                        let subject = v.get("subject").and_then(|x| x.as_str()).unwrap_or("General");
                        let description = v.get("description").and_then(|x| x.as_str());
                        let class_id = v.get("class_id").or_else(|| v.get("classId")).and_then(|x| x.as_str()).unwrap_or("");
                        let due_date = v.get("due_date").or_else(|| v.get("dueDate")).and_then(|x| x.as_str()).unwrap_or("");
                        let created_by = v.get("created_by").or_else(|| v.get("createdBy")).or_else(|| v.get("teacherId")).and_then(|x| x.as_str()).unwrap_or("");
                        let teacher_name = v.get("teacher_name").or_else(|| v.get("teacherName")).and_then(|x| x.as_str()).unwrap_or("");
                        let total_marks = v.get("total_marks").or_else(|| v.get("totalMarks")).and_then(|x| x.as_i64()).unwrap_or(10);
                        let status = v.get("status").and_then(|x| x.as_str()).unwrap_or("active");

                        let _ = tx.execute(
                            "INSERT OR REPLACE INTO homework (id, title, subject, description, class_id, due_date, created_by, teacher_name, total_marks, status, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                            params![
                                m.entity_id,
                                title,
                                subject,
                                description,
                                class_id,
                                due_date,
                                created_by,
                                teacher_name,
                                total_marks,
                                status,
                                m.timestamp,
                            ],
                        );
                    }
                }
            }
            "submissions" | "submission" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    let homework_id = v.get("homework_id").or_else(|| v.get("homeworkId")).and_then(|x| x.as_str()).unwrap_or("");
                    let student_id = v.get("student_id").or_else(|| v.get("studentId")).and_then(|x| x.as_str()).unwrap_or("");
                    let student_name = v.get("student_name").or_else(|| v.get("studentName")).and_then(|x| x.as_str()).unwrap_or("");
                    let submission_text = v.get("submission_text").or_else(|| v.get("submissionText")).and_then(|x| x.as_str());
                    let marks = v.get("marks").and_then(|x| x.as_i64());
                    let total_marks = v.get("total_marks").or_else(|| v.get("totalMarks")).and_then(|x| x.as_i64()).unwrap_or(10);
                    let feedback = v.get("feedback").and_then(|x| x.as_str());
                    let status = v.get("status").and_then(|x| x.as_str()).unwrap_or("pending");

                    let _ = tx.execute(
                        "INSERT OR REPLACE INTO submissions (id, homework_id, student_id, student_name, submission_text, marks, total_marks, feedback, status, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                        params![
                            m.entity_id,
                            homework_id,
                            student_id,
                            student_name,
                            submission_text,
                            marks,
                            total_marks,
                            feedback,
                            status,
                            m.timestamp,
                        ],
                    );
                }
            }
            "attendance_records" | "attendance" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    let class_id = v.get("class_id").or_else(|| v.get("classId")).and_then(|x| x.as_str()).unwrap_or("");
                    let date = v.get("date").and_then(|x| x.as_str()).unwrap_or("");
                    let records_json = if let Some(rec) = v.get("records_json").and_then(|x| x.as_str()) {
                        rec.to_string()
                    } else if let Some(rec_arr) = v.get("records") {
                        rec_arr.to_string()
                    } else {
                        "[]".to_string()
                    };
                    let marked_by = v.get("marked_by").or_else(|| v.get("markedBy")).and_then(|x| x.as_str()).unwrap_or("");

                    let _ = tx.execute(
                        "INSERT OR REPLACE INTO attendance_records (id, class_id, date, records_json, marked_by, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![
                            m.entity_id,
                            class_id,
                            date,
                            records_json,
                            marked_by,
                            m.timestamp,
                        ],
                    );
                }
            }
            "fee_records" | "feeRecords" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    let student_id = v.get("student_id").or_else(|| v.get("studentId")).and_then(|x| x.as_str()).unwrap_or("");
                    let student_name = v.get("student_name").or_else(|| v.get("studentName")).and_then(|x| x.as_str()).unwrap_or("");
                    let class_id = v.get("class_id").or_else(|| v.get("classId")).and_then(|x| x.as_str()).unwrap_or("");
                    let fee_type = v.get("fee_type").or_else(|| v.get("feeType")).and_then(|x| x.as_str()).unwrap_or("Monthly Tuition");
                    let month = v.get("month").and_then(|x| x.as_str()).unwrap_or("August");
                    let year = v.get("year").and_then(|x| x.as_str()).unwrap_or("2026");
                    let total_fee = v.get("total_fee").or_else(|| v.get("totalFee")).and_then(|x| x.as_f64()).unwrap_or(2500.0);
                    let paid = v.get("paid").and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let balance = v.get("balance").and_then(|x| x.as_f64()).unwrap_or(2500.0);
                    let status = v.get("status").and_then(|x| x.as_str()).unwrap_or("pending");
                    let due_date = v.get("due_date").or_else(|| v.get("dueDate")).and_then(|x| x.as_str()).unwrap_or("");

                    let _ = tx.execute(
                        "INSERT OR REPLACE INTO fee_records (id, student_id, student_name, class_id, fee_type, month, year, total_fee, paid, balance, status, due_date, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                        params![
                            m.entity_id,
                            student_id,
                            student_name,
                            class_id,
                            fee_type,
                            month,
                            year,
                            total_fee,
                            paid,
                            balance,
                            status,
                            due_date,
                            m.timestamp,
                        ],
                    );
                }
            }
            "grade_records" | "gradeRecords" | "examResults" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    let student_id = v.get("student_id").or_else(|| v.get("studentId")).and_then(|x| x.as_str()).unwrap_or("");
                    let class_id = v.get("class_id").or_else(|| v.get("classId")).and_then(|x| x.as_str()).unwrap_or("");
                    let exam_title = v.get("exam_title").or_else(|| v.get("examTitle")).and_then(|x| x.as_str()).unwrap_or("");
                    let subject = v.get("subject").and_then(|x| x.as_str()).unwrap_or("");
                    let obtained_marks = v.get("obtained_marks").or_else(|| v.get("obtainedMarks")).and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let total_marks = v.get("total_marks").or_else(|| v.get("totalMarks")).and_then(|x| x.as_f64()).unwrap_or(100.0);
                    let grade = v.get("grade").and_then(|x| x.as_str()).unwrap_or("A");

                    let _ = tx.execute(
                        "INSERT OR REPLACE INTO grade_records (id, student_id, class_id, exam_title, subject, obtained_marks, total_marks, grade, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                        params![
                            m.entity_id,
                            student_id,
                            class_id,
                            exam_title,
                            subject,
                            obtained_marks,
                            total_marks,
                            grade,
                            m.timestamp,
                        ],
                    );
                }
            }
            "announcements" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    let title = v.get("title").and_then(|x| x.as_str()).unwrap_or("");
                    let message = v.get("message").and_then(|x| x.as_str()).unwrap_or("");
                    let ann_type = v.get("type").and_then(|x| x.as_str()).unwrap_or("general");
                    let created_by = v.get("created_by").or_else(|| v.get("createdBy")).and_then(|x| x.as_str()).unwrap_or("");
                    let created_by_name = v.get("created_by_name").or_else(|| v.get("createdByName")).and_then(|x| x.as_str()).unwrap_or("");
                    let target_classes_json = if let Some(tc) = v.get("target_classes_json").and_then(|x| x.as_str()) {
                        tc.to_string()
                    } else if let Some(tc_arr) = v.get("targetClasses") {
                        tc_arr.to_string()
                    } else {
                        "[]".to_string()
                    };

                    let _ = tx.execute(
                        "INSERT OR REPLACE INTO announcements (id, title, message, type, created_by, created_by_name, target_classes_json, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![
                            m.entity_id,
                            title,
                            message,
                            ann_type,
                            created_by,
                            created_by_name,
                            target_classes_json,
                            m.timestamp,
                        ],
                    );
                }
            }
            "ledger" | "expenses" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    if m.mutation_type == "DELETE" {
                        let _ = tx.execute("DELETE FROM ledger WHERE id = ?1", params![m.entity_id]);
                    } else {
                        let title = v.get("title").or_else(|| v.get("description")).and_then(|x| x.as_str()).unwrap_or("");
                        let category = v.get("category").and_then(|x| x.as_str()).unwrap_or("general");
                        let amount = v.get("amount").and_then(|x| x.as_f64()).unwrap_or(0.0);
                        let date = v.get("date").and_then(|x| x.as_str()).unwrap_or(&m.timestamp);
                        let description = v.get("description").and_then(|x| x.as_str());
                        let paid_to = v.get("paid_to").or_else(|| v.get("paidTo")).and_then(|x| x.as_str());
                        let payment_method = v.get("payment_method").or_else(|| v.get("paymentMethod")).and_then(|x| x.as_str()).unwrap_or("cash");
                        let receipt_no = v.get("receipt_no").or_else(|| v.get("receiptNo")).and_then(|x| x.as_str());
                        let recorded_by = v.get("recorded_by").or_else(|| v.get("recordedBy")).and_then(|x| x.as_str());
                        let approved_by = v.get("approved_by").or_else(|| v.get("approvedBy")).and_then(|x| x.as_str());

                        let _ = tx.execute(
                            "INSERT OR REPLACE INTO ledger (id, title, category, amount, date, description, paid_to, payment_method, receipt_no, recorded_by, approved_by, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                            params![
                                m.entity_id,
                                title,
                                category,
                                amount,
                                date,
                                description,
                                paid_to,
                                payment_method,
                                receipt_no,
                                recorded_by,
                                approved_by,
                                m.timestamp,
                            ],
                        );
                    }
                }
            }
            "messenger" | "messages" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    if m.mutation_type == "DELETE" {
                        let _ = tx.execute("DELETE FROM messenger WHERE id = ?1", params![m.entity_id]);
                    } else {
                        let channel_id = v.get("channel_id").or_else(|| v.get("channelId")).and_then(|x| x.as_str()).unwrap_or("chan-global-announcements");
                        let sender_id = v.get("sender_id").or_else(|| v.get("senderId")).and_then(|x| x.as_str()).unwrap_or("");
                        let sender_name = v.get("sender_name").or_else(|| v.get("senderName")).and_then(|x| x.as_str()).unwrap_or("");
                        let sender_role = v.get("sender_role").or_else(|| v.get("senderRole")).and_then(|x| x.as_str()).unwrap_or("student");
                        let content = v.get("content").and_then(|x| x.as_str()).unwrap_or("");
                        let message_type = v.get("message_type").or_else(|| v.get("type")).and_then(|x| x.as_str()).unwrap_or("text");
                        let audio_base64 = v.get("audio_base64").or_else(|| v.get("audioBase64")).and_then(|x| x.as_str());
                        let audio_duration_seconds = v.get("audio_duration_seconds").or_else(|| v.get("audioDurationSeconds")).and_then(|x| x.as_f64());
                        let attachment_name = v.get("attachment_name").or_else(|| v.get("attachmentName")).and_then(|x| x.as_str());
                        let attachment_size = v.get("attachment_size").or_else(|| v.get("attachmentSize")).and_then(|x| x.as_str());
                        let attachment_base64 = v.get("attachment_base64").or_else(|| v.get("attachmentBase64")).and_then(|x| x.as_str());
                        let recipient_id = v.get("recipient_id").or_else(|| v.get("recipientId")).and_then(|x| x.as_str());
                        let status = v.get("status").and_then(|x| x.as_str()).unwrap_or("sent");

                        let _ = tx.execute(
                            "INSERT OR REPLACE INTO messenger (id, channel_id, sender_id, sender_name, sender_role, content, message_type, audio_base64, audio_duration_seconds, attachment_name, attachment_size, attachment_base64, recipient_id, status, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                            params![
                                m.entity_id,
                                channel_id,
                                sender_id,
                                sender_name,
                                sender_role,
                                content,
                                message_type,
                                audio_base64,
                                audio_duration_seconds,
                                attachment_name,
                                attachment_size,
                                attachment_base64,
                                recipient_id,
                                status,
                                m.timestamp,
                            ],
                        );
                    }
                }
            }
            "daily_closings" | "dailyClosings" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    let date_string = v.get("date_string").or_else(|| v.get("dateString")).and_then(|x| x.as_str()).unwrap_or("");
                    let opening_cash = v.get("opening_cash").or_else(|| v.get("openingCash")).and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let opening_bank = v.get("opening_bank").or_else(|| v.get("openingBank")).and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let total_income_cash = v.get("total_income_cash").or_else(|| v.get("totalIncomeCash")).and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let total_income_bank = v.get("total_income_bank").or_else(|| v.get("totalIncomeBank")).and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let total_expense_cash = v.get("total_expense_cash").or_else(|| v.get("totalExpenseCash")).and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let total_expense_bank = v.get("total_expense_bank").or_else(|| v.get("totalExpenseBank")).and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let closing_cash = v.get("closing_cash").or_else(|| v.get("closingCash")).and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let closing_bank = v.get("closing_bank").or_else(|| v.get("closingBank")).and_then(|x| x.as_f64()).unwrap_or(0.0);
                    let is_closed = v.get("is_closed").or_else(|| v.get("isClosed")).and_then(|x| x.as_bool()).unwrap_or(false) as i64;
                    let closed_by = v.get("closed_by").or_else(|| v.get("closedBy")).and_then(|x| x.as_str()).unwrap_or("");
                    let closed_at = v.get("closed_at").or_else(|| v.get("closedAt")).and_then(|x| x.as_str()).unwrap_or("");

                    let _ = tx.execute(
                        "INSERT OR REPLACE INTO daily_closings (id, date_string, opening_cash, opening_bank, total_income_cash, total_income_bank, total_expense_cash, total_expense_bank, closing_cash, closing_bank, is_closed, closed_by, closed_at, updated_at)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                        params![
                            m.entity_id,
                            date_string,
                            opening_cash,
                            opening_bank,
                            total_income_cash,
                            total_income_bank,
                            total_expense_cash,
                            total_expense_bank,
                            closing_cash,
                            closing_bank,
                            is_closed,
                            closed_by,
                            closed_at,
                            m.timestamp,
                        ],
                    );
                }
            }
            "activity_logs" | "activityLogs" => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&m.payload_json) {
                    let action = v.get("action").and_then(|x| x.as_str()).unwrap_or("");
                    let user_name = v.get("user").or_else(|| v.get("user_name")).and_then(|x| x.as_str()).unwrap_or("System");
                    let role = v.get("role").and_then(|x| x.as_str()).unwrap_or("system");
                    let log_type = v.get("type").or_else(|| v.get("log_type")).and_then(|x| x.as_str()).unwrap_or("system");
                    let ts = v.get("timestamp").and_then(|x| x.as_str()).unwrap_or(&m.timestamp);

                    let _ = tx.execute(
                        "INSERT OR IGNORE INTO activity_logs (id, action, user_name, role, log_type, timestamp)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                        params![m.entity_id, action, user_name, role, log_type, ts],
                    );
                }
            }
            _ => {}
        }

        // Record into local sync_changelog with monotonic Lamport logical clock advancing
        let sanitized_remote_payload = sanitize_sync_payload(&m.entity_type, &m.payload_json);
        let _ = tx.execute(
            "INSERT INTO sync_changelog (id, entity_type, entity_id, mutation_type, payload_json, device_id, lamport_clock, timestamp, is_synced)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1)",
            params![
                m.id,
                m.entity_type,
                m.entity_id,
                m.mutation_type,
                sanitized_remote_payload,
                m.device_id,
                m.lamport_clock,
                m.timestamp,
            ],
        );

        applied_count += 1;
    }

    tx.commit()?;
    Ok(applied_count)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_test_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;"
        ).unwrap();

        // Run full schema init
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS node_metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                school_id TEXT NOT NULL,
                name TEXT NOT NULL,
                role TEXT NOT NULL,
                password TEXT NOT NULL,
                email TEXT,
                phone TEXT,
                address TEXT,
                class_id TEXT,
                status TEXT DEFAULT 'active',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS classes (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                section TEXT NOT NULL,
                max_students INTEGER DEFAULT 40,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS homework (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                subject TEXT NOT NULL,
                description TEXT,
                class_id TEXT NOT NULL,
                due_date TEXT NOT NULL,
                created_by TEXT NOT NULL,
                teacher_name TEXT NOT NULL,
                total_marks INTEGER DEFAULT 10,
                status TEXT DEFAULT 'active',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS submissions (
                id TEXT PRIMARY KEY,
                homework_id TEXT NOT NULL,
                student_id TEXT NOT NULL,
                student_name TEXT NOT NULL,
                submission_text TEXT,
                marks INTEGER,
                total_marks INTEGER DEFAULT 10,
                feedback TEXT,
                status TEXT DEFAULT 'pending',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS attendance_records (
                id TEXT PRIMARY KEY,
                class_id TEXT NOT NULL,
                date TEXT NOT NULL,
                records_json TEXT NOT NULL,
                marked_by TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS fee_records (
                id TEXT PRIMARY KEY,
                student_id TEXT NOT NULL,
                student_name TEXT NOT NULL,
                class_id TEXT NOT NULL,
                fee_type TEXT NOT NULL,
                month TEXT NOT NULL,
                year TEXT NOT NULL,
                total_fee REAL NOT NULL,
                paid REAL DEFAULT 0,
                balance REAL NOT NULL,
                status TEXT DEFAULT 'pending',
                due_date TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS grade_records (
                id TEXT PRIMARY KEY,
                student_id TEXT NOT NULL,
                class_id TEXT NOT NULL,
                exam_title TEXT NOT NULL,
                subject TEXT NOT NULL,
                obtained_marks REAL NOT NULL,
                total_marks REAL NOT NULL,
                grade TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS announcements (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                message TEXT NOT NULL,
                type TEXT NOT NULL,
                created_by TEXT NOT NULL,
                created_by_name TEXT NOT NULL,
                target_classes_json TEXT,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ledger (
                id TEXT PRIMARY KEY,
                title TEXT,
                category TEXT NOT NULL,
                amount REAL NOT NULL,
                date TEXT NOT NULL,
                description TEXT,
                paid_to TEXT,
                payment_method TEXT,
                receipt_no TEXT,
                recorded_by TEXT,
                approved_by TEXT,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messenger (
                id TEXT PRIMARY KEY,
                channel_id TEXT NOT NULL,
                sender_id TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                sender_role TEXT NOT NULL,
                content TEXT,
                message_type TEXT DEFAULT 'text',
                audio_base64 TEXT,
                audio_duration_seconds REAL,
                attachment_name TEXT,
                attachment_size TEXT,
                attachment_base64 TEXT,
                recipient_id TEXT,
                status TEXT DEFAULT 'sent',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sync_changelog (
                id TEXT PRIMARY KEY,
                entity_type TEXT NOT NULL,
                entity_id TEXT NOT NULL,
                mutation_type TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                device_id TEXT NOT NULL,
                lamport_clock INTEGER NOT NULL,
                timestamp TEXT NOT NULL,
                is_synced INTEGER DEFAULT 0
            );

            CREATE TRIGGER IF NOT EXISTS prevent_root_admin_delete
            BEFORE DELETE ON users
            FOR EACH ROW
            WHEN OLD.school_id IN ('ADM001', 'SUP001')
              OR OLD.role IN ('admin', 'superadmin')
              OR OLD.id IN ('user-root-admin', 'user-superadmin')
            BEGIN
                SELECT RAISE(ABORT, 'CRITICAL SECURITY VIOLATION: Root Admin account is immutable and cannot be deleted.');
            END;

            CREATE TRIGGER IF NOT EXISTS prevent_root_admin_update
            BEFORE UPDATE ON users
            FOR EACH ROW
            WHEN (OLD.id IN ('user-root-admin', 'user-superadmin') OR OLD.school_id IN ('ADM001', 'SUP001'))
              AND (
                NEW.role != OLD.role
                OR LOWER(COALESCE(NEW.status, '')) IN ('inactive', 'archived')
                OR LOWER(COALESCE(CAST(json_extract(CASE WHEN NEW.data_json IS NOT NULL AND json_valid(NEW.data_json) THEN NEW.data_json ELSE '{}' END, '$.is_archived') AS TEXT), '')) IN ('1', 'true')
                OR LOWER(COALESCE(CAST(json_extract(CASE WHEN NEW.data_json IS NOT NULL AND json_valid(NEW.data_json) THEN NEW.data_json ELSE '{}' END, '$.isArchived') AS TEXT), '')) IN ('1', 'true')
              )
            BEGIN
                SELECT RAISE(ABORT, 'CRITICAL SECURITY VIOLATION: Protected Root/Super Admin role or active status cannot be altered.');
            END;
            "
        ).unwrap();

        // Seed Root Admin
        ensure_users_data_json_column(&conn).unwrap();
        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT OR REPLACE INTO users (id, school_id, name, role, password, email, phone, status, updated_at) VALUES 
             ('user-root-admin', 'ADM001', 'Institutional Root Admin', 'admin', 'welcome123', 'admin@blsschool.edu', '0300-0000000', 'active', ?1)",
            params![now],
        ).unwrap();

        conn
    }

    #[test]
    fn test_all_10_institutional_tables_exist() {
        let conn = create_test_conn();
        let expected_tables = vec![
            "users",
            "classes",
            "homework",
            "submissions",
            "attendance_records",
            "fee_records",
            "grade_records",
            "announcements",
            "ledger",
            "messenger",
            "sync_changelog",
        ];

        for tbl in expected_tables {
            let exists: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                    params![tbl],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(exists, "Table '{}' must exist in SQLite schema", tbl);
        }
    }

    #[test]
    fn test_immutable_root_admin_delete_trigger() {
        let conn = create_test_conn();
        let delete_res = conn.execute("DELETE FROM users WHERE school_id = 'ADM001'", []);
        assert!(delete_res.is_err(), "Deleting Root Admin ADM001 must trigger SQL ABORT");

        let now = chrono::Utc::now().to_rfc3339();
        conn.execute(
            "INSERT OR REPLACE INTO users (id, school_id, name, role, password, email, phone, status, updated_at) VALUES
             ('user-superadmin', 'SUP001', 'Platform Super Admin', 'superadmin', 'hashed', 'sup@blsschool.edu', '0300-0000001', 'active', ?1)",
            params![now],
        ).unwrap();
        let delete_sup = conn.execute("DELETE FROM users WHERE id = 'user-superadmin'", []);
        assert!(delete_sup.is_err(), "Deleting Super Admin SUP001 must trigger SQL ABORT");

        let role_chg = conn.execute("UPDATE users SET role = 'student' WHERE id = 'user-root-admin'", []);
        assert!(role_chg.is_err(), "Changing Root Admin role must trigger SQL ABORT");
        let status_chg = conn.execute("UPDATE users SET status = 'inactive' WHERE id = 'user-superadmin'", []);
        assert!(status_chg.is_err(), "Deactivating Super Admin must trigger SQL ABORT");
        let archive_chg = conn.execute(
            "UPDATE users SET data_json = '{\"is_archived\":true}' WHERE id = 'user-root-admin'",
            [],
        );
        assert!(archive_chg.is_err(), "Archiving Root Admin must trigger SQL ABORT");
    }

    #[test]
    fn test_lamport_clock_and_mutations() {
        let conn = create_test_conn();
        let m1 = record_mutation(&conn, "classes", "c-101", "INSERT", r#"{"name":"Class 10","section":"A"}"#).unwrap();
        assert_eq!(m1.lamport_clock, 1);

        let m2 = record_mutation(&conn, "classes", "c-102", "INSERT", r#"{"name":"Class 10","section":"B"}"#).unwrap();
        assert_eq!(m2.lamport_clock, 2);

        let pending = get_pending_sync_mutations(&conn, 0).unwrap();
        assert_eq!(pending.len(), 2);
    }

    #[test]
    fn test_ledger_and_messenger_remote_delta_ingestion() {
        let mut conn = create_test_conn();

        let expense_mutation = SyncMutation {
            id: "mut-exp-001".to_string(),
            entity_type: "ledger".to_string(),
            entity_id: "exp-001".to_string(),
            mutation_type: "INSERT".to_string(),
            payload_json: r#"{"title":"Lab Supplies","category":"Supplies","amount":5000.0,"date":"2026-08-18","paid_to":"Science Corp"}"#.to_string(),
            device_id: "node-remote-1".to_string(),
            lamport_clock: 10,
            timestamp: "2026-08-18T10:00:00Z".to_string(),
        };

        let message_mutation = SyncMutation {
            id: "mut-msg-001".to_string(),
            entity_type: "messenger".to_string(),
            entity_id: "msg-001".to_string(),
            mutation_type: "INSERT".to_string(),
            payload_json: r#"{"channel_id":"chan-faculty-lounge","sender_id":"usr-tea-1","sender_name":"Prof Ahmed","sender_role":"teacher","content":"Meeting at 11 AM","type":"text"}"#.to_string(),
            device_id: "node-remote-2".to_string(),
            lamport_clock: 11,
            timestamp: "2026-08-18T10:05:00Z".to_string(),
        };

        let applied = apply_remote_delta(&mut conn, vec![expense_mutation, message_mutation]).unwrap();
        assert_eq!(applied, 2);

        // Verify ledger record
        let (title, amount): (String, f64) = conn
            .query_row("SELECT title, amount FROM ledger WHERE id = 'exp-001'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(title, "Lab Supplies");
        assert_eq!(amount, 5000.0);

        // Verify messenger record
        let (content, channel_id): (String, String) = conn
            .query_row("SELECT content, channel_id FROM messenger WHERE id = 'msg-001'", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(content, "Meeting at 11 AM");
        assert_eq!(channel_id, "chan-faculty-lounge");
    }

    #[test]
    fn test_user_data_json_migration_and_credential_preservation() {
        let mut conn = create_test_conn();
        let payload = r#"{"id":"usr-tch-1","schoolId":"TCH001","name":"Teacher Ali","role":"teacher","password":"secret","pin":"1234","passwordHash":"pbkdf2$sha256$10000$abcd$1234","pinHash":"pbkdf2$sha256$10000$efgh$5678","parentAccessPassword":"BLS-9988"}"#;
        let sanitized = sanitize_sync_payload("users", payload);
        let parsed: serde_json::Value = serde_json::from_str(&sanitized).unwrap();
        assert!(parsed.get("password").is_none());
        assert!(parsed.get("passwordHash").is_none());
        assert!(parsed.get("pin").is_none());
        assert!(parsed.get("pinHash").is_none());
        assert!(parsed.get("parentAccessPassword").is_none());
        assert_eq!(sanitize_sync_payload("users", "{not-json"), "{}");

        let ingest_payload = r#"{"id":"usr-tch-1","schoolId":"TCH001","name":"Teacher Ali","role":"teacher","password":"","passwordHash":"pbkdf2$sha256$10000$abcd$1234","pinHash":"pbkdf2$sha256$10000$efgh$5678","parentAccessPassword":"BLS-9988"}"#;
        let m1 = SyncMutation {
            id: "mut-usr-1".to_string(),
            entity_type: "users".to_string(),
            entity_id: "usr-tch-1".to_string(),
            mutation_type: "INSERT".to_string(),
            payload_json: ingest_payload.to_string(),
            device_id: "node-remote-1".to_string(),
            lamport_clock: 20,
            timestamp: "2026-08-18T11:00:00Z".to_string(),
        };
        apply_remote_delta(&mut conn, vec![m1]).unwrap();

        let (pwd, data_json): (String, String) = conn
            .query_row(
                "SELECT password, data_json FROM users WHERE id = 'usr-tch-1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(pwd, "", "Must never hardcode welcome123 on synced users");
        let stored_json: serde_json::Value = serde_json::from_str(&data_json).unwrap();
        assert_eq!(stored_json["passwordHash"], "pbkdf2$sha256$10000$abcd$1234");
        assert_eq!(stored_json["pinHash"], "pbkdf2$sha256$10000$efgh$5678");
        assert_eq!(stored_json["parentAccessPassword"], "BLS-9988");

        // Subsequent partial metadata update must preserve existing hashes in data_json
        let m2 = SyncMutation {
            id: "mut-usr-2".to_string(),
            entity_type: "users".to_string(),
            entity_id: "usr-tch-1".to_string(),
            mutation_type: "UPDATE".to_string(),
            payload_json: r#"{"id":"usr-tch-1","schoolId":"TCH001","name":"Teacher Ali Updated","role":"teacher"}"#.to_string(),
            device_id: "node-remote-2".to_string(),
            lamport_clock: 21,
            timestamp: "2026-08-18T11:05:00Z".to_string(),
        };
        apply_remote_delta(&mut conn, vec![m2]).unwrap();
        let updated_json_str: String = conn
            .query_row("SELECT data_json FROM users WHERE id = 'usr-tch-1'", [], |r| r.get(0))
            .unwrap();
        let updated_json: serde_json::Value = serde_json::from_str(&updated_json_str).unwrap();
        assert_eq!(updated_json["name"], "Teacher Ali Updated");
        assert_eq!(updated_json["passwordHash"], "pbkdf2$sha256$10000$abcd$1234");
        assert_eq!(updated_json["pinHash"], "pbkdf2$sha256$10000$efgh$5678");
        assert_eq!(updated_json["parentAccessPassword"], "BLS-9988");
    }
}

