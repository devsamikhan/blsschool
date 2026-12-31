# Phase 3 Blockers & Prerequisites Before Paid Provisioning

> **Hard Stop Active:** No Blaze billing enabled, no paid Cloud SQL / Cloud Run / Storage resources created, no users or DB records migrated, live Supabase untouched.

---

## 1. Billing-Gated Blockers (Require Explicit Owner Authorization)

| Blocker | Service Blocked | Why Required | Action Needed from Owner |
|---|---|---|---|
| **B-01** | **Firebase Blaze Plan** | Required for Cloud SQL PG, Cloud Run, Firebase Storage (new buckets), and Secret Manager | Upgrade `bls-essakhel-erp` at https://console.firebase.google.com/project/bls-essakhel-erp/usage/details |
| **B-02** | **Cloud SQL Instance (`~$16–$19/mo`)** | Hosts the 51+2 PostgreSQL tables (`42` FKs, `552` CHECKs, `28` triggers, `20` RPCs) | Approve region (`asia-south1` Mumbai recommended for Pakistan latency) + machine tier (`db-f1-micro` launch) |
| **B-03** | **Budget Alerts vs Hard Caps** | Budget alerts (`$10`/`$25`/`$50`) are **NOT spending caps** | Confirm acceptance of pay-as-you-go billing with `Cloud Run max-instances=5` + App Check protections |

---

## 2. Non-Billing Configuration / Cleanup Prerequisites

| ID | Item | Details |
|---|---|---|
| **P-01** | **Web Push VAPID Key** | Generate Web Push certificate in `bls-essakhel-erp` Console → Cloud Messaging → set `VITE_FIREBASE_VAPID_KEY` |
| **P-02** | **Unused Project Cleanup** | `elliptical-enterprise-2pthm` (`371199444125`) still exists under `bls.esakhel@gmail.com` (delete in Console if undesired) |
| **P-03** | **App Check Keys** | Register reCAPTCHA v3 site key (Web) & Play Integrity SHA-256 fingerprint (Android release keystore) |
| **P-04** | **RTDB & Storage Console Activation** | Create default RTDB instance & Storage bucket in `bls-essakhel-erp` Console before running `firebase deploy --only database,storage -P staging` |
| **P-05** | **Firebase MCP Refresh** | Refresh Antigravity MCP Servers UI so the configured `firebase` MCP server finishes loading |
| **P-06** | **Pre-Existing `android/app/google-services.json`** | Still points to live `bls-school-system` (intentionally untouched until Phase 12!). Swap with `config/firebase/staging/google-services.json` only on a staging branch/build flavor |
| **P-07** | **Orphan Records & Legacy Plaintext Passwords** | `4` orphaned `eman`/`saim` rows + `91` plaintext `public.users.password` rows remain untouched in live Supabase until approved Phases 6–8 |
