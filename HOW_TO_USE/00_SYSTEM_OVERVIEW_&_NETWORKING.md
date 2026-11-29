# 🌐 00. System Architecture & P2P Networking Guide

## 💡 Core Philosophy: Local-First & Zero-Central-Database
BLS School Management System does **not** rely on costly central cloud databases. Every laptop, tablet, or mobile phone stores its data locally inside an encrypted **SQLite database (WAL Mode)**.

---

## 📡 1. Hybrid Networking Engine

### A. Zero-Internet LAN Discovery (School Wi-Fi)
* **How it works:** Jab laptops aur mobile phones school ke same Wi-Fi router se connect hotay hain, to Rust background daemon **UDP Port 53530** par heartbeat broadcast karta hai.
* **Auto-Discovery:** Kisi manual IP address ya internet connection ki zaroorat nahi hoti. Teachers aur Students automatically ek doosre ko discover kar letay hain.
* **Attendance & Homework Sync:** Teacher jo attendance mark karega ya homework create karega, wo foran school Wi-Fi ke zariye baghair internet ke student devices par sync ho jata hai.

### B. WAN Remote P2P (Home Internet / 4G SIM)
* **How it works:** Jab teachers ya students ghar par hotay hain, to system **WebRTC DataChannels** ke zariye peer-to-peer connect hota hai.
* **Real-Time Messages & Homework:** Ghar baithay bhi homework submission aur notices instant sync ho jatay hain.

---

## 🔐 2. Zero-Trust Cryptographic Activation Lifecycle

```
[Master Admin Node] ──(Generates Ed25519 Signed QR)──> [Client Phone / Laptop]
                                                               │
                                                               ▼ (Scans / Pastes Token)
                                                    [Unlocks SQLite DB & Booms Role Daemons]
```

1. **Fresh Installation:** Fresh app download hone par **Pending Activation** screen show hoti hai.
2. **Admin Signing:** School Admin assignee (e.g. Teacher Sir Usman) ke liye unforgeable **Ed25519 Cryptographic QR** generate karta hai.
3. **Activation:** Client device QR code scan karti hai, token verify hota hai, aur us role ke mutabiq specific modules aur networking daemons active ho jatay hain.

---

## 📊 3. Header Network Status Indicators

Header bar par top right par status pill show hoti hai:
- 🟡 **Local Offline:** Device akeli chal rahi hai (apna local database use kar rahi hai).
- 🟢 **LAN Mesh (X Peers):** School Wi-Fi par X devices active hain aur data sync ho raha hai.
- 🟣 **WAN P2P:** Internet / 4G ke zariye remote peer se direct connected hai.
- 🔵 **Cloud Hub:** Online signaling relay operational hai.
