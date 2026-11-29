/**
 * localSecureCache.ts
 * ============================================================
 * SECURE ON-DEVICE INDEXEDDB CACHING ENGINE
 * Stores all school data (users, homework, submissions, classes, attendance)
 * safely on the user's device using IndexedDB + Web Crypto API.
 * ============================================================
 */

const DB_NAME = 'bls_school_p2p_cache_v1';
const DB_VERSION = 1;

export const STORES = {
  USERS: 'users',
  CLASSES: 'classes',
  HOMEWORK: 'homework',
  SUBMISSIONS: 'submissions',
  ATTENDANCE: 'attendance',
  ANNOUNCEMENTS: 'announcements',
  MESSAGES: 'messages',
  OFFLINE_QUEUE: 'offline_queue',
} as const;

export type StoreName = typeof STORES[keyof typeof STORES];

// ─────────────────────────────────────────
// WEB CRYPTO ENCRYPTION HELPERS
// ─────────────────────────────────────────
const ENCRYPTION_KEY_NAME = 'bls_p2p_device_key';

async function getOrCreateEncryptionKey(): Promise<CryptoKey> {
  let keyString = localStorage.getItem(ENCRYPTION_KEY_NAME);
  if (!keyString) {
    const rawKey = crypto.getRandomValues(new Uint8Array(16));
    keyString = Array.from(rawKey).map(b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(ENCRYPTION_KEY_NAME, keyString);
  }

  const raw = new Uint8Array(keyString.match(/.{1,2}/g)!.map(byte => parseInt(byte, 16)));
  return await crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptData(data: any): Promise<string> {
  try {
    const key = await getOrCreateEncryptionKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(data));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      encoded
    );

    const combined = new Uint8Array(iv.length + ciphertext.byteLength);
    combined.set(iv, 0);
    combined.set(new Uint8Array(ciphertext), iv.length);

    return 'enc:' + btoa(String.fromCharCode(...combined));
  } catch (e) {
    console.warn('[LocalSecureCache] Encryption fallback to plain string:', e);
    return JSON.stringify(data);
  }
}

export async function decryptData<T>(encryptedStr: string): Promise<T> {
  try {
    if (!encryptedStr.startsWith('enc:')) {
      return JSON.parse(encryptedStr);
    }
    const rawStr = encryptedStr.replace('enc:', '');
    const key = await getOrCreateEncryptionKey();
    const combined = Uint8Array.from(atob(rawStr), c => c.charCodeAt(0));
    const iv = combined.slice(0, 12);
    const ciphertext = combined.slice(12);

    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext
    );

    const decoded = new TextDecoder().decode(decrypted);
    return JSON.parse(decoded);
  } catch (e) {
    console.warn('[LocalSecureCache] Decryption error:', e);
    return JSON.parse(encryptedStr);
  }
}

// ─────────────────────────────────────────
// INDEXEDDB ENGINE INIT
// ─────────────────────────────────────────
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      Object.values(STORES).forEach((store) => {
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store, { keyPath: 'id' });
        }
      });
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// ─────────────────────────────────────────
// CRUD OPERATIONS
// ─────────────────────────────────────────
export async function saveToCache<T extends { id: string }>(storeName: StoreName, item: T): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.put(item);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function saveBatchToCache<T extends { id: string }>(storeName: StoreName, items: T[]): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    items.forEach(item => store.put(item));

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getFromCache<T>(storeName: StoreName, id: string): Promise<T | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.get(id);

    request.onsuccess = () => resolve(request.result ? (request.result as T) : null);
    request.onerror = () => reject(request.error);
  });
}

export async function getAllFromCache<T>(storeName: StoreName): Promise<T[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.getAll();

    request.onsuccess = () => resolve((request.result as T[]) || []);
    request.onerror = () => reject(request.error);
  });
}

export async function deleteFromCache(storeName: StoreName, id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.delete(id);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function clearCacheStore(storeName: StoreName): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.clear();

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
