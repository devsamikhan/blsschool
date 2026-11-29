# 👩‍🏫 03. Faculty & Teacher Guide

## 🎯 Role Overview
The **Teacher** node captures daily student attendance, assigns and grades homework, enters examination marks, and maintains the digital classroom diary.

---

## 🔑 Login & Activation
- **URL:** `http://localhost:8080/login`
- **School ID:** Admin dwara provide kiya gaya ID (e.g. `TCH001`)
- **Password:** `welcome123`
- *Note:* Jab app pehli baar open ho, Admin ka diya gaya **QR Code scan karein**. Scan hote hi **Classroom UDP Broadcaster (Port 53530)** live ho jayega.

---

## 🛠️ Step-by-Step Operations

### 1. Marking Live Classroom Attendance (`/teacher/attendance`)
1. Apni assigned **Class & Section** select karein (e.g. `Class 10 - Science`).
2. Current date select karein.
3. Students list mein har student ke samne **Present (P)**, **Absent (A)**, ya **Leave (L)** mark karein.
4. **1-Click Mark All Present** ka option bhi mojood hai.
5. **Save Attendance** par click karein.
   - *P2P Sync:* Attendance record local SQLite mein save hoga aur Wi-Fi par connected Principal/Parent nodes ko foran sync ho jayega.

### 2. Creating & Assigning Homework (`/teacher/homework/create`)
1. **Homework Title** (e.g. `Physics Chapter 4 Numerical Problems`) enter karein.
2. **Subject**, **Target Class**, **Total Marks** (e.g. `10`), aur **Due Date** select karein.
3. Homework instructions aur guidelines likhein.
4. **Publish Assignment** par click karein.
   - Yeh task tamam students ke dashboard par pending task ke tor par reflect karega.

### 3. Reviewing & Grading Submissions (`/teacher/homework`)
1. Homework list se specific assignment open karein.
2. Dekhain kin students ne online ya offline submit kar diya hai.
3. Student ka solution check karke **Obtained Marks** aur **Teacher Feedback** darj karein.

### 4. Entering Exam Marks (`/teacher/results`)
1. Class aur Subject choose karein.
2. Midterm, Final, ya Monthly Test ke marks enter karein.
3. System automatically Grade (A+, A, B, C, F) calculate kar ke report cards update kar dega.

### 5. Writing Digital Classroom Diary (`/teacher/diary`)
1. Aaj class mein kya parhaya gaya aur kal kya test hai, wo digital diary mein enter karein.
2. Parents apne dashboard par yeh daily diary foran dekh sakte hain.
