# Cost & Scalability Analysis (Verified Unit Pricing + Documented Assumptions)

> **Transparency Note:** Official Google Cloud / Firebase unit rates below were verified via public pricing docs (2026). Total monthly bills are **estimates** strictly tied to the workload assumptions stated — actual invoices depend on region (`asia-south1` vs `us-central1`), egress, HA choices, and exchange rates.

---

## 1. Verified Official Unit Pricing Baseline

| Service | Free Tier / Included Quota | Paid Rate (Over Free Tier) |
|---|---|---|
| **Firebase Authentication (Identity Platform)** | **50,000 MAU/month** (Email/Password, Custom Token, Social) | Tier 1: `$0.0055`/MAU beyond 50k *(SMS MFA billed per SMS — NOT used here!)* |
| **Cloud SQL for PostgreSQL (Enterprise)** | 90-day trial on default SQL Connect micro (standard GCP Cloud SQL billed hourly) | `db-f1-micro` (~1 vCPU, 0.614 GiB): **`~$8–$10/mo`** compute (`~$16–$18/mo` w/ 10 GiB SSD) · `db-g1-small` (~1 vCPU, 1.7 GiB): **`~$25–$26/mo`** compute (`~$27–$30/mo` w/ 10 GiB SSD) · SSD **`~$0.17/GiB-mo`** · Backups **`~$0.08/GiB-mo`** · HA **doubles** compute + storage |
| **Google Cloud Run (Request-based)** | **180,000 vCPU-s**, **360,000 GiB-s**, **2,000,000 req/mo** | `~$0.000024`/vCPU-s · `~$0.0000025`/GiB-s · `$0.40`/M req |
| **Firebase RTDB (Blaze — signaling + ticks)** | Spark free: 1 GB storage, 10 GB/mo egress, 100 concurrent *(on Blaze, free tier applies via Spark/base quotas)* | `$5.00`/GB storage · `$1.00`/GB egress · up to 200k concurrent connections |
| **Firebase Cloud Storage (Blaze)** | US regions (`us-central1`/`us-east1`/`us-west1`) include free tier; non-US bills immediately | **`~$0.026`/GiB-mo** storage · **`~$0.12`/GiB** download egress |
| **Firebase Cloud Messaging (FCM)** | Unlimited | **`$0.00`** |
| **Firebase App Check & Secret Manager** | Generous free tiers (SM: 6 active secret versions + 10k accesses/mo free) | Negligible (`< $1/mo`) |
| **Cloud Firestore (for Option B comparison only)** | 50k reads/day, 20k writes/day, 1 GiB storage, 10 GiB/mo egress | `~$0.03`/100k reads · `~$0.09`/100k writes · `~$0.18`/GiB-mo storage |

---

## 2. Realistic Workload Scenarios & Estimated Monthly Cost (Option C)

| Dimension | Scenario 1: Launch (2 Campuses — Today) | Scenario 2: Growing SaaS (10 Campuses) | Scenario 3: Scale (50 Campuses) |
|---|---|---|---|
| **Students / Users (MAU)** | 217 students · ~200 active users/mo | ~3,000 students · ~2,500 active users/mo | ~15,000 students · ~12,000 active users/mo |
| **DB Storage + Backups** | `< 1 GiB` (provision 10 GiB SSD) | ~10 GiB SSD + 10 GiB backup | ~40 GiB SSD + 40 GiB backup |
| **API Requests / Month** | ~100k – 300k | ~2M – 4M | ~15M – 25M |
| **RTDB Signaling + `sync_ticks`** | `< 50 MB` egress | `< 1 GB` egress | ~3–5 GB egress |
| **Profile Photos (`≤ 512 KB` each)** | `0 MB` now (`~110 MB` max at 217 photos) | `~1.5 GB` storage, `~5 GB` egress | `~7.5 GB` storage, `~25 GB` egress |
| **Cloud SQL Instance** | `db-f1-micro` zonal (single node) | `db-g1-small` zonal (+ PITR) | `db-custom-2-7680` **Regional HA** |
| **Firebase Auth** | `$0.00` | `$0.00` | `$0.00` (still well under 50k MAU!) |
| **Cloud Run API** | `$0.00` (within free tier) | `~$0–$3/mo` | `~$10–$25/mo` |
| **Cloud SQL (Compute + SSD + Backup)** | **`~$16–$19/mo`** | **`~$29–$35/mo`** | `~$140–$220/mo` *(HA doubled)* |
| **RTDB + Storage + SM + FCM** | **`~$0–$1/mo`** | **`~$1–$3/mo`** | **`~$6–$12/mo`** |
| **Estimated Total / Month** | **`~$16–$20 / mo`** | **`~$30–$41 / mo`** | **`~$156–$257 / mo`** |

> **Cost-Control Recommendation:** Set Google Cloud **Budget Alerts** at **`$10`**, **`$25`**, and **`$50`** immediately when upgrading the Firebase project to Blaze, cap Cloud Run `max-instances=5` to prevent runaway bills, and keep `profile-photos` compressed (`≤ 512 KB` client-side enforcement already built!).

---

## 3. Scalability & Bottleneck Notes

- **First Bottleneck:** `db-f1-micro` (`0.614 GiB` RAM, ~25 max PG connections) is fine for 2–5 campuses with `pg` connection pooling (`max: 5–10` per Cloud Run instance), **not** 20+ campuses. Scale vertically to `db-g1-small` / `db-custom-1-3840` + PgBouncer or Cloud Run `max-instances` cap before onboarding 10+ schools.
- **Latency:** Provision Cloud SQL + Cloud Run in **`asia-south1` (Mumbai)** for lowest RTT to Pakistan (~40–80ms vs ~150–250ms in `us-central1` or `ap-northeast-2`).
- **Compare vs Supabase:** Supabase Pro is `$25/mo` flat (with micro DB included); Option C at Launch (`~$16–$20/mo`) is slightly cheaper or comparable, while adding enterprise IAM, Secret Manager, App Check, zero-PII RTDB sync ticks, and native Google Cloud SQL PITR.
