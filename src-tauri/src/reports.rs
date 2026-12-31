use rusqlite::{params, Connection, Result};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AcademicSummaryReport {
    pub institution_name: String,
    pub generated_at: String,
    pub total_students: usize,
    pub active_students: usize,
    pub total_teachers: usize,
    pub total_classes: usize,
    pub average_class_size: f64,
    pub class_breakdown: Vec<ClassAcademicRow>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ClassAcademicRow {
    pub class_id: String,
    pub class_name: String,
    pub section: String,
    pub student_count: usize,
    pub active_homework_count: usize,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct FinancialAuditReport {
    pub institution_name: String,
    pub generated_at: String,
    pub total_invoiced: f64,
    pub total_collected: f64,
    pub total_pending: f64,
    pub collection_rate_pct: f64,
    pub records_count: usize,
    pub fee_status_breakdown: Vec<FeeStatusRow>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct FeeStatusRow {
    pub status: String,
    pub count: usize,
    pub total_amount: f64,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct StudentProgressReport {
    pub student_id: String,
    pub student_name: String,
    pub school_id: String,
    pub class_name: String,
    pub total_homework_assigned: usize,
    pub total_homework_submitted: usize,
    pub homework_completion_rate: f64,
    pub total_fee_due: f64,
    pub total_fee_paid: f64,
    pub fee_status: String,
}

pub fn generate_academic_report(conn: &Connection) -> Result<AcademicSummaryReport, String> {
    let mut stmt_users = conn
        .prepare("SELECT role, status FROM users")
        .map_err(|e| e.to_string())?;

    let user_rows = stmt_users
        .query_map([], |row| {
            let role: String = row.get(0)?;
            let status: String = row.get(1)?;
            Ok((role, status))
        })
        .map_err(|e| e.to_string())?;

    let mut total_students = 0;
    let mut active_students = 0;
    let mut total_teachers = 0;

    for u in user_rows {
        if let Ok((role, status)) = u {
            if role == "student" {
                total_students += 1;
                if status == "active" {
                    active_students += 1;
                }
            } else if role == "teacher" {
                total_teachers += 1;
            }
        }
    }

    let mut stmt_classes = conn
        .prepare("SELECT id, name, section FROM classes")
        .map_err(|e| e.to_string())?;

    let class_rows = stmt_classes
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let name: String = row.get(1)?;
            let section: String = row.get(2)?;
            Ok((id, name, section))
        })
        .map_err(|e| e.to_string())?;

    let mut class_breakdown = Vec::new();
    let mut total_classes = 0;

    for c in class_rows {
        if let Ok((class_id, name, section)) = c {
            total_classes += 1;

            let student_count: i64 = conn
                .query_row(
                    "SELECT count(*) FROM users WHERE class_id = ?1 AND role = 'student'",
                    params![class_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);

            let hw_count: i64 = conn
                .query_row(
                    "SELECT count(*) FROM homework WHERE class_id = ?1 AND status = 'active'",
                    params![class_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);

            class_breakdown.push(ClassAcademicRow {
                class_id,
                class_name: name,
                section,
                student_count: student_count as usize,
                active_homework_count: hw_count as usize,
            });
        }
    }

    let avg_class_size = if total_classes > 0 {
        total_students as f64 / total_classes as f64
    } else {
        0.0
    };

    Ok(AcademicSummaryReport {
        institution_name: "BLS Esakhel — 21st Century Skills".to_string(),
        generated_at: chrono::Utc::now().to_rfc3339(),
        total_students,
        active_students,
        total_teachers,
        total_classes,
        average_class_size: (avg_class_size * 10.0).round() / 10.0,
        class_breakdown,
    })
}

// `fee_records` in db.rs has no `payload` or `is_deleted` column, so filter soft-deletes using
// `status != 'deleted'` and the latest matching `sync_changelog` entry (if any).
const ACTIVE_FEE_RECORD_PREDICATE: &str = "LOWER(COALESCE(f.status, '')) != 'deleted'
AND NOT EXISTS (
    SELECT 1
    FROM sync_changelog sc
    WHERE sc.entity_type IN ('fee_records', 'feeRecords')
      AND sc.entity_id = f.id
      AND sc.id = (
          SELECT sc2.id
          FROM sync_changelog sc2
          WHERE sc2.entity_type IN ('fee_records', 'feeRecords')
            AND sc2.entity_id = f.id
          ORDER BY sc2.lamport_clock DESC, sc2.timestamp DESC, sc2.rowid DESC
          LIMIT 1
      )
      AND (
          UPPER(sc.mutation_type) = 'DELETE'
          OR (
              json_valid(sc.payload_json)
              AND (
                  LOWER(COALESCE(CAST(json_extract(sc.payload_json, '$.isDeleted') AS TEXT), '')) IN ('1', 'true')
                  OR LOWER(COALESCE(CAST(json_extract(sc.payload_json, '$.is_deleted') AS TEXT), '')) IN ('1', 'true')
              )
          )
      )
)";

pub fn generate_financial_report(conn: &Connection) -> Result<FinancialAuditReport, String> {
    let query = format!(
        "SELECT f.total_fee, f.paid, f.balance, f.status FROM fee_records f WHERE {}",
        ACTIVE_FEE_RECORD_PREDICATE
    );
    let mut stmt = conn.prepare(&query).map_err(|e| e.to_string())?;

    let fee_rows = stmt
        .query_map([], |row| {
            let total: f64 = row.get(0)?;
            let paid: f64 = row.get(1)?;
            let balance: f64 = row.get(2)?;
            let status: String = row.get(3)?;
            Ok((total, paid, balance, status))
        })
        .map_err(|e| e.to_string())?;

    let mut total_invoiced = 0.0;
    let mut total_collected = 0.0;
    let mut total_pending = 0.0;
    let mut count = 0;

    let mut paid_count = 0;
    let mut paid_amount = 0.0;
    let mut pending_count = 0;
    let mut pending_amount = 0.0;

    for r in fee_rows {
        if let Ok((total, paid, balance, status)) = r {
            count += 1;
            total_invoiced += total;
            total_collected += paid;
            total_pending += balance;

            if status == "paid" {
                paid_count += 1;
                paid_amount += paid;
            } else {
                pending_count += 1;
                pending_amount += balance;
            }
        }
    }

    let rate = if total_invoiced > 0.0 {
        (total_collected / total_invoiced) * 100.0
    } else {
        0.0
    };

    let breakdown = vec![
        FeeStatusRow {
            status: "Fully Paid".to_string(),
            count: paid_count,
            total_amount: paid_amount,
        },
        FeeStatusRow {
            status: "Pending / Partial".to_string(),
            count: pending_count,
            total_amount: pending_amount,
        },
    ];

    Ok(FinancialAuditReport {
        institution_name: "BLS Esakhel Institutional Finance Ledger".to_string(),
        generated_at: chrono::Utc::now().to_rfc3339(),
        total_invoiced,
        total_collected,
        total_pending,
        collection_rate_pct: (rate * 10.0).round() / 10.0,
        records_count: count,
        fee_status_breakdown: breakdown,
    })
}

pub fn generate_student_card(
    conn: &Connection,
    student_id: &str,
) -> Result<StudentProgressReport, String> {
    let (name, school_id, class_id): (String, String, Option<String>) = conn
        .query_row(
            "SELECT name, school_id, class_id FROM users WHERE id = ?1 OR school_id = ?1",
            params![student_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| format!("Student not found: {}", e))?;

    let class_name = if let Some(ref cid) = class_id {
        conn.query_row(
            "SELECT name || ' - ' || section FROM classes WHERE id = ?1",
            params![cid],
            |r| r.get(0),
        )
        .unwrap_or_else(|_| "Unassigned Class".to_string())
    } else {
        "Unassigned Class".to_string()
    };

    let hw_assigned: i64 = if let Some(ref cid) = class_id {
        conn.query_row(
            "SELECT count(*) FROM homework WHERE class_id = ?1",
            params![cid],
            |r| r.get(0),
        )
        .unwrap_or(0)
    } else {
        0
    };

    let hw_submitted: i64 = conn
        .query_row(
            "SELECT count(*) FROM submissions WHERE student_id = ?1",
            params![student_id],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let student_fee_query = format!(
        "SELECT COALESCE(SUM(f.total_fee), 0), COALESCE(SUM(f.paid), 0) FROM fee_records f WHERE f.student_id = ?1 AND {}",
        ACTIVE_FEE_RECORD_PREDICATE
    );
    let (fee_due, fee_paid): (f64, f64) = conn
        .query_row(&student_fee_query, params![student_id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap_or((0.0, 0.0));

    let completion_rate = if hw_assigned > 0 {
        (hw_submitted as f64 / hw_assigned as f64) * 100.0
    } else {
        100.0
    };

    let fee_status = if fee_paid >= fee_due && fee_due > 0.0 {
        "Paid in Full".to_string()
    } else if fee_paid > 0.0 {
        "Partial Payment".to_string()
    } else if fee_due > 0.0 {
        "Unpaid".to_string()
    } else {
        "No Dues".to_string()
    };

    Ok(StudentProgressReport {
        student_id: student_id.to_string(),
        student_name: name,
        school_id,
        class_name,
        total_homework_assigned: hw_assigned as usize,
        total_homework_submitted: hw_submitted as usize,
        homework_completion_rate: (completion_rate * 10.0).round() / 10.0,
        total_fee_due: fee_due,
        total_fee_paid: fee_paid,
        fee_status,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_reports_test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "
            CREATE TABLE users (
                id TEXT PRIMARY KEY,
                school_id TEXT NOT NULL,
                name TEXT NOT NULL,
                role TEXT NOT NULL,
                password TEXT NOT NULL,
                class_id TEXT,
                status TEXT DEFAULT 'active',
                updated_at TEXT NOT NULL
            );
            CREATE TABLE classes (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                section TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE homework (
                id TEXT PRIMARY KEY,
                class_id TEXT NOT NULL
            );
            CREATE TABLE submissions (
                id TEXT PRIMARY KEY,
                student_id TEXT NOT NULL
            );
            CREATE TABLE fee_records (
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
            CREATE TABLE sync_changelog (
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
            ",
        )
        .unwrap();
        conn
    }

    #[test]
    fn excludes_soft_deleted_fee_records_from_reports() {
        let conn = setup_reports_test_db();
        conn.execute(
            "INSERT INTO classes (id, name, section, updated_at) VALUES ('c1', 'Grade 5', 'A', '2027-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO users (id, school_id, name, role, password, class_id, status, updated_at) VALUES ('s1', 'BLS-1', 'Ali', 'student', '', 'c1', 'active', '2027-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        // Active fee
        conn.execute(
            "INSERT INTO fee_records VALUES ('f-active', 's1', 'Ali', 'c1', 'monthly', 'January', '2027', 3000, 1000, 2000, 'partial', '2027-01-10', '2027-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
        // Soft-deleted via status
        conn.execute(
            "INSERT INTO fee_records VALUES ('f-status-del', 's1', 'Ali', 'c1', 'monthly', 'February', '2027', 4000, 0, 4000, 'deleted', '2027-02-10', '2027-01-02T00:00:00Z')",
            [],
        )
        .unwrap();
        // Soft-deleted via sync_changelog payload isDeleted=true
        conn.execute(
            "INSERT INTO fee_records VALUES ('f-log-del', 's1', 'Ali', 'c1', 'monthly', 'March', '2027', 5000, 0, 5000, 'pending', '2027-03-10', '2027-01-03T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sync_changelog VALUES ('m1', 'feeRecords', 'f-log-del', 'UPDATE', '{\"isDeleted\":true}', 'dev1', 10, '2027-01-03T01:00:00Z', 1)",
            [],
        )
        .unwrap();
        // Soft-deleted then restored via newer lamport clock
        conn.execute(
            "INSERT INTO fee_records VALUES ('f-restored', 's1', 'Ali', 'c1', 'monthly', 'April', '2027', 2000, 2000, 0, 'paid', '2027-04-10', '2027-01-04T00:00:00Z')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sync_changelog VALUES ('m2', 'fee_records', 'f-restored', 'UPDATE', '{\"isDeleted\":true}', 'dev1', 11, '2027-01-04T01:00:00Z', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sync_changelog VALUES ('m3', 'fee_records', 'f-restored', 'UPDATE', '{\"isDeleted\":false}', 'dev1', 12, '2027-01-04T02:00:00Z', 1)",
            [],
        )
        .unwrap();

        let fin = generate_financial_report(&conn).unwrap();
        assert_eq!(fin.records_count, 2);
        assert_eq!(fin.total_invoiced, 5000.0);
        assert_eq!(fin.total_collected, 3000.0);
        assert_eq!(fin.total_pending, 2000.0);

        let card = generate_student_card(&conn, "s1").unwrap();
        assert_eq!(card.total_fee_due, 5000.0);
        assert_eq!(card.total_fee_paid, 3000.0);
        assert_eq!(card.fee_status, "Partial Payment");
    }
}
