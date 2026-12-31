# Storage Backup Inventory & Security Finding

> **Snapshot UTC:** `2026-12-31 02:35:54 UTC` · **Source:** Supabase `storage.buckets` & `storage.objects`

---

## 1. Bucket Inventory

| Bucket ID | Public? | Size Limit | Allowed MIME Types | Object Count | Total Bytes | Backup Required? |
|---|---|---|---|---:|---:|---|
| **`profile-photos`** | **`true`** | `524,288` bytes (`512 KB`) | `image/jpeg`, `image/png`, `image/webp` | **`0`** | **`0`** | Nothing to download yet *(0 files exist!)* |

## 2. CRITICAL Security Finding on Live Supabase Storage Policies

All **4** `storage.objects` policies on `profile-photos` are granted to **`{public}`** with **zero authentication or tenant check**:

| Policy | Command | Roles | Current Predicate | Risk |
|---|---|---|---|---|
| `profile_photos_public_read` | `SELECT` | `{public}` | `(bucket_id = 'profile-photos')` | Intended for public avatars (note privacy rule: avoid private student docs here!) |
| `profile_photos_insert` | `INSERT` | `{public}` | bucket + regex path only | **HIGH:** Anyone unauthenticated can upload arbitrary images |
| `profile_photos_update` | `UPDATE` | `{public}` | bucket + regex path only | **CRITICAL:** Anyone unauthenticated can overwrite existing photos |
| `profile_photos_delete` | `DELETE` | `{public}` | `(bucket_id = 'profile-photos')` | **CRITICAL:** Anyone unauthenticated can delete all profile photos |

**Target Fix Already Prepared in Phase 3:** [storage.rules](file:///c:/Users/Latif%20Ullah%20Khan/Documents/blsschool-main%20-%20Copy/storage.rules) restricts `write` (`create`/`update`/`delete`) strictly to authenticated same-tenant staff (or `superadmin`), `<= 512 KB`, and `image/(jpeg|png|webp)`. *(Do NOT modify live Supabase Storage policies during Phase 4 read-only phase.)*
