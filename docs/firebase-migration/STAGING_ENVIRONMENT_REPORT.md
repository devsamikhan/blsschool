# Staging Environment & Cloud Infrastructure Readiness Report

> **Important:** Current project `bls-essakhel-erp` is on the **Spark (Free) plan**. Zero paid billing, Cloud SQL instances, or Cloud Run services were provisioned in Phase 3.

---

## 1. Configuration Files Created / Updated

| File | Purpose | Committed / Ignored |
|---|---|---|
| [.firebaserc](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/.firebaserc) | Explicit `"staging": "bls-essakhel-erp"` alias | Trackable |
| [firebase.json](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/firebase.json) | RTDB rules, Storage rules, local emulator ports (`auth:9099`, `database:9000`, `storage:9199`, `ui:4000`) — **NO Firestore** | Trackable |
| [database.rules.json](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/database.rules.json) | Strict default-deny RTDB rules for `sync_ticks` (read-only tenant-scoped), `presence`, `signals` | Trackable |
| [storage.rules](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/storage.rules) | `profile-photos/{tenantId}/{role}/{fileName}` (`<= 512 KB`, JPEG/PNG/WebP, staff-only same-tenant write) | Trackable |
| [.env.example](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/.env.example) | Updated with `VITE_FIREBASE_ENV`, `VITE_FIREBASE_APP_CHECK_SITE_KEY`, `VITE_CLOUD_API_BASE_URL`, `VITE_ENABLE_FIREBASE_STAGING_SDK` (Supabase vars preserved!) | Trackable |
| [.env.staging.example](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/.env.staging.example) | Complete staging env template pointing to `bls-essakhel-erp` (`84408735923`) | Trackable |
| `config/firebase/staging/google-services.json` | Staging Android SDK config (`com.bls.school.management`) | **Gitignored** |
| `config/firebase/staging/web-config.json` | Staging Web SDK config | **Gitignored** |
| [.gitignore](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/.gitignore) | Added `web-config.json`, `service-account*.json`, `*-firebase-adminsdk-*.json` | Trackable |

---

## 2. Cloud Infrastructure Readiness (Option C Prerequisites & Cost)

| Service | Required for Option C? | Works on Spark ($0)? | Paid Prerequisite (Blaze Required) | Estimated Monthly Cost (2 Campuses Launch) |
|---|---|---|---|---|
| **Firebase Authentication** | YES | YES (up to 50k MAU free) | None (avoid SMS MFA) | **`$0.00`** |
| **Firebase Realtime Database** (`sync_ticks` + signaling) | YES | YES (1 GB / 10 GB egress / 100 conn) | Upgrade to Blaze if >100 concurrent | **`$0.00`** |
| **Firebase Cloud Messaging (FCM)** | YES | YES (unlimited) | Need Web Push VAPID key | **`$0.00`** |
| **Firebase App Check** | Recommended | YES (reCAPTCHA v3 / Play Integrity) | Web site key + Android Play Integrity SHA-256 | **`$0.00`** |
| **Cloud SQL for PostgreSQL** (Enterprise PG 15/16) | **YES** | **NO (Blaze required)** | GCP Billing + `sqladmin.googleapis.com` | **`~$16–$19/mo`** (`db-f1-micro` + 10 GiB SSD + backups) |
| **Cloud Run Node/TS API** | **YES** | **NO (Blaze required)** | GCP Billing + `run.googleapis.com` + `artifactregistry.googleapis.com` | **`$0.00`** (within 2M req / 180k vCPU-s free tier) |
| **Firebase Cloud Storage** (`profile-photos`) | YES | **NO** *(Blaze required on new buckets)* | GCP Billing + US region free tier option | **`~$0–$1/mo`** (`<= 512 KB`/photo) |
| **Google Secret Manager** | **YES** | **NO (Blaze required)** | GCP Billing + `secretmanager.googleapis.com` | **`$0.00`** (6 active versions / 10k accesses free) |

> **CRITICAL BILLING DISTINCTION:** **Google Cloud / Firebase Budget Alerts (`$10`, `$25`, `$50`) are NOT hard spending limits!** They only send email/PubSub notifications *after* usage crosses thresholds. To reduce runaway cost risk on Blaze, combine budget alerts with `Cloud Run --max-instances=5`, `pg` pool caps (`max: 5`), App Check, and persistent rate limiting (`auth_rate_limits`).
