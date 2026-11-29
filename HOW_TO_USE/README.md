# 📚 BLS School Management System — Complete User Guides Index

Welcome to the official user manual and role-by-role operation guide for the **BLS School Decentralized Local-First School Management System (Tauri v2 + Rust + React/TypeScript)**.

---

## 🧭 Directory of Guides

| # | Guide File | Target Audience | Primary Focus & Capabilities |
|---|---|---|---|
| **00** | [00_SYSTEM_OVERVIEW_&_NETWORKING.md](./00_SYSTEM_OVERVIEW_&_NETWORKING.md) | **All Users & IT Admins** | Zero-Central-Database, Offline LAN Discovery (UDP 53530), WAN WebRTC, P2P Delta Sync, Cryptographic Activation. |
| **01** | [01_ADMIN_GUIDE.md](./01_ADMIN_GUIDE.md) | **Institutional Root Admin** | Device Provisioning, QR Token Generation, User/Class Management, Network Topology Monitoring, Clean Slate Resets. |
| **02** | [02_PRINCIPAL_GUIDE.md](./02_PRINCIPAL_GUIDE.md) | **School Principal** | Executive Oversight, Teacher Assignments, Academic Analytics, Exam Results Audit, School Announcements, Inquiries. |
| **03** | [03_TEACHER_GUIDE.md](./03_TEACHER_GUIDE.md) | **Faculty & Teachers** | Live Attendance Capture, Homework Creation & Grading, Exam Marks Entry, Digital Classroom Diaries, Student Roster. |
| **04** | [04_STUDENT_GUIDE.md](./04_STUDENT_GUIDE.md) | **Students & Scholars** | Homework Tracking & Submission, Notice Bulletin, Fee Voucher Viewing & Printing, Results & Performance KPI. |
| **05** | [05_ACCOUNTANT_GUIDE.md](./05_ACCOUNTANT_GUIDE.md) | **Accountant / Finance** | Fee Ledger, Voucher Generation, Expense Tracking, Financial Pulse, Balance Reports, Cashflow Analysis. |
| **06** | [06_PARENT_GUIDE.md](./06_PARENT_GUIDE.md) | **Parents & Guardians** | Child Academic Progress, Daily Diary Review, Attendance Records, Fee Status, Direct School Messenger Communication. |

---

## 🚀 Quick Start for Fresh Deployments

1. **Root Admin Bootstrapping:**
   - Launch app on Master Computer.
   - Login using `ADM001` with default password `welcome123`.
2. **Provision Staff & Students:**
   - Open **Device Provisioning** (`/admin/provisioning`).
   - Generate signed QR codes for Teachers, Principal, and Students.
3. **Connect to School Wi-Fi (No Internet Required):**
   - All devices on the same Wi-Fi automatically discover each other via **UDP 53530** and sync attendance, homework, and marks in real-time.
