# 👑 01. Institutional Root Admin Guide

## 🎯 Role Overview
The **Root Admin** is the built-in Master Authority node of the institution. The Admin oversees global school settings, provisions other devices, inspects live network topology, and manages classes and user accounts.

---

## 🔑 Login Credentials
- **URL:** `http://localhost:8080/login`
- **School ID:** `ADM001`
- **Password:** `welcome123`

---

## 🛠️ Step-by-Step Operations

### 1. Provisioning New Teachers, Students & Principal
1. Sidebar mein **Device Provisioning** (`/admin/provisioning`) par click karein.
2. **Target Role** select karein (e.g. *Teacher*, *Student*, *Principal*, *Accountant*).
3. **Assignee Name** (e.g. `Sir Tariq Mehmood`) aur **User ID / Roll No** (e.g. `TCH-01`) darj karein.
4. **Validity Days** select karein (Default: 365 din).
5. **Generate Signed QR & Token Bundle** par click karein.
6. **Result:**
   - 📱 Screen par **Ed25519 Cryptographic QR Code** show hoga.
   - Teacher / Student apne mobile app se scan karke instant activate kar sakte hain.
   - Aap **Copy Activation Token** ya **Download .json Bundle** bhi use kar sakte hain.

### 2. Monitoring Live Mesh Topography Map
1. **Device Provisioning** page par **Mesh Topology** tab par click karein.
2. Real-time mein dekhain:
   - Kitne **LAN Mesh Peers** (School Wi-Fi par UDP 53530 ke sath) online hain.
   - Kitne **WAN Remote Peers** (4G/Internet) connected hain.
   - Har peer ka IP address, Role, aur last ping latency.

### 3. Managing Users & Assigning Roles
1. Sidebar se **Manage Users** (`/admin/users`) open karein.
2. **Add User** par click karke naya record banayein.
3. User ka status `active` ya `inactive` set karein.

### 4. Creating & Managing Classes
1. Sidebar se **Manage Classes** (`/admin/classes`) open karein.
2. Class ka Name (e.g. `Class 10`), Section (`A`, `Science`), aur Capacity enter karein.

### 5. Clean Slate Reset (Purge Mock Data)
- Agar testing ke baad fresh clean slate chahiye:
  - **Device Provisioning** page par red **"Clean Slate Reset"** button par click karein.
  - Tamam test records wipe ho jayenge aur sirf single Root Admin (`ADM001`) bachega.
