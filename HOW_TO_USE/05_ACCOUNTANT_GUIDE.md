# 💰 05. Accountant & Finance Guide

## 🎯 Role Overview
The **Accountant** manages the institutional financial ledger, generates monthly student fee challans, records fee collections, tracks operational school expenses, and reviews cashflow analytics.

---

## 🔑 Login & Activation
- **URL:** `http://localhost:8080/login`
- **School ID:** Admin dwara provide kiya gaya ID (e.g. `ACC001`)
- **Password:** `welcome123`

---

## 🛠️ Step-by-Step Operations

### 1. Financial Pulse Dashboard (`/accountant/dashboard`)
* 4 Real-time KPI Cards:
  - **Projected Revenue:** Mahinay ki total expected tuition fees.
  - **Collected Fees:** Jitni fee recover ho chuki hai.
  - **Institutional Expenses:** Utilities, salaries, lab equipment expenses.
  - **Net Cashflow Balance:** Available operational balance.

### 2. Managing Student Fee Records (`/accountant/fees`)
1. **Generating Monthly Challans:**
   - **Create Fee Voucher** button par click karein.
   - Student, Month (e.g. `August 2026`), Tuition Fee Amount, aur Due Date enter karein.
2. **Recording Fee Payments:**
   - Jab student fee jama karwaye, us record ke samne **Record Payment** par click karein.
   - Paid amount aur payment mode (*Cash*, *Bank Transfer*, *EasyPaisa*) select karein.
   - Status automatically `Paid` ya `Partial` update ho jayega.

### 3. Tracking School Expenses (`/accountant/expenses`)
1. **Add Expense** button par click karein.
2. Expense Category (*Staff Salary*, *Electricity Bill*, *Lab Supplies*, *Building Maintenance*), Title, aur Amount enter karein.
3. Receipt image attach karein (optional).

### 4. Financial Audit & Reports (`/accountant/reports`)
* Monthly balance sheets, fee defaulters list, aur expense breakdowns ko PDF / CSV format mein export karein.
