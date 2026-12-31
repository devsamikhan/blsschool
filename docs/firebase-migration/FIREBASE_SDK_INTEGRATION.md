# Firebase SDK Integration Layer Documentation

> **Additive & Non-Breaking:** All modules live under `src/lib/firebase/` and reuse the already-installed `firebase` `^12.17.1` package (**zero new dependencies added**). The live application continues running on Supabase + existing FCM/RTDB untouched.

---

## 1. Module Inventory (`src/lib/firebase/`)

| Module | Exports & Responsibility | Safety Guarantees |
|---|---|---|
| [config.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/firebase/config.ts) | `STAGING_PROJECT_IDENTIFIERS`, `KNOWN_FIREBASE_PROJECTS`, `resolveFirebaseClientConfig()`, `resolveFirebaseEnvironment()`, `getFirebaseRuntimeMeta()`, `isTestRuntime()` | Strictly env-driven (`import.meta.env`); **no** demo fallback (`bls-school-p2p`/`bls-school`); flags missing VAPID key & deprecated IDs |
| [app.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/firebase/app.ts) | `BLS_FIREBASE_APP_NAME` (`'bls-erp-foundation'`), `isFirebaseSdkConfigured()`, `getFirebaseFoundationApp()`, `resetFirebaseFoundationApp()` | Named singleton prevents duplicate-app collision with legacy `p2p/firebaseConfig.ts`; auto-disabled in Vitest unless overridden |
| [auth.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/firebase/auth.ts) | `getFirebaseFoundationAuth()`, `signInWithFirebaseCustomToken()`, `getFirebaseIdToken()`, `signOutFirebaseFoundation()`, `subscribeFirebaseAuthState()` | Supports Option C Custom Token flow (preserving all 407 UIDs, dual Password+PIN, Family Login); never logs tokens or passwords |
| [database.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/firebase/database.ts) | `buildSyncTickPath()`, `buildPresencePath()`, `buildSignalPath()`, `getFirebaseFoundationRtdb()`, `getSyncTickRef()` | Sanitizes path segments against `.#$[]/` injection; isolates zero-PII `sync_ticks` from WebRTC `presence`/`signals` |
| [storage.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/firebase/storage.ts) | `PROFILE_PHOTOS_MAX_BYTES` (`512 KB`), `PROFILE_PHOTOS_ALLOWED_MIME`, `buildProfilePhotoStoragePath()`, `validateProfilePhotoFile()`, `getFirebaseFoundationStorage()`, `getProfilePhotoRef()` | Blocks path traversal (`..`); enforces JPEG/PNG/WebP + 512 KB limit matching `storage.rules` |
| [messaging.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/firebase/messaging.ts) | `getFirebaseFoundationMessaging()`, `isWebFcmVapidReady()` | Safe `isSupported()` check; leaves active `fcmPushService.ts` untouched |
| [appCheck.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/firebase/appCheck.ts) | `getFirebaseFoundationAppCheck()` | Safe no-op in Node/Vitest, Tauri Desktop WebView2 (uses Ed25519 device binding), or when site key is unset |
| [index.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/lib/firebase/index.ts) | Barrel re-export | Single import surface (`@/lib/firebase`) |

---

## 2. Authentication Strategy Alignment (407 Existing Users — Zero Imports Executed)

- **No users imported in Phase 3.**
- Preserves exact `public.users.id` as Firebase `uid`.
- Handles: `160` @ `100k` PBKDF2-SHA256 + `156` @ `10k` PBKDF2-SHA256 (separate `importUsers()` batches, hex → raw `Buffer`), `91` legacy plaintext passwords (hash strictly in-memory during Phase 6 TLS export — never stored in repo or Firebase plaintext!), `403` missing emails + `47+` shared phones (server-minted Custom Tokens!), dual Password+PIN credentials, and `< 1 KB` Custom Claims (`tenant_id`, `bls_role`, `school_id`).
- Pre-existing `serverAuthClient.ts` (`changePasswordOnServer` omitting `currentPassword`) and `launchConfig.ts` (`e.payload` vs `e.item`) fixes remain scheduled for Phase 9 integration.

---

## 3. Unit Test Coverage

- Added [firebase_staging_sdk.test.ts](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/src/test/firebase_staging_sdk.test.ts) (**6 tests**): staging IDs pinned, test-runtime safety, named singleton lifecycle, env classification & demo warning, RTDB path sanitization, and Storage MIME/size/traversal validation.
