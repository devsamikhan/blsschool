# User & Authentication Migration Strategy

> **Zero User Loss Goal:** All **`407` live users** in `public.users` (`fudwnaokrqdjjuaiarjb`) keep their **exact original `id` (`uid`)**, `school_id`, `reg_no`, `tenant_id`, `role`, `student_ids`, `permissions`, `status`, and login credentials.

---

## 1. Live User Inventory & Collision Audit (2026-12-31)

| Role | Active Count | Archived | Has Email | Has Phone | Has Reg No | Shared-Phone Collisions | Direct Login Allowed? |
|---|---:|---:|---:|---:|---:|---:|---|
| `superadmin` | **1** | 0 | 1 | 1 | 0 | 0 | YES (Password only; PIN disabled) |
| `admin` | **2** | 0 | 2 | 2 | 0 | 0 | YES (Password only; PIN disabled) |
| `accountant` | **1** | 0 | 1 | 1 | 0 | 0 | YES (Password or PIN) |
| `principal` | **0** | 0 | 0 | 0 | 0 | 0 | YES (when created) |
| `vice_principal` | **0** | 0 | 0 | 0 | 0 | 0 | YES (when created) |
| `teacher` | **0** | 0 | 0 | 0 | 0 | 0 | YES (when created) |
| `parent` | **186** | 0 | **0** | 186 | 0 | **11** | YES (Password, PIN, Parent Code, or verified Family Login) |
| `student` | **217** | 0 | **0** | 217 | 217 | **36** | **NO** (record-only; `disabled: true` in Firebase Auth) |
| **TOTAL** | **407** | **0** | **4** | **407** | **217** | **47+** *(excl. parent↔student overlap)* | — |

> **`auth.users` count:** `0`. No Supabase GoTrue users exist to migrate.

---

## 2. Why Pure Firebase Email/Password or Phone Auth Fails — and the Solution

1. **Missing Emails:** `403/407` users (`99%`) have empty `email`.
2. **Shared Phone Numbers:** Families share mobile numbers across parents & siblings (`11` collisions among parents + `36` among students + parent-to-student sharing). Firebase Auth enforces globally unique emails and phone numbers across a project.
3. **5 Distinct Existing Login Flows (`src/lib/api.ts`):**
   - SuperAdmin (`SUP001` / email + password)
   - Root Admin (`ADM001` / alias / email + password)
   - Passwordless Family Login (`phone` + child `regNo` → resolves verified linked parent or virtual `parent-<student.id>` after **H-15** father/CNIC/household check)
   - Parent Portal via Student `regNo`/phone + secret (`password`, `pin`, or `parentAccessPassword`)
   - General match (`schoolId`, `regNo`, `email`, `id`, or normalized phone + secret)

### Target Design: **Server-Verified Firebase Custom Token Architecture**

```mermaid
sequenceDiagram
    participant Client as Web / Android / Desktop
    participant API as Cloud Run /api/auth/*
    participant SQL as Cloud SQL PostgreSQL
    participant FB as Firebase Auth (Admin SDK)

    Client->>API: POST /api/auth/login { identifier, secret, tenantCode }
    API->>API: Persistent rate limit check (auth_rate_limits table)
    API->>SQL: Lookup user in public.users (school_id / reg_no / email / phone)
    API->>API: Verify PBKDF2-SHA256 (passwordHash / pinHash / parentAccessHash)<br/>OR verified Family Login (Phone + RegNo)
    API->>SQL: Silent rehash to 100k rounds if legacy/10k
    API->>FB: admin.auth().createCustomToken(user.id, claims)
    FB-->>API: Signed Firebase Custom Token
    API-->>Client: { customToken, sanitizedUser, mustChangePassword }
    Client->>FB: signInWithCustomToken(customToken)
    FB-->>Client: Firebase ID Token (1h TTL, auto-refreshed)
    Client->>API: All API calls with Authorization: Bearer <ID Token>
```

---

## 3. UID & Custom Claims Mapping

- **Firebase `uid`** = **exact `public.users.id`** (preserves every foreign/logical reference across `fee_records`, `attendance_records`, `exam_results`, `parent_notifications`, `journal_lines`, `activity_logs`!).
- **Staff with unique real emails (`4` users: `superadmin`, `admin` ×2, `accountant`):** Imported via `importUsers()` with their real `email`, exact `uid`, and `PBKDF2_SHA256` hash (`100k` rounds). Supports both native email/password AND `/api/auth/login` Custom Token flow.
- **Parents (`186` users):** Imported via `importUsers()` with **no fake email / no phone collision** (just exact `uid`, `displayName`, and `PBKDF2_SHA256` hash or Custom-Token-only auth). Wait: Firebase Auth allows importing users with `uid` + `customClaims` (without email/phone) for Custom Token sign-in!
- **Students (`217` users):** Keep in Cloud SQL `public.users`; optionally import to Firebase Auth with `disabled: true` (or omit from Auth since direct student login is blocked).
- **Virtual Parents (`parent-<student.id>`):** Do NOT exist in `public.users`; Cloud Run `/api/auth/login` checks the linked student's active/non-archived status and mints a Custom Token with `uid = "parent-" + student.id` and `bls_role: "parent"`.

### Custom Claims (Strictly `< 1,000` Bytes!)
```json
{
  "tenant_id": "bls-esakhel-main",
  "bls_role": "accountant",
  "school_id": "ACC001",
  "must_change_password": false
}
```
> **Important:** Do **NOT** put `student_ids[]` or large `permissions[]` arrays inside Firebase Custom Claims (risk exceeding Firebase's **1,000-byte hard limit**). Look up `student_ids`, `permissions`, and `revokedPermissions` authoritatively inside Cloud SQL PostgreSQL per request!

---

## 4. Session, TTL & Revocation Transition

| Mechanism | Existing (`bls-auth`) | Target (Firebase Auth + Cloud Run) |
|---|---|---|
| Token format | Custom HS256 JWT (`BLS_JWT_SECRET`) | Firebase ID Token (RS256, verified by `admin.auth().verifyIdToken(token, true)`) |
| Token TTL | 12 hours (no silent refresh) | **1 hour** (SDK auto-refreshes seamlessly offline-aware!) |
| Revocation (`session_revoked_before`) | Checked against `iat` ms | `admin.auth().revokeRefreshTokens(uid)` + `checkRevoked: true` + live Cloud SQL `session_revoked_before` check |
| Password change | `bls-auth change_password` | Cloud Run `POST /api/auth/change-password` updates Cloud SQL hash + calls `admin.auth().updateUser(uid, { password })` (if email-linked) + revokes old refresh tokens |
| Existing sessions at cutover | 12h HS256 JWT / local 7-day seal | Clean one-time re-login banner after cutover (`~4` active testers pre-launch; zero disruption) |
| Offline Tauri activation (`bls-activation`) | Ed25519 v2 signed token via HS256 JWT | Cloud Run `POST /api/activation/mint` verifying Firebase ID Token (`BLS_ED25519_PRIVATE_KEY_HEX` in Secret Manager) |
| Rate limiting | Per-isolate `Map` (resets on cold start!) | **Persistent Cloud SQL `auth_rate_limits` table** (`8` attempts / `10` min window) |
