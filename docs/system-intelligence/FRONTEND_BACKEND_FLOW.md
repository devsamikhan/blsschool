# Frontend-to-Backend, Auth, RBAC & Realtime Sync Flow (Diagram G)

---

## Diagram G — Authentication, Session & Permission Guard Graph

```mermaid
sequenceDiagram
  actor U as User (Web / EXE / APK)
  participant L as Login.tsx
  participant AC as AuthContext.tsx
  participant API as api.ts (loginUser)
  participant EF as Edge: bls-auth (Optional)
  participant RBAC as rbacEngine.ts
  participant RS as reactiveStore.ts
  participant FCM as fcmPushService.ts

  U->>L: Enter ID/Phone + Secret (+ Campus Code)
  L->>AC: login(schoolId, secret, tenantCode)
  AC->>API: apiLoginUser() [5 tries, 30s-15m lockout]
  alt SuperAdmin / Root Admin
    API-->>API: Password-only PBKDF2 verify (NO 4-digit PIN)
  else Passwordless Family Login
    API-->>API: Phone + Child RegNo (NO secret — merges phone matches!)
  else Standard / Staff / Parent
    API-->>API: PBKDF2-SHA256 (100k) + auto-rehash legacy plaintext
  end
  opt VITE_ENABLE_SERVER_AUTH === 'true'
    AC->>EF: POST login -> HS256 JWT (in-memory only — lost on reload!)
    EF-->>AC: JWT + live DB status/role check
  end
  AC->>AC: Mint bls_session (7d TTL, unkeyed FNV-like seal)
  AC->>RS: initSupabaseCloudSync() + start syncEngine/tauriP2P
  AC->>FCM: registerDevicePushToken(user) -> bls-push Edge Fn
  U->>RBAC: Navigate /role/* -> RequireAuth + RequireModule + hasUserPermission()
```

---

## 1. Complete Role × Permission Matrix (`src/lib/security/rbacEngine.ts:74-184`)

| Permission Key | superadmin | admin | principal | vice_principal | accountant | teacher | parent | student |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `users.view` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | — | — |
| `users.create` | ✅ | ✅ | ✅ | — | — | — | — | — |
| `users.edit` | ✅ | ✅ | ✅ | — | — | — | — | — |
| `users.archive` | ✅ | ✅ | ✅ | — | — | — | — | — |
| `users.reset_credentials` | ✅ | ✅ | ✅ | — | — | — | — | — |
| `users.manage_permissions` | ✅ | ✅ | — | — | — | — | — | — |
| `approvals.review` | ✅ | ✅ | ✅ | — | — | — | — | — |
| `fees.collect` | ✅ | ✅ | — | ✅ | ✅ | — | — | — |
| `fees.waive` | ✅ | ✅ | — | — | — | — | — | — |
| `salary.disburse` | ✅ | ✅ | — | — | ✅ | — | — | — |
| `attendance.unlock` | ✅ | ✅ | ✅ | ✅ | — | — | — | — |
| `reports.export` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | — | — |

> **Note:** No explicit keys exist for `classes.manage`, `exams.manage`, `diaries.manage`, `inventory.manage`, `settings.manage`, `admissions.manage`, or `tenants.manage`. Asymmetric `permissions: []` quirk: empty array grants all defaults for `admin`, zero for non-admin roles (`rbacEngine.ts:551-562`).

---

## 2. Local-First Write & Real-Time Sync Pipeline

```mermaid
flowchart TD
  ACTION["User Action in React Page"] --> API["api.ts -> executeLocalWrite()\n1. assertWriteRoleAllowed()\n2. validateDomainWritePayload()\n3. sanitizeRecordFields()"]
  API --> MUT["reactiveStore.mutate()\n(in-memory cache + Lamport clock)"]
  MUT --> LS["localStorage\nbls_device_tenant_resource\n(sync <=250 rows, 120ms debounce >250)"]
  MUT --> BC["BroadcastChannel\nbls_reactive_store_mesh\n+ bls_lms_events (unscoped!)"]
  MUT --> P2P["Tauri LAN UDP :53530\n(mutate() only; SKIPPED by mutateBatch!)"]
  MUT --> OUT["Supabase Push Queue\n(per resource:id serialization)"]
  OUT -- "Online" --> SB["Supabase Upsert (100-row chunks)"]
  OUT -- "Offline / Error" --> OB["Outbox: bls_supabase_outbox_v1_tenant\n(max 8 retries, 30s-15m backoff -> DLQ 200)"]
  SB --> RT["Supabase Realtime (postgres_changes)\n30s self-echo suppression"]
  RT --> DELTA["applyRemoteDeltaToStorage()\n(LWW updatedAt + attendance isLocked merge)"]
  DELTA --> UI["React Re-render via useEventListener / Query"]
```

---

## 3. Sync & Isolation Details
- **Incremental Cursor:** `updated_at >= cursor - 5min` (`CURSOR_OVERLAP_MS = 300_000`) to avoid missing skewed writes; forced refresh & parent attendance pull full snapshot.
- **Realtime Resilience:** Reconnect backoff `[2s, 5s, 15s, 30s]`, 15s catch-up poll when disconnected, 5-min heartbeat when connected.
- **Parent Scoping (`supabaseSync.ts`):** Blocks 6 sensitive tables (`expenses`, `dailyClosings`, `admissions`, `contactInquiries`, `inventory`, `activityLogs`), strips credential fields, filters `feeRecords`/`submissions`/`examResults`/`parentNotifications`/`attendance` to `studentIds`.
- **Conflict Resolution:** In-memory Lamport clock (lost on reload!) + device wall-clock `updatedAt` LWW. Attendance merge preserves `isLocked` unless explicit newer unlock. Users merge preserves credential hashes non-destructively.
- **Accounting ERP Path:** `erpService.ts` bypasses `reactiveStore` and talks directly to Supabase tables/RPCs (caching locally in `bls_erp_cache_${tenantId}` when offline).
