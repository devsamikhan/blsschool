# 👔 02. School Principal Guide

## 🎯 Role Overview
The **Principal** has executive oversight of academic quality, faculty allocations, student directories, institutional examinations, and official circulars/announcements.

---

## 🔑 Login & Activation
- **URL:** `http://localhost:8080/login`
- **School ID:** Admin dwara provide kiya gaya ID (e.g. `PRN001`)
- **Password:** `welcome123` (ya Admin generated token)

---

## 🛠️ Step-by-Step Operations

### 1. Executive Dashboard (`/principal/dashboard`)
* School-wide KPIs: Total Enrolled Students, Active Faculty Members, Average Attendance Rate, aur Exam Pass Percentages.
* Quick action shortcuts for circulars, reports, aur timetable verification.

### 2. Teacher Assignment & Subject Allocation (`/principal/teachers`)
1. Faculty directory se kisi bhi teacher ko select karein.
2. Unko specific **Class & Subject** assign karein (e.g. *Sir Usman -> Class 10-A Mathematics*).
3. Faculty performance aur homework assignment frequency monitor karein.

### 3. Exam Results & Academic Audit (`/principal/exam-results`)
1. Term/Monthly exam results audit karein.
2. Subject-wise pass percentage aur grade distribution charts inspect karein.
3. Top performers aur students needing support ki lists view karein.

### 4. Official Announcements & Circulars (`/principal/announcements`)
1. **New Announcement** button par click karein.
2. Title, notice description, aur target audience select karein (*All School*, *Specific Classes*, ya *Faculty Only*).
3. Publish karte hi notice tamam teachers aur students ki devices par broadcast ho jayega.

### 5. Reviewing Classroom Digital Diaries (`/principal/diaries`)
* Teachers ki daily lesson progress aur diaries ko inspect karein taake syllabus completion on-track rahe.
