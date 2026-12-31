# Firebase Security & Authorization Architecture

> **Core Security Mandate:** Zero frontend-only trust. Zero direct client access to PostgreSQL. Zero Admin SDK credentials in browser, Android, or Windows desktop binaries. Replaces all `49/51` permissive Supabase RLS policies (`C-02`) and secures push/activation (`C-01`).

---

## 1. Defense-in-Depth Boundary Layers

```mermaid
flowchart LR
    C["Client (Web/EXE/APK)"] -->|"App Check Token +<br/>Firebase ID Token"| AC["Layer 1: Firebase App Check<br/>& Rate Limits"]
    AC --> MW["Layer 2: Cloud Run Auth Middleware<br/>verifyIdToken(token, true) +<br/>live status / revocation check"]
    MW --> RBAC["Layer 3: Role, Tenant &<br/>Maker-Checker Policy Engine"]
    RBAC --> SQL_RLS["Layer 4: Cloud SQL PG RLS<br/>SET LOCAL app.tenant_id / app.user_role / app.user_id"]
    SQL_RLS --> TRG["Layer 5: Immutable DB Triggers<br/>(Audit, Posted JE, Locked Attendance, Closed Period)"]
```

---

## 2. Supabase RLS → Target Authorization Replacement Matrix

| Table Group (51+2 Tables) | Old Supabase RLS State | Target Cloud Run Guard + Cloud SQL RLS |
|---|---|---|
| `users` | Permissive (`id <> ''`) for `{anon,authenticated}` | **Read:** `superadmin` all; staff own tenant (strips `password*`/`pin*`/`parentAccess*` ALWAYS); `parent` self + linked `student_ids` only. **Write:** `admin`/`superadmin` (or `principal` non-privileged); self limited to safe profile fields (`prevent_user_self_escalation`). |
| `classes`, `teacher_classes`, `homework`, `exam_results` | Permissive (`id <> ''`) | Own tenant; `teacher` writes restricted to assigned `class_id`; `parent` read-only for linked children. |
| `attendance_records` | Permissive (`id <> ''`) | Own tenant; `teacher`/`vp`/`principal`/`admin` (plus `accountant` ONLY for `__TEACHER_ATTENDANCE__`); `parent` receives server-filtered **child-only** rows (no classmates' rows!). Locked register trigger preserved. |
| `fee_records` | Permissive (`id <> ''`) | Own tenant; `admin`/`accountant`/`vp` write (`fees.collect`); `fees.waive` required for paid/partial deletes or waivers; `parent` read-only for linked `student_ids`. |
| `parent_notifications` | Permissive (`id <> ''`) | Own tenant; staff create; `parent` `PATCH` **strictly** `{ isRead, readAt }` on linked `student_ids` (**H-01** preserved!). |
| `expenses`, `daily_closings`, `inventory_items` | Permissive (`id <> ''`) | Own tenant; `parent` **blocked**; `accountant`/`admin`/`superadmin` (`daily_closings` closed-day overwrite guard preserved). |
| `activity_logs`, `accounting_audit_logs` | Permissive (`id <> ''` / `true`) | Append-only DB triggers preserved; read restricted to `admin`/`principal`/`accountant`/`superadmin` within tenant. |
| 26 remaining ERP tables (`journal_entries`, `journal_lines`, `payments`, `payroll_*`, etc.) | Permissive (`qual=true` `{public}`) | Own tenant; `parent`/`teacher`/`student` **blocked**; Maker-Checker enforced (`maker != checker`, `expense_approval_threshold`); posted-JE & closed-period triggers enforced. |
| `saas_plans`, `saas_tenants`, `saas_invoices` | Permissive (`qual=true`) | `saas_plans`: authenticated read / `superadmin` write. `saas_tenants`/`saas_invoices`: own tenant read / `superadmin` write. |
| `app_releases` | Permissive (`qual=true`) | Public/authenticated read-only (OTA checks); **`superadmin`-only** write. |
| `device_push_tokens` | Fail-open `COALESCE(jwt, col)` | Server-only (`bls-push` replacement): `register` requires `userId === decodedToken.uid`; `send` requires `STAFF_SEND_ROLES` + same tenant. |
| `campus_id_counters`, `user_sessions`, `auth_rate_limits`, `user_approval_requests` | Deny-all / missing in live DB | **Zero direct client access** — Cloud Run internal queries only. |

---

## 3. Firebase Storage Rules (`profile-photos`)

```javascript
rules_version = '2';
service firebase.storage {
  match /b/{bucket}/o {
    match /profile-photos/{tenantId}/{role}/{fileName} {
      // Read: public or authenticated campus asset (matches existing Supabase public bucket)
      allow read: if true;
      // Write: authenticated staff in SAME tenant (or superadmin), image <= 512 KB
      allow write: if request.auth != null
        && (request.auth.token.bls_role == 'superadmin'
            || (request.auth.token.tenant_id == tenantId
                && request.auth.token.bls_role in ['admin', 'principal', 'vice_principal', 'accountant', 'teacher']))
        && request.resource.size <= 512 * 1024
        && request.resource.contentType.matches('image/(jpeg|png|webp)');
    }
  }
}
```

## 4. Firebase RTDB Security Rules (Signaling + Zero-PII `sync_ticks`)

```json
{
  "rules": {
    "tenants": {
      "$tenantId": {
        "sync_ticks": {
          ".read": "auth != null && (auth.token.bls_role == 'superadmin' || auth.token.tenant_id == $tenantId)",
          ".write": false
        },
        "presence": {
          "$userId": {
            ".read": "auth != null && (auth.token.bls_role == 'superadmin' || auth.token.tenant_id == $tenantId)",
            ".write": "auth != null && auth.uid == $userId && (auth.token.bls_role == 'superadmin' || auth.token.tenant_id == $tenantId)"
          }
        },
        "signals": {
          "$userId": {
            ".read": "auth != null && auth.uid == $userId",
            ".write": "auth != null && (auth.token.bls_role == 'superadmin' || auth.token.tenant_id == $tenantId)"
          }
        }
      }
    }
  }
}
```

## 5. Secrets, App Check & Client Hygiene

- **Google Cloud Secret Manager** stores: Cloud SQL DB credentials, `BLS_ED25519_PRIVATE_KEY_HEX`, `BLS_PUSH_SECRET` (if internal webhook caller remains), and Firebase Admin uses **Application Default Credentials (ADC)** attached to the Cloud Run service account (zero downloaded JSON key files!).
- **Firebase App Check:** Enforce reCAPTCHA v3 / Enterprise (Web), Play Integrity (Android), and optional debug token / graceful bypass header for Tauri WebView2 if App Check attestation is unsupported on Windows desktop.
- **Credential Stripping:** Cloud Run API responses **always** run `sanitizeUserPayload()` (never returning `password`, `passwordHash`, `pin`, `pinHash`, `parentAccessPassword`, or `parentAccessPasswordHash`).
- **Tauri CSP (`src-tauri/tauri.conf.json`):** Replace `*.supabase.co` with the exact Cloud Run API domain + `*.firebaseio.com` + `*.firebasestorage.app` + `*.googleapis.com` + `identitytoolkit.googleapis.com` + `securetoken.googleapis.com`.
