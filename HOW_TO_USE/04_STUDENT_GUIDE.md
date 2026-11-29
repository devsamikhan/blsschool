# 👨‍🎓 04. Student & Scholar Guide

## 🎯 Role Overview
The **Student** portal is designed for scholars to track their assigned homework, submit completed tasks, review official announcements, view fee vouchers, and monitor their attendance and exam grades.

---

## 🔑 Login & Activation
- **URL:** `http://localhost:8080/login`
- **School ID / Roll No:** Admin dwara provide kiya gaya Roll No (e.g. `STU001`)
- **Password:** `welcome123`

---

## 🛠️ Step-by-Step Operations

### 1. Scholar Dashboard (`/student/dashboard`)
* Quick glance metrics: Total Pending Homework, Overall Attendance Percentage, Latest Exam Grade, aur Unread Announcements.
* Next due dates aur subjects schedule.

### 2. Homework Tracking & Submission (`/student/homework`)
1. **Tabs Filters:**
   - **All Tasks:** Tamam assigned homework.
   - **Pending:** Jo abhi complete karne hain.
   - **Submitted:** Jo submit ho chukay hain.
   - **Graded:** Jin par teacher ne marks aur feedback de diya hai.
2. **Dual View Mode:**
   - **Card Grid View:** Visual visual cards layout.
   - **Master Data Table:** Search, sort, aur status filters ke sath clean spreadsheet-style table.
3. **Submitting Homework:**
   - Specific homework par click karein.
   - Apni written solution text type karein ya notes attach karein.
   - **Submit Assignment** par click karein.

### 3. School Announcements & Bulletin (`/student/announcements`)
* School vacations, exam timetables, sports galas, aur academic notices yahan priority category ke mutabiq show hotay hain (*Urgent*, *Academic*, *Events*, *General*).

### 4. Fee Vouchers & Payments (`/student/fees`)
1. **Financial KPI Overview:**
   - Total Invoiced Fees.
   - Total Paid Amount.
   - Outstanding Balance.
   - Next Due Date.
2. **Printing Official Bank Fee Voucher:**
   - List mein se kisi bhi fee record ke samne **View Voucher** par click karein.
   - Official 3-Copy Bank Challan modal open hoga (*Bank Copy*, *School Copy*, *Student Copy*).
   - **Print Voucher** button daba kar receipt print karein.
