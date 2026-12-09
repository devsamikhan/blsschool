/**
 * localSecureCache.ts
 * ============================================================
 * SECURE ON-DEVICE INDEXEDDB CACHING ENGINE
 * Stores all school data (users, homework, submissions, classes, attendance)
 * safely on the user's device using IndexedDB + Web Crypto API (AES-256-GCM).
 * ============================================================
 */

const DB_NAME = 'bls_school_p2p_cache_v1';
const DB_VERSION = 2;
const KEY_STORE = '_crypto_keys';
const DEVICE_KEY_ID = 'device_aes_gcm_key';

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

interface EncryptedCacheRecord {
  id: string;
  __enc: string;
}

const CRYPTO_BATCH_SIZE = 50;
const yieldToMain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// In-memory read-through cache per object store to avoid redundant IDB reads & AES-GCM decrypts
const readThroughCache = new Map<StoreName, Map<string, unknown>>();
const hydratedStores = new Set<StoreName>();

function getStoreCache(storeName: StoreName): Map<string, unknown> {
  let cache = readThroughCache.get(storeName);
  if (!cache) {
    cache = new Map<string, unknown>();
    readThroughCache.set(storeName, cache);
  }
  return cache;
}

// ─────────────────────────────────────────
// INDEXEDDB CONNECTION POOL
// ─────────────────────────────────────────
let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is not available in this environment.'));
  }

  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      Object.values(STORES).forEach((store) => {
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store, { keyPath: 'id' });
        }
      });
      if (!db.objectStoreNames.contains(KEY_STORE)) {
        db.createObjectStore(KEY_STORE, { keyPath: 'id' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
        readThroughCache.clear();
        hydratedStores.clear();
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };
  });

  return dbPromise;
}

// ─────────────────────────────────────────
// WEB CRYPTO ENCRYPTION HELPERS (AES-256-GCM)
// ─────────────────────────────────────────
const ENCRYPTION_KEY_NAME = 'bls_p2p_device_key';
let cachedKeyPromise: Promise<CryptoKey> | null = null;

function getWebCrypto(): Crypto {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error('Web Crypto API (SubtleCrypto) is not available.');
  }
  return globalThis.crypto;
}

const BASE64_CHUNK_SIZE = 0x4000;

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  if (len <= BASE64_CHUNK_SIZE) {
    return globalThis.btoa(String.fromCharCode.apply(null, bytes as unknown as number[]));
  }
  const chunks: string[] = [];
  for (let i = 0; i < len; i += BASE64_CHUNK_SIZE) {
    const sub = bytes.subarray(i, Math.min(i + BASE64_CHUNK_SIZE, len));
    chunks.push(String.fromCharCode.apply(null, sub as unknown as number[]));
  }
  return globalThis.btoa(chunks.join(''));
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = globalThis.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function readKeyFromIDB(db: IDBDatabase): Promise<CryptoKey | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KEY_STORE, 'readonly');
    const store = tx.objectStore(KEY_STORE);
    const req = store.get(DEVICE_KEY_ID);
    req.onsuccess = () => resolve((req.result?.key as CryptoKey) ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function writeKeyToIDB(db: IDBDatabase, key: CryptoKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KEY_STORE, 'readwrite');
    const store = tx.objectStore(KEY_STORE);
    const req = store.put({ id: DEVICE_KEY_ID, key });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function initEncryptionKey(): Promise<CryptoKey> {
  const webCrypto = getWebCrypto();

  if (typeof indexedDB !== 'undefined') {
    const db = await openDB();
    const existingKey = await readKeyFromIDB(db);
    if (existingKey) {
      return existingKey;
    }

    // Cleanly migrate any legacy hex key from localStorage into a non-extractable IDB CryptoKey
    let rawKeyBytes: Uint8Array | null = null;
    if (typeof localStorage !== 'undefined') {
      const legacyHex = localStorage.getItem(ENCRYPTION_KEY_NAME);
      if (legacyHex && /^[0-9a-fA-F]{32}([0-9a-fA-F]{32})?$/.test(legacyHex)) {
        const pairs = legacyHex.match(/.{1,2}/g);
        if (pairs) {
          rawKeyBytes = new Uint8Array(pairs.map((byte) => parseInt(byte, 16)));
        }
      }
    }

    if (!rawKeyBytes) {
      rawKeyBytes = webCrypto.getRandomValues(new Uint8Array(32));
    }

    const importedKey = await webCrypto.subtle.importKey(
      'raw',
      rawKeyBytes.buffer as ArrayBuffer,
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt']
    );
    rawKeyBytes.fill(0);

    await writeKeyToIDB(db, importedKey);
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ENCRYPTION_KEY_NAME);
    }

    return importedKey;
  }

  // Non-IDB environment fallback (e.g. unit tests without IndexedDB): non-extractable in-memory 256-bit key
  const raw = webCrypto.getRandomValues(new Uint8Array(32));
  const memKey = await webCrypto.subtle.importKey(
    'raw',
    raw.buffer as ArrayBuffer,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
  raw.fill(0);
  return memKey;
}

async function getOrCreateEncryptionKey(): Promise<CryptoKey> {
  if (!cachedKeyPromise) {
    cachedKeyPromise = initEncryptionKey().catch((err) => {
      cachedKeyPromise = null;
      throw err;
    });
  }
  return cachedKeyPromise;
}

export async function encryptData(data: unknown): Promise<string> {
  const webCrypto = getWebCrypto();
  const key = await getOrCreateEncryptionKey();
  const iv = webCrypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(JSON.stringify(data));
  const ciphertext = await webCrypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoded
  );

  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ciphertext), iv.length);

  return 'enc:' + uint8ArrayToBase64(combined);
}

export async function decryptData<T>(encryptedStr: string): Promise<T> {
  if (!encryptedStr.startsWith('enc:')) {
    return JSON.parse(encryptedStr) as T;
  }

  // Fail closed on any corruption or decryption failure for enc: payloads
  const webCrypto = getWebCrypto();
  const rawStr = encryptedStr.slice(4);
  if (!rawStr) {
    throw new Error('[LocalSecureCache] Corrupted encrypted payload: empty ciphertext.');
  }

  const key = await getOrCreateEncryptionKey();
  const combined = base64ToUint8Array(rawStr);
  if (combined.length <= 12) {
    throw new Error('[LocalSecureCache] Corrupted encrypted payload: invalid length.');
  }

  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);

  const decrypted = await webCrypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext
  );

  const decoded = new TextDecoder().decode(decrypted);
  return JSON.parse(decoded) as T;
}

// ─────────────────────────────────────────
// CRUD OPERATIONS
// ─────────────────────────────────────────
export async function saveToCache<T extends { id: string }>(storeName: StoreName, item: T): Promise<void> {
  const encryptedPayload = await encryptData(item);
  const record: EncryptedCacheRecord = { id: item.id, __enc: encryptedPayload };
  const db = await openDB();

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.put(record);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });

  getStoreCache(storeName).set(item.id, item);
}

export async function saveBatchToCache<T extends { id: string }>(storeName: StoreName, items: T[]): Promise<void> {
  if (items.length === 0) return;

  const records: EncryptedCacheRecord[] = [];
  for (let i = 0; i < items.length; i += CRYPTO_BATCH_SIZE) {
    const chunk = items.slice(i, i + CRYPTO_BATCH_SIZE);
    const encryptedChunk = await Promise.all(
      chunk.map(async (item) => ({
        id: item.id,
        __enc: await encryptData(item),
      }))
    );
    records.push(...encryptedChunk);
    if (i + CRYPTO_BATCH_SIZE < items.length) {
      await yieldToMain();
    }
  }

  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const record of records) {
      store.put(record);
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  const storeCache = getStoreCache(storeName);
  for (const item of items) {
    storeCache.set(item.id, item);
  }
}

export async function getFromCache<T>(storeName: StoreName, id: string): Promise<T | null> {
  const storeCache = readThroughCache.get(storeName);
  if (storeCache && storeCache.has(id)) {
    return storeCache.get(id) as T;
  }

  const db = await openDB();
  const rawRecord = await new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.get(id);

    request.onsuccess = () => resolve(request.result as Record<string, unknown> | undefined);
    request.onerror = () => reject(request.error);
  });

  if (!rawRecord) {
    return null;
  }

  const value =
    typeof rawRecord.__enc === 'string'
      ? await decryptData<T>(rawRecord.__enc)
      : (rawRecord as T);

  getStoreCache(storeName).set(id, value);
  return value;
}

export async function getAllFromCache<T>(storeName: StoreName): Promise<T[]> {
  if (hydratedStores.has(storeName)) {
    const cachedStore = readThroughCache.get(storeName);
    if (cachedStore) {
      return Array.from(cachedStore.values()) as T[];
    }
  }

  const db = await openDB();
  const rawRecords = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.getAll();

    request.onsuccess = () => resolve((request.result as Record<string, unknown>[]) || []);
    request.onerror = () => reject(request.error);
  });

  const results: T[] = [];
  const nextCache = new Map<string, unknown>();

  for (let i = 0; i < rawRecords.length; i += CRYPTO_BATCH_SIZE) {
    const chunk = rawRecords.slice(i, i + CRYPTO_BATCH_SIZE);
    const decryptedChunk = await Promise.all(
      chunk.map(async (record) => {
        const decrypted =
          typeof record?.__enc === 'string'
            ? await decryptData<T>(record.__enc)
            : (record as T);
        const recId =
          record?.id !== undefined && record?.id !== null
            ? String(record.id)
            : decrypted && typeof decrypted === 'object' && 'id' in decrypted
              ? String((decrypted as { id?: unknown }).id ?? '')
              : '';
        return { recId, decrypted };
      })
    );

    for (const { recId, decrypted } of decryptedChunk) {
      results.push(decrypted);
      if (recId) {
        nextCache.set(recId, decrypted);
      }
    }

    if (i + CRYPTO_BATCH_SIZE < rawRecords.length) {
      await yieldToMain();
    }
  }

  readThroughCache.set(storeName, nextCache);
  hydratedStores.add(storeName);
  return results;
}

export async function deleteFromCache(storeName: StoreName, id: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.delete(id);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });

  readThroughCache.get(storeName)?.delete(id);
}

export async function clearCacheStore(storeName: StoreName): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const request = store.clear();

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });

  readThroughCache.delete(storeName);
  hydratedStores.delete(storeName);
}
