# Password & PIN Hash Compatibility Analysis

> **Source Verification:** Aggregated directly from live `public.users` (`fudwnaokrqdjjuaiarjb`, 2026-12-31) + [credentialCrypto.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/security/credentialCrypto.ts) + [bls-auth/index.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/supabase/functions/bls-auth/index.ts). **Zero plaintext passwords, hashes, salts, emails, or phone numbers are included.**

---

## 1. Live `public.users` Credential Storage Inventory (`407` Active Users)

> **CRITICAL FINDING #1:** `auth.users` has **`0` rows**. All `407` users store credentials exclusively inside `public.users` (top-level columns `password`, `pin`, `parent_access_password` AND/OR JSONB `data->>'passwordHash'`, `data->>'pinHash'`).

| Role | Primary Password Format (`password` / `data.passwordHash`) | PIN Format (`pin` / `data.pinHash`) | User Count | Firebase `importUsers()` Direct Compatibility |
|---|---|---|---:|---|
| `accountant` | `pbkdf2$sha256$100000` (in `data.passwordHash`) | `pbkdf2$sha256$100000` (in `data.pinHash`) | **1** | **Primary: YES** (`PBKDF2_SHA256`, `rounds=100000`) · PIN: Server-side only |
| `admin` | `pbkdf2$sha256$100000` (in `data.passwordHash`) | empty | **1** | **YES** (`PBKDF2_SHA256`, `rounds=100000`) |
| `admin` | **Non-prefixed plaintext** (`password` col, len 7) | empty | **1** | **Hash in-memory at export** → `PBKDF2_SHA256` (100k) |
| `parent` | `pbkdf2$sha256$100000` (in `data.passwordHash`) | `pbkdf2$sha256$100000` (in `data.pinHash`) | **77** | **Primary: YES** · PIN: Server-side only |
| `parent` | `pbkdf2$sha256$10000` (in `data.passwordHash`) | empty | **64** | **YES** (separate batch: `rounds=10000`) |
| `parent` | **Non-prefixed plaintext** (`password` col, len 8) | empty | **39** | **Hash in-memory at export** → `PBKDF2_SHA256` (100k) |
| `parent` | **Non-prefixed plaintext** (`password` col, len 8) | `pbkdf2$sha256$10000` (in `data.pinHash`) | **4** | **Hash in-memory at export** · PIN: Server-side only |
| `parent` | `pbkdf2$sha256$10000` (in `data.passwordHash`) | `pbkdf2$sha256$10000` (in `data.pinHash`) | **2** | **YES** (separate batch: `rounds=10000`) · PIN: Server-side only |
| `student` | `pbkdf2$sha256$10000` (in `data.passwordHash`) | empty | **88** | **YES** (login disabled; import `disabled: true`) |
| `student` | `pbkdf2$sha256$100000` (in `data.passwordHash`) | `pbkdf2$sha256$100000` (in `data.pinHash`) | **75** | **YES** (login disabled; import `disabled: true`) |
| `student` | **Non-prefixed plaintext** (`password` col, len 10) | empty | **43** | **Hash in-memory at export** (`disabled: true`) |
| `student` | `pbkdf2$sha256$100000` (in `data.passwordHash`) | empty | **6** | **YES** (`disabled: true`) |
| `student` | **Non-prefixed plaintext** (`password` col, len 10) | `pbkdf2$sha256$10000` (in `data.pinHash`) | **3** | **Hash in-memory at export** (`disabled: true`) |
| `student` | `pbkdf2$sha256$10000` (in `data.passwordHash`) | `pbkdf2$sha256$10000` (in `data.pinHash`) | **2** | **YES** (separate batch: `rounds=10000`) (`disabled: true`) |
| `superadmin` | **Non-prefixed plaintext** (`password` col, len 13) | **Non-prefixed plaintext** (`pin` col, len 4) | **1** | **Hash in-memory at export** (recommend immediate post-cutover rotation) |
| **TOTAL** | **`160` @ 100k · `156` @ 10k · `91` plaintext** | **`153` @ 100k · `11` @ 10k · `1` plaintext** | **407** | **100% preservable with zero forced resets** |

> *(Double-check counts: `1+1+77+75+6 = 160` @ `pbkdf2$sha256$100000`; `64+2+88+2 = 156` @ `pbkdf2$sha256$10000`; `1+39+4+43+3+1 = 91` non-prefixed plaintext in `password` column. Sum = `160 + 156 + 91 = 407`!)*

---

## 2. Exact Hash Algorithm Specification vs. Firebase Auth Limit

| Parameter | BLS Existing Format | Firebase Auth `importUsers()` (`PBKDF2_SHA256`) | Match? |
|---|---|---|---|
| Algorithm | `PBKDF2-HMAC-SHA256` | `PBKDF2_SHA256` | **Exact Match** |
| Stored format | ``pbkdf2$sha256$<rounds>$<hexSalt>$<hexDerived>`` | Separate `Buffer` fields (`passwordSalt`, `passwordHash`) | **Exact Match (convert hex → raw bytes!)** |
| Default rounds | **`100,000`** | Max supported: **`120,000`** | **Compatible** |
| Legacy rounds | **`10,000`** | Min `0`, max `120,000` | **Compatible** (separate batch!) |
| Salt length | `16` random bytes (32 hex chars) | Arbitrary raw byte `Buffer` | **Compatible** |
| Derived key length | `32` bytes / 256 bits (64 hex chars) | 32 bytes for SHA-256 | **Compatible** |
| Max batch size | — | `1,000` users per API call (`407` fits in 1 call per round group!) | **Compatible** |

> **CRITICAL IMPLEMENTATION PITFALL:** Do **NOT** pass UTF-8 bytes of the hex strings! Always parse with **`Buffer.from(hexSalt, 'hex')`** and **`Buffer.from(hexDerived, 'hex')`**. Group `100000`-round and `10000`-round users into **two separate `importUsers()` calls** because `rounds` is set per batch option.

---

## 3. Handling the 91 Legacy Plaintext Records Safely (Zero Exposure)

**SECURITY DEFECT DISCOVERED:** `91` live rows still hold non-prefixed values in `public.users.password` (incl. `1` `superadmin`, `1` `admin`, `43` `parent`, `46` `student`), and `1` `superadmin` row has a 4-char plaintext `pin`.

**Safe Zero-Leak Remediation Procedure (During Phase 6 Migration Only — NOT Run Now):**
1. Never print, log, CSV-export, or send plaintext values over unencrypted channels.
2. Inside an isolated, memory-only Node.js migration script connected via Cloud SQL Auth Proxy / TLS:
   - Read each of the `91` rows over TLS.
   - Hash in memory with `PBKDF2-HMAC-SHA256` (`100,000` rounds, 16-byte CSPRNG salt, 32-byte key).
   - Write the hash into Cloud SQL `data->>'passwordHash'` AND set top-level `password = ''`, `pin = ''` **in Cloud SQL** (leaving live Supabase untouched until cutover!).
   - Import the resulting `PBKDF2_SHA256` byte buffers into Firebase Auth (`importUsers()`).
3. On successful first login through Firebase Auth / Cloud Run, Firebase automatically rehashes to Firebase Scrypt transparently — **zero forced resets required** (though rotating `superadmin` & `admin` passwords post-cutover is strongly recommended because they existed in plaintext).

---

## 4. Dual-Credential (`password` + `pin` + `parentAccessPassword`) Handling

Firebase Auth stores **exactly one password hash per UID**. Therefore:
- **Primary Password (`passwordHash`)** → Imported into Firebase Auth (`PBKDF2_SHA256`) for staff accounts with unique emails (`superadmin`, `admin`, `accountant`).
- **Secondary Credentials (`pinHash`, `parentAccessPasswordHash`)** → Stored **strictly** in Cloud SQL PostgreSQL (never exposed in client SELECT responses!), verified server-side by the Cloud Run `/api/auth/login` endpoint using constant-time `PBKDF2-HMAC-SHA256` check, which then mints a **Firebase Custom Token** (`admin.auth().createCustomToken(uid, claims)`).
- **Silent Rehash:** On any successful 10,000-round PIN/password check on Cloud Run, immediately upgrade the stored hash in Cloud SQL to `100,000` rounds.
- **Note on Existing Bug Found:** [serverAuthClient.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/security/serverAuthClient.ts) `changePasswordOnServer()` omits `currentPassword` when calling `bls-auth` `change_password`; fix this in the new Cloud Run client adapter.
