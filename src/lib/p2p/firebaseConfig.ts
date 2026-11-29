/**
 * firebaseConfig.ts
 * ============================================================
 * FIREBASE INITIALIZATION & SIGNALS CONNECTOR
 * Configures Firebase strictly for WebRTC P2P Signaling & User Presence.
 * ============================================================
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import { getDatabase, ref, push, onChildAdded, remove, set, onDisconnect } from 'firebase/database';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyDemoKeyForBLSSchoolSignalingKey123",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "bls-school-p2p.firebaseapp.com",
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL || "https://bls-school-p2p-default-rtdb.firebaseio.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "bls-school-p2p",
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "bls-school-p2p.appspot.com",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "123456789012",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:123456789012:web:abcdef123456"
};

// Initialize Firebase safely
export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const rtdb = getDatabase(app);

export { ref, push, onChildAdded, remove, set, onDisconnect };
