# BLS School Management System — `v2.2.10` QA Re-Test Pack

> **Target Launch:** January 1, 2027 | **Build:** `v2.2.10` (`20210`) | **Campus:** `bls-esakhel-main`  
> **GitHub Release:** https://github.com/devsamikhan/blsschool/releases/tag/v2.2.10  
> **Excel Tracker:** `QA_TESTING_PACK_v2.2.10/BLS_School_v2.2.10_ReTest_Tracker.xlsx`

## Ground Rules
1. Never delete real student/parent accounts. Prefix test records with `[QA-TEST]`.
2. Re-test **Section 1 (All 9 `v2.2.9` → `v2.2.10` Fixed Bugs)** FIRST.
3. Run **Section 2 (13 Real-Device / Hardware / Live-Network Checks)** on actual phone/PC/printer/camera hardware.
4. Keep `Cash Box` and `Bank Deposit` as the only wallet modes; restore `Annual Charges = INACTIVE` before January 1, 2027.

---

## 1. `v2.2.9` → `v2.2.10` Bug Re-Verification Matrix (9 Fixed Failures)

| ID | TC | Root Cause / Area | Location | Previous Failure (`v2.2.9`) | Re-Test Steps (`v2.2.10`) | Expected Result |
|---|---|---|---|---|---|---|
| V229-001 | FIN-01 | RC1 — Launch Filter | `CommandPalette` (Ctrl+K) | Pre-launch Dec-2026 Fee Vouchers appeared in global search & cached recents. | 1. As Admin/Accountant/VP press Ctrl+K.<br>2. Search `BLS-2026` or a Dec-2026 regular voucher.<br>3. Check `Recent` after reload. | Pre-launch Dec-2026 regular vouchers hidden everywhere; Jan-2027+ and Feb-2027 advances show normally. |
| V229-002 | ATT-06 | RC1 — Launch Filter | `VicePrincipalDashboard` | Missing launch filter + read non-existent `amount`/`paidAmount` (showed `Rs 0` or mismatched Fees page). | 1. Login as `vice_principal`.<br>2. Compare Dashboard `Invoiced`, `Collected`, `Pending`, and voucher count with VP Fee Collection page. | Exact match with VP Fees page (`reconcileFeeTotals`); pre-launch Dec-2026 fees excluded. |
| V229-003 | UX-06 | RC1 — Launch Filter | `UserProfileDrawer` | Profile drawer snapshot inflated `Total Billed` / `Pending` / voucher count with Dec-2026 records. | 1. As Admin search a student with both Dec-2026 & Jan-2027 bills.<br>2. Open Profile Drawer.<br>3. Check financial snapshot numbers. | Only Jan-2027+ vouchers counted (excludes pre-launch Dec-2026 regular bills). |
| V229-004 | SEC-01 | RC1 — Launch Filter | `ParentDashboard` & `StudentFees` | Pre-launch Dec-2026 bills leaked into parent/student due summaries, child pills, and voucher tables. | 1. Login as Parent / Student with both Dec-2026 & Jan-2027 fees.<br>2. Check Dashboard due KPI, child pills, grid & table views. | Pre-launch Dec-2026 bills hidden; advance credits targeting >= Jan-2027 preserved & excluded from billable KPIs. |
| V229-005 | FIN-06 | RC2 — GL Sync & ERP | `erpService.ts` / `AccountantErpHub` | Dec-2026 payments on Jan-2027 monthly challans stayed `pending GL sync` and `Sync GL` falsely toasted `already in sync`. | 1. Record a full + partial Jan-2027 monthly fee dated in Dec 2026 (plus Feb-2027 advance).<br>2. Open `/accountant/erp` and check pending sync count.<br>3. Click `Sync GL` if pending.<br>4. Hard-refresh browser. | All 3 balanced JEs (`Debit = Credit`) retained in `filterBundleByLaunch`; pending count drops to `0`; zero false `already in sync`. |
| V229-006 | FIN-12 | RC2 — GL Sync & ERP | `AccountantErpHub` Header & Summary | Header badge showed green `Balanced` even with pending sync; `Total Income` and `Unpaid Fees` showed `Rs 0`. | 1. With unposted fee records, check ERP header badge.<br>2. Run `Sync GL` and re-check header badge + Summary cards.<br>3. Compare with Accountant Reports. | Shows amber `Sync Pending (N)` while unposted; `Balanced` only when Trial Balance balanced AND `0` pending. `Total Income`, `Cash & Bank`, and `Unpaid Fees` reconcile with Reports. |
| V229-007 | FIN-07 | Surgical — Challan Math | `FeeVoucherModal` & `bulkChallanPrinter` | Overpaid account showed `SETTLED Rs 0` instead of `+CREDIT Rs 500`; partial voucher added late fine to gross fee (`2,800`) instead of remaining due (`1,800`). | 1. Open overpaid Jan-2027 challan (Rs 3,000 on Rs 2,500) in 2xA5, A4, 80mm.<br>2. Open partial challan (Rs 1,000 paid on Rs 2,500, Rs 300 late fine).<br>3. Check WhatsApp/SMS balance text. | Overpaid displays `+CREDIT` / `+ Rs 500` across all 3 formats. Partial `After Due` = `Rs 1,800` (`1,500 + 300`). Message shows accurate balance direction & amount. |
| V229-008 | FIN-08 | Surgical — Honest WA/SMS | `FeeVoucherModal` & `nativePdfShare` | WhatsApp share claimed success even when popup blocked; sent immediately with no recipient/message preview. | 1. Click `WHATSAPP PDF` or `SMS` in `FeeVoucherModal`.<br>2. Inspect inline preview (channel, recipient, phone, message).<br>3. Cancel, then re-open and test with popups blocked vs allowed. | Inline preview shows exact recipient + text before launching. If popup blocked, shows honest warning toast (never claims `WhatsApp opened`). |
| V229-009 | ATT-04 / WA-04 | Surgical — Report & WA Bulk | `AdminQrAttendance`, `PrincipalAttendance`, `WhatsAppBulkBroadcast`, `AdminBulkOps` | Admin Daily A4 Report had silent failure + hardcoded `"Brainiacs Learning School"`; WA Bulk retained stale valid phone after editing student+parent to junk. | 1. After 9:30 AM click `View Daily A4 Report` as Admin; check school name on Principal absentee template.<br>2. In WA Bulk verify a valid student is listed; edit student+parent phone to `123`; switch back to `whatsapp` tab. | Admin A4 Report downloads `.html` fallback or shows error toast (uses tenant `schoolName`). Principal template uses tenant `schoolName`. WA Bulk immediately drops stale valid phone. |

---

## 2. Go-Live Hardware & Live-Network Checklist (13 Checks)

Execute on real devices before approving **GO** for **January 1, 2027**:
1. Windows EXE (`v2.2.10`) fresh install + auto-updater check from `v2.2.9` → `v2.2.10`.
2. Android APK (`v2.2.10`) install over `v2.2.9` (data preserved) + download/open PDF.
3. 2 Online Devices real-time user sync (`Device 1` adds/edits → `Device 2` reflects without reload).
4. 2 Online Devices simultaneous Student Admission (atomic IDs — zero duplicate Reg No / STU / PAR).
5. Admin Force Logout (`Revoke All Active Sessions`) kicks active `Device 2` session within 5–10s.
6. Online JPEG/PNG Profile Photo upload → Supabase Storage `profile-photos` URL + zero Base64 bloat.
7. Offline admission with photo fallback + reconnect outbox sync.
8. Physical CR80 Student ID Card print (front logo/full name, back pure white QR) + scan printed card.
9. Live camera QR scan (5:00–9:29 AM PKT) + speaker audio `"Welcome"` only + duplicate-scan block.
10. USB barcode/QR wedge scanner scan test.
11. Teacher QR Card scan (5:00–9:29 AM PKT) + Pay Slip math (`1` free leave, `>=2` deducted at `pay / 30`).
12. Real Android WhatsApp app deep-link & SMS app fallback on absent student + fee challan share.
13. Windows Desktop `tauri` WhatsApp Web redirect + local PDF save & open folder flow.
