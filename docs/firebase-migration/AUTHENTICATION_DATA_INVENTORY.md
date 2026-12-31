# Authentication Data Security Inventory (Zero-Exposure Aggregate Only)

> **STRICT COMPLIANCE:** Zero plaintext passwords, password hashes, salts, PINs, emails, phone numbers, or user IDs appear in this document.

---

## 1. Source Distribution (`public.users` = `407` · `auth.users` = `0`)

| Role | Total Active | Archived | Has Email | Has Phone | Shared-Phone Collisions |
|---|---:|---:|---:|---:|---:|
| `superadmin` | **1** | 0 | 1 | 1 | 0 |
| `admin` | **2** | 0 | 2 | 2 | 0 |
| `accountant` | **1** | 0 | 1 | 1 | 0 |
| `parent` | **186** | 0 | **0** | 186 | **11** |
| `student` | **217** | 0 | **0** | 217 | **36** |
| **TOTAL (`public.users`)** | **407** | **0** | **4** | **407** | **47+** *(excl. parent↔student)* |

- **Supabase GoTrue (`auth.users`):** **`0` rows** (unused).
- **Historical Archive (`archive_users_pre_phase1.users`):** **`257` archived rows** (SHA-256 verified inside PG; preserve in encrypted `pg_dump` backup — do NOT import into Firebase Auth!).

---

## 2. Password & PIN Hash Format Summary (Re-Verified)

| Credential Bucket | Exact Count | Format | Firebase Auth `importUsers()` Handling |
|---|---:|---|---|
| Primary PBKDF2 (`100,000` rounds) | **160** | `pbkdf2$sha256$100000$<16B hex salt>$<32B hex key>` (in `data.passwordHash`) | Direct import batch #1 (`PBKDF2_SHA256`, `rounds=100000`, `Buffer.from(hex,'hex')`) |
| Primary PBKDF2 (`10,000` rounds) | **156** | `pbkdf2$sha256$10000$<16B hex salt>$<32B hex key>` (in `data.passwordHash`) | Direct import batch #2 (`PBKDF2_SHA256`, `rounds=10000`) + silent rehash to `100k` |
| Legacy non-prefixed plaintext (`password` col) | **91** | `1` `superadmin` (len 13), `1` `admin` (len 7), `43` `parent` (len 8), `46` `student` (len 10) | **Hash strictly in-memory during Phase 6 TLS export** → `100k` PBKDF2-SHA256, clear plaintext col in Cloud SQL; rotate `superadmin` & `admin` post-cutover |
| Secondary PIN (`data.pinHash`) | **164** | `153` @ `100k` + `11` @ `10k` PBKDF2-SHA256 | Keep server-verified in Cloud SQL only (Firebase Auth stores 1 password/UID) |
| Legacy plaintext `superadmin` PIN (`pin` col) | **1** | Non-prefixed len 4 | Disable PIN on `superadmin` (already blocked by RBAC!) & wipe plaintext col in Cloud SQL |

> **Security Safeguard:** `public.users` rows were **NOT** pulled through MCP SQL output so the `91` plaintext password rows never entered conversation history, logs, or unencrypted disk files.
