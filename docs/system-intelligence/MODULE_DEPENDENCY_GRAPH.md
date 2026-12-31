# Module Dependency & Cross-Module Data Flow Graphs (Diagrams B, L)

> Visualizes **which modules create, read, update, and depend on calculations from other modules**, plus **high-impact blast-radius dependencies**.

---

## Diagram B — Complete Module Dependency Graph

```mermaid
flowchart LR
  subgraph Foundation["Foundation / Control Plane"]
    SAAS["Multi-Tenant SaaS\n(tenantManager.ts)"]
    RBAC["Auth, RBAC & Crypto\n(AuthContext, rbacEngine,\ncredentialCrypto)"]
    LAUNCH["Launch & Charge Config\n(launchConfig.ts)"]
    STORE["reactiveStore + events\n+ supabaseSync"]
  end

  subgraph CorePeople["People & Structure"]
    ID["Student Identity\n(studentIdentity.ts)"]
    USERS["User Management &\nLifecycle Engine"]
    ADM["Student Admissions\n(DataManager.ts)"]
    CLS["Classes & Sections\n(ClassManagement.tsx)"]
    TA["Teacher Assignment\n(teacher_classes)"]
  end

  subgraph Academics["Academics & Attendance"]
    ST_ATT["Student QR Attendance\n(qrAttendanceEngine.ts)"]
    TC_ATT["Teacher QR Attendance\n(teacherAttendanceEngine.ts)"]
    DIARY["Homework & Diaries\n(diaryPdfGenerator.ts)"]
    EXAM["Exams, Marks & Grading\n(grading.ts)"]
    CARDS["Student & Teacher\nID Cards (qrMatrix.ts)"]
    SLC["School Leaving Cert\n(SLC Modal)"]
  end

  subgraph Finance["Finance & Accounting ERP"]
    FIN["financeEngine.ts\n(Operational Math)"]
    FEES["Fee Collection &\nBulk Challans"]
    VOUCH["Challan / Receipt PDF\n& WhatsApp/SMS"]
    EXP["Expenses & Daily Closing"]
    PAYROLL["Teacher Payroll Engine\n(pay/30, 1 free leave)"]
    ERP["Double-Entry ERP\n(erpService, ledgerEngine)"]
    INV["Inventory Registry\n(Isolated from GL)"]
  end

  subgraph Outputs["Outputs, Comms & AI"]
    NOTIF["Notifications & FCM\n(pushNotifier, fcmPushService)"]
    WA["WhatsApp / SMS Bulk\n(whatsapp.ts, sms.ts)"]
    REP["Reports & Analytics\n(rustReports, Reports pages)"]
    AGENTS["32 Local AI Agents\n+ Gemini Summarizer"]
    MAINT["Backup & Reset\n(resetDataKeepUsers.ts)"]
  end

  SAAS --> RBAC
  SAAS --> LAUNCH
  RBAC --> STORE
  ID --> USERS
  ID --> ADM
  CLS --> ADM
  CLS --> TA
  USERS --> TA
  USERS --> CARDS
  CLS --> ST_ATT
  USERS --> ST_ATT
  USERS --> TC_ATT
  TA --> DIARY
  CLS --> EXAM
  ST_ATT --> EXAM
  USERS --> EXAM
  ST_ATT --> NOTIF
  NOTIF --> WA
  TC_ATT -- "monthly totalLeaves" --> PAYROLL
  LAUNCH --> ADM
  LAUNCH --> FEES
  LAUNCH --> ERP
  FIN --> FEES
  FIN --> EXP
  CLS -- "default fees, dueDay, lateFine" --> FEES
  ADM -- "new mode: 4-head challans" --> FEES
  FEES --> VOUCH
  FEES --> SLC
  FEES -- "recordFeeCollectionToErp()" --> ERP
  EXP -- "recordExpenseToErp()" --> ERP
  PAYROLL --> ERP
  ERP --> REP
  FEES --> REP
  EXAM --> REP
  ST_ATT --> REP
  DIARY --> AGENTS
  FIN --> AGENTS
  MAINT --> STORE
  MAINT --> ERP
```

---

## Diagram L — Cross-Module CRUD & Data Flow Matrix

```mermaid
flowchart TB
  subgraph Creators["Primary Data Creators (Writes)"]
    C_ADM["Admissions Wizard\n(DataManager.ts)"]
    C_USR["UserManagement / Bulk Import\n(createUserWithRelations)"]
    C_CLS["ClassManagement\n(createClass)"]
    C_ATT["QR Gate & Teachers\n(qrAttendance / teacherAttendance)"]
    C_FEE["AccountantFees / Admin\n(createFeeRecord / addPayment)"]
    C_EXP["AccountantExpenses / ERP\n(createExpense / recordExpenseWithJournal)"]
    C_EXM["PrincipalExamResults\n(createExamResult)"]
    C_HMW["TeacherHomeworkCreate\n(createHomework)"]
  end

  subgraph Entities["Canonical Shared Entities (Live Supabase / Store)"]
    E_USR[("users\n(407 rows)")]
    E_CLS[("classes\n(10 rows)")]
    E_FEE[("fee_records\n(219 rows)")]
    E_EXP[("expenses / expense_entries")]
    E_ATT[("attendance_records\n(student + __TEACHER_ATTENDANCE__)")]
    E_ERP[("journal_entries / lines\n+ 25 ERP tables")]
    E_EXM[("exam_results")]
    E_HMW[("homework / submissions")]
    E_NOT[("parent_notifications\n(222 rows)")]
  end

  subgraph Consumers["Downstream Readers & Calculators"]
    R_DASH["All 7 Role Dashboards"]
    R_PDF["Challan / Receipt / ID / PaySlip\n/ Attendance / Report PDFs"]
    R_PAY["Teacher Payroll Engine\n(deduction = gross/30 * max(0, L-1))"]
    R_REP["Financial Statements &\nAccountant/Principal Reports"]
    R_PAR["Parent Portal\n(Fees, Diary, Attendance, Grades)"]
    R_WA["WhatsApp / SMS / FCM Push"]
  end

  C_ADM -->|CREATE| E_USR
  C_ADM -.->|CREATE if new/opt-in| E_FEE
  C_USR -->|CREATE/UPDATE| E_USR
  C_CLS -->|CREATE/UPDATE| E_CLS
  C_ATT -->|CREATE/UPDATE/LOCK| E_ATT
  C_ATT -->|CREATE| E_NOT
  C_FEE -->|CREATE/UPDATE/SOFT-DEL| E_FEE
  C_FEE -.->|BRIDGE POST| E_ERP
  C_EXP -->|CREATE/APPROVE| E_EXP
  C_EXP -.->|POST| E_ERP
  C_EXM -->|CREATE/UPDATE| E_EXM
  C_HMW -->|CREATE/UPDATE| E_HMW

  E_USR --> R_DASH & R_PDF & R_PAY & R_PAR
  E_CLS --> R_DASH & R_PDF & R_REP
  E_FEE --> R_DASH & R_PDF & R_REP & R_PAR & R_WA
  E_ATT --> R_DASH & R_PDF & R_PAY & R_REP & R_PAR & R_WA
  E_ERP --> R_DASH & R_REP
  E_EXM --> R_DASH & R_PDF & R_REP & R_PAR
  E_HMW --> R_PAR & R_PDF
  E_NOT --> R_PAR & R_WA
```

---

## High-Impact Blast-Radius Table ("If Module X Changes, What Breaks?")

| Changing This Module | Directly Impacts | Evidence |
|---|---|---|
| `src/lib/financeEngine.ts` | `AccountantFees`, `AccountantDashboard`, `AccountantReports`, `AccountantStudentLedger`, `FeeVoucherModal`, `bulkChallanPrinter`, `DataManager`, `erpService`, `agentPolicyEngine` | Shared math core |
| `src/lib/finance/launchConfig.ts` | `DataManager`, `StudentAdmissionModal`, `AccountantFees`, `AdminBulkOps`, `AdminDashboard`, `AccountantDashboard`, `AccountantErpHub`, `useAccountingErp`, `erpService`, `FeeVoucherModal`, `bulkChallanPrinter` | Launch-date gating |
| `src/lib/studentIdentity.ts` | `StudentAdmissionModal`, `UserManagement`, `bulkUserImport`, `rosterCsvExport`, `FeeVoucherModal`, `bulkChallanPrinter`, `qrAttendanceEngine`, `AuthContext` | Identity / B-Form / RegNo / Father Name |
| `src/lib/attendance/teacherAttendanceEngine.ts` | `TeacherAttendancePage`, `PayrollAssetsPeriodsPanel`, `TeacherPaySlipModal`, `VicePrincipalDashboard` | `totalLeaves` directly drives salary deduction |
| `src/lib/security/rbacEngine.ts` | `api.ts`, `AuthContext`, `Sidebar`, `ApprovalQueuePanel`, `UserSecurityRbacModal`, `profileAccess`, `erpTypes`, `agentPolicyEngine` | Permission matrix & Maker-Checker |
| `src/lib/reactiveStore.ts` | **Entire application** (every read/write, offline persistence, cross-tab sync, cloud hydration) | Central state hub |
| `src/lib/pdf/bulkChallanPrinter.ts` | `FeeVoucherModal`, `AccountantFees`, `AdminBulkOps`, `clientA4PdfEngine`, `backend_python/a4_pdf_engine.py`, WhatsApp/SMS messages | Single + Bulk challan contract |
