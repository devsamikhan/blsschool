# Attendance, Examination & Diary Workflows (Diagrams J & K)

---

## Diagram J — Student & Teacher QR Attendance Workflow

```mermaid
flowchart TD
  GATE["Gate QR Scanner / Manual Entry\n(QrAttendanceScannerModal / TeacherAttendance)"] --> TZ["getPktHourMinute()\nAsia/Karachi (PKT = UTC+5)"]
  TZ --> WIN{"PKT Time Window Check"}
  WIN -- "< 05:00 AM (300m)" --> BLK1["AttendanceClosedDialog\n(before_open)"]
  WIN -- ">= 09:30 AM (570m)" --> BLK2["AttendanceClosedDialog\n(closed_cutoff)"]
  WIN -- "05:00 - 09:29 AM" --> QR["extractQrCandidateCodes()\n+ buildStudentQrIndex() (collision check!)"]
  QR --> CUT{"minutes >= lateCutoff (08:15 AM)?"}
  CUT -- "Yes" --> LATE["status = 'late'"]
  CUT -- "No" --> PRES["status = 'present'"]
  LATE & PRES --> QUEUE["runSerializedScan()\nper (tenant, class, date)"]
  QUEUE --> REC[("attendance_records\n(isLocked trigger guard)")]
  REC --> PUSH1["Parent Arrival Push Alert\n(Notify Parent default ON -> bls-push -> FCM)"]

  REC -- "After 09:30 AM\n(ONLY on Principal visit - no cron!)" --> STAGE["autoStageAttendanceAfterCutoff()\napprovalStatus = 'pending_principal'"]
  STAGE --> APP["Principal Approves Register\n(approveClassAttendanceAndNotifyParents)"]
  APP --> ABS["Unmarked Active Students -> 'absent'\nisLocked = true"]
  ABS --> PUSH2["Versioned Parent Push Alerts\n(-v2 on status corrections)"]
  ABS --> REP["Single-A4 Daily School Report\n(schoolDailyAttendanceReport.ts, zero script)"]
  ABS --> WA_SMS["Manual WhatsApp / SMS Outreach\n(PrincipalAttendance.tsx -> whatsapp.ts / sms.ts)"]

  subgraph Staff["Teacher / Staff Attendance Track"]
    TQR["TeacherAttendancePage.tsx\n(QR / Manual)"] --> TID["buildTeacherQrIndex()\n(NO collision check!)"]
    TID --> TREC[("attendance_records\nclass_id = '__TEACHER_ATTENDANCE__'")]
    TREC --> SUM["summarizeTeacherMonthAttendance()\ntotalLeaves = leaveDays + absentDays"]
    SUM --> PAY["Payroll Engine\n(>=2 leaves => gross/30 * (L-1))"]
  end
```

---

## Diagram K — Examination, Marks, Grading, Diary & Report Card Workflow

```mermaid
flowchart TD
  CLS["classes + users (active students)"] --> EXAM["PrincipalExamResults.tsx\n(Matrix / Single Entry)"]
  TE_ORPH["TeacherResultsEntry.tsx\n(880 lines - UNROUTED!)"] -. "Unreachable in App.tsx" .-> EXAM
  ATT["attendance_records\n(NOTE: PrincipalExamResults includes\ndraft/unapproved & skips date dedupe!)"] --> EXAM
  LOCK["Term Lock\n(metadata.examTermLocks\n+ unscoped local fallback!)"] --> EXAM
  EXAM --> GRADE["src/lib/grading.ts\nautoGrade / calculateGPA / calculateClassRanks"]
  GRADE --> DRIFT{"Standing Threshold Drift!"}
  DRIFT -- "grading.ts:40-45" --> S1["PROMOTED >=50 | PROBATION >=33 | HELD <33"]
  DRIFT -- "PrincipalExamResults.tsx" --> S2["Hardcoded: >=40 PROMOTED | <40 HELD"]
  DRIFT -- "PrincipalReports.tsx:256" --> S3["standing==='PROMOTED' OR pct>=40"]
  S1 & S2 & S3 --> EXR[("exam_results")]
  EXR --> RC["ReportTemplate.tsx\n(A4 Print / PDF / WhatsApp Share)"]
  EXR --> PD["ParentDashboard.tsx\n(Parent Report Card View)"]
  EXR --> PR["PrincipalReports.tsx\n(Standings & Pass Rate)"]

  subgraph Diary["Homework & Class Diary Workflow"]
    TH["TeacherHomeworkCreate.tsx\n(/teacher/diary)"] --> HMW[("homework")]
    HMW --> PDIR["PrincipalDiaries.tsx\n(Required Subjects Check,\nApprove / Reject, Compile)"]
    PDIR --> SUMM["geminiHomeworkSummarizer.ts\n(gemini-2.5-flash, PII masked)"]
    PDIR --> PAR_D["ParentDiary.tsx\n(Read Diary + AI Summary)"]
    PAR_D --> DPDF["diaryPdfGenerator.ts\n(Strips non-ASCII / Urdu glyphs!)"]
  end
```

---

## Key Gaps Verified in Attendance, Exams & Diaries
- **No Timetable module** exists anywhere in the codebase or database.
- **No `subjects` or `academic_sessions` DB tables** — subjects rely on `BLS_OFFICIAL_SUBJECTS` (`src/lib/constants.ts:14-24`); exam sessions are free-text strings.
- **No server-side 09:30 AM cron** — `autoStageAttendanceAfterCutoff()` only runs client-side when Principal opens `PrincipalAttendance.tsx:452-470`.
- **No UI wiring for `holidays`, `lateCutoffMinutes`, `allowOverride`, or `overrideLeave`** in `QrAttendanceScannerModal.tsx` / `PrincipalAttendance.tsx` even though `qrAttendanceEngine.ts` implements them.
- **Non-PKT date checks:** `todayLocalYmd()` uses device local time in `checkAttendanceDateRestriction` and `isFutureAttendanceDate` (diverges from PKT between `00:00–05:00 PKT` on UTC devices).
- **Teacher locked-register bug:** `TeacherAttendancePage.tsx:565-577, 611-623` creates a duplicate unlocked record when an existing register has `isLocked === true`.
- **Unrouted academic pages:** `TeacherResultsEntry.tsx`, `TeacherHomeworkList.tsx`, `TeacherHomeworkDetail.tsx`, `TeacherDiary.tsx`, `TeacherAnnouncements.tsx`, and all `src/pages/student/*` pages (except reused `StudentFees`).
