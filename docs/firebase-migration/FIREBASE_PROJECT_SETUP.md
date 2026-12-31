# Firebase Project Setup (`bls-essakhel-erp`)

> **Date:** 2026-12-31 · **Owner Account:** `bls.esakhel@gmail.com` · **Current Plan:** Spark (Free — `$0`)  
> **Architecture:** Option C (`Firebase Auth + Cloud SQL PG + Cloud Run API + RTDB + Storage + FCM + App Check + Secret Manager`)

---

## 1. Project Identity & Registered Applications

| Entity | Verified Value | Status |
|---|---|---|
| **Project Display Name** | `BLS Essakhel ERP` | ACTIVE (Spark) |
| **Project ID** | `bls-essakhel-erp` | Verified via `firebase-tools@16.0.1` |
| **Project Number** | `84408735923` | Verified |
| **Hosting Site** | `bls-essakhel-erp` | Auto-provisioned |
| **Web App** | `BLS Essakhel Web` (`1:84408735923:web:45b8c8970e0abb1c33b8c6`) | **REGISTERED** (no duplicates) |
| **Android App** | `BLS Essakhel Android` (`1:84408735923:android:de897b0f7ef9d1fe33b8c6`) | **REGISTERED** (package `com.bls.school.management`) |
| **`.firebaserc` Alias** | `"staging": "bls-essakhel-erp"` | Created |

---

## 2. Existing Firebase Project References Audit (Zero Blind Replacements)

| Project ID | Where Referenced | Current Role | Phase 3 Action |
|---|---|---|---|
| **`bls-school-system`** | `.env`, `android/app/google-services.json`, `public/firebase-messaging-sw.js`, `src/lib/saas/tenantManager.ts` | **LIVE** production FCM Push & WebRTC RTDB signaling (under `samikhanniazi278@gmail.com`) | **PRESERVED UNTOUCHED** so live app & Android APK keep working |
| **`bls-school-p2p`** | Fallback literals in `src/lib/p2p/firebaseConfig.ts` | Deprecated demo fallback | Flagged via warning in `src/lib/firebase/config.ts` (`deprecatedDemoIds`); clean up during Phase 9 cutover |
| **`bls-school`** | `src/services/firebaseMessaging.ts` | Legacy/duplicate placeholder file | Flagged as deprecated demo ID; remove/consolidate during Phase 9 |
| **`bls-essakhel-erp`** | `.firebaserc`, `.env.staging.example`, `config/firebase/staging/*`, `src/lib/firebase/config.ts` | **NEW Option C Staging Target** | Registered & foundation wired (zero live traffic routed yet) |

---

## 3. Retrieved Client Config Artifacts (Non-Secret vs Gitignored)

- **`config/firebase/staging/google-services.json`** — fetched via `firebase apps:sdkconfig ANDROID` (`exit 0`). Protected by `.gitignore` (`google-services.json`). Live `android/app/google-services.json` was **NOT** overwritten!
- **`config/firebase/staging/web-config.json`** — fetched via `firebase apps:sdkconfig WEB` (`exit 0`). Added explicitly to `.gitignore`.
- **Service-account JSON patterns** (`service-account*.json`, `*-firebase-adminsdk-*.json`) added to `.gitignore`.
- Zero private keys or service-account credentials were downloaded, printed, or committed.
