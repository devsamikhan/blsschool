# Student Lifecycle & Identity Architecture (Diagram H)

---

## Diagram H — End-to-End Student Lifecycle Graph

```mermaid
stateDiagram-v2
  [*] --> Inquiry : Public Form (unrouted)
  Inquiry --> AdmissionWizard : Admin/Principal selects
  [*] --> AdmissionWizard : Direct Entry (UserManagement / PrincipalStudents)

  state AdmissionWizard {
    [*] --> ValidateBForm : 13-digit NADRA B-Form (XXXXX-XXXXXXX-X)
    ValidateBForm --> DupCheck : findDuplicateStudentMatches (incl. archived)
    DupCheck --> ExistingMode : Existing Student (Data Only - DEFAULT)
    DupCheck --> NewMode : New Admission (Fresh Student)
    ExistingMode --> ParentLink : Match CNIC or Phone+Father / Create Parent
    NewMode --> ParentLink : Match CNIC or Phone+Father / Create Parent
    ParentLink --> HouseholdLink : linkFamilyHousehold (hh-*)
    HouseholdLink --> ZeroChallan : Existing => 0 feeRecords / 0 expenses
    HouseholdLink --> FourHeadWaterfall : New => Adm -> Monthly -> Annual -> Other -> Advance
  }

  ZeroChallan --> Active : status='active', studentLifecycleStatus='Active'
  FourHeadWaterfall --> Active : Monthly Rate + Initial Challans

  Active --> DailyOps : Class Allocation, ID Card, QR Attendance,\nDiaries, Exams, Bulk Challans
  DailyOps --> Promoted : bulkPromoteClassWithRollover (non-atomic!)
  Promoted --> Active : New classId + monthlyFee
  DailyOps --> BulkClassAssign : UserManagement bulk assign (skips fee sync!)
  BulkClassAssign --> Active

  Active --> ExitSettlement : Exit Settlement (SLC-YYYY-XXXXXX)
  ExitSettlement --> Left : archiveUserRecord(default 'Left')
  Active --> Archived : soft-archive (isArchived=true, sessionRevokedBefore)
  Archived --> Active : restoreArchivedUser
  Archived --> HardDeleted : hard_delete_zero_history_user (0 history only)
```

---

## 1. Comparison of All 7 Student-Creation Paths in Repository

| Entry Point | Function Called | B-Form Enforced? | Duplicate Check? | Parent Create/Link? | Household Link? | Initial Fees? | Atomic ID RPC? | Default Password |
|---|---|:---:|:---:|:---:|:---:|:---:|:---:|---|
| `StudentAdmissionModal.tsx:850` *(Active Wizard)* | `admitStudentWithInitialFees` | ✅ UI + DM | ✅ Incl. archived | ✅ Safe match | ✅ `linkFamilyHousehold` | Existing: **0** (opt-in); New: 4-head | ✅ RegNo + SchoolID | CSPRNG / PIN |
| `UserManagement.tsx:1220` *(Add User Modal)* | `createUserWithRelations` | ❌ | ⚠️ Active only | ❌ | ❌ | ❌ | ❌ Local | `'welcome123'` |
| `bulkUserImport.ts:1148` *(CSV/TSV Import)* | `createUserWithRelations` | ⚠️ Validator only | ⚠️ Active only | Only if parent row in CSV | ✅ | ❌ | ✅ RegNo + SchoolID | `'welcome123'` |
| `PrincipalStudents.tsx:473` *(Add Student)* | `createUserWithRelations` | ❌ | ❌ | Phone/email match | ❌ | ❌ | ❌ Local | `'welcome123'` |
| `TeacherStudentManagement.tsx:314` *(Unrouted)* | `createUserWithRelations` | ❌ | ❌ | ⚠️ Always creates new | ❌ | ❌ | ❌ | `generateTempPassword()` |
| `QuickAccountGeneratorModal.tsx:267` | `createUserWithRelations` | ❌ | Email only | ❌ | ❌ | ❌ | ❌ | CSPRNG |
| `public/Admissions.tsx:118` *(Unrouted)* | `createAdmission` | ❌ | Pending app only | N/A | N/A | N/A | N/A | N/A |

---

## 2. Key Lifecycle Rules & Verified Gaps

- **Unique ID Allocation (`studentIdentity.ts` + `next_campus_identifier` RPC):** Canonical RegNo format `<PREFIX>-<YY>-<4-digit-seq>` (e.g. `BLS-27-0001`). **Bug:** `DataManager.ts:1013-1035` calls atomic RPC *before* in-flight lock and duplicate rejection, permanently burning counter numbers on rejected duplicates.
- **Sibling / Household Safety:** `findFamilyMatches` (`userLifecycleEngine.ts:320-355`) matches ONLY on 13-digit Father CNIC OR (PK phone + normalized father name). Suggests `Sibling 20%` (1 sibling) or `Sibling 40%` (2+ siblings). **Gap:** Passwordless Family Login (`api.ts:2843-2915`) merges all active students sharing a phone number without checking father name/CNIC!
- **Soft-Archive & Parent Session Revocation:** `archiveUserRecord` protects `ADM001`/`SUP001`/`superadmin`, sets `isArchived = true`, `status = 'inactive'`, `sessionRevokedBefore = Date.now()`, and revokes linked parents when 0 active children remain.
- **Hard Delete Protection:** `hard_delete_zero_history_user` RPC removes only zero-history accounts; `deleteUserWithRelations` prunes `studentId` from parent `studentIds` (leaving 0-child parent records active in directory).
- **Roster Export (`rosterCsvExport.ts`):** 26-column student roster / 31-column directory export with UTF-8 BOM, Excel-safe `0300-1234567` phones, formula-injection escaping, and **zero password/PIN leakage**.
