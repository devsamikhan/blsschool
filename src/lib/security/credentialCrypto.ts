/**
 * Salted one-way credential hashing & verification utilities.
 *
 * Uses WebCrypto (`crypto.subtle`) PBKDF2-HMAC-SHA256 when available (Browser, Tauri, Node 20+)
 * with a standard RFC 8018 pure-JS PBKDF2-HMAC-SHA256 fallback when `crypto.subtle` is absent.
 * Storage format: `pbkdf2$sha256$<iterations>$<hexSalt>$<hexDerived>`
 */

const HASH_PREFIX = 'pbkdf2';
const HASH_ALGO = 'sha256';
const DEFAULT_PBKDF2_ITERATIONS = 100_000;
const MIN_PBKDF2_ITERATIONS = 10_000;
const MAX_PBKDF2_ITERATIONS = 2_000_000;
const SALT_BYTES = 16;
const DERIVED_BYTES = 32;

export const MIN_PASSWORD_LENGTH = 8;

export const COMMON_WEAK_PASSWORDS: ReadonlySet<string> = new Set([
  '123456',
  '1234567',
  '12345678',
  '123456789',
  '1234567890',
  '87654321',
  '00000000',
  '11111111',
  'password',
  'password1',
  'password123',
  'passw0rd',
  'welcome',
  'welcome123',
  'qwerty',
  'qwerty123',
  'admin',
  'admin123',
  'abc12345',
  'letmein',
  'iloveyou',
  'school123',
  'bls12345',
]);

const TEMP_PASSWORD_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const TEMP_PASSWORD_LOWER = 'abcdefghijkmnopqrstuvwxyz';
const TEMP_PASSWORD_DIGITS = '23456789';
const TEMP_PASSWORD_ALPHABET = `${TEMP_PASSWORD_UPPER}${TEMP_PASSWORD_LOWER}${TEMP_PASSWORD_DIGITS}`;

const WEAK_PIN_SEQUENCES = new Set([
  '0000',
  '0001',
  '1111',
  '1234',
  '2222',
  '2345',
  '3210',
  '3333',
  '3456',
  '4321',
  '4444',
  '4567',
  '5432',
  '5555',
  '5678',
  '6543',
  '6666',
  '6789',
  '7654',
  '7777',
  '8765',
  '8888',
  '9876',
  '9999',
  '0123',
  '12345',
  '54321',
  '123456',
  '654321',
  '012345',
  '987654',
  '00000',
  '000000',
]);

// Standard SHA-256 initial hash values & round constants (FIPS 180-4)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function encodeUtf8(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input);
  }
  const utf8 = unescape(encodeURIComponent(input));
  const out = new Uint8Array(utf8.length);
  for (let i = 0; i < utf8.length; i++) {
    out[i] = utf8.charCodeAt(i);
  }
  return out;
}

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  }
  throw new Error('Cryptographically secure random number generator (crypto.getRandomValues) is unavailable.');
}

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256Pure(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const digest = new Uint8Array(32);
  const outView = new DataView(digest.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return digest;
}

function pbkdf2Sha256Pure(
  secretBytes: Uint8Array,
  saltBytes: Uint8Array,
  iterations: number,
  keyLengthBytes: number
): Uint8Array {
  const hashLen = 32;
  const blockSize = 64;
  const blockCount = Math.ceil(keyLengthBytes / hashLen);
  const derived = new Uint8Array(blockCount * hashLen);
  const normalizedKey = secretBytes.length > blockSize ? sha256Pure(secretBytes) : secretBytes;

  // Precompute static ipad / opad buffers once per secret instead of 2x per iteration
  const ipadMsg = new Uint8Array(blockSize + Math.max(hashLen, saltBytes.length + 4));
  const opadMsg = new Uint8Array(blockSize + hashLen);
  ipadMsg.fill(0x36, 0, blockSize);
  opadMsg.fill(0x5c, 0, blockSize);
  for (let i = 0; i < normalizedKey.length; i++) {
    ipadMsg[i] ^= normalizedKey[i];
    opadMsg[i] ^= normalizedKey[i];
  }

  const saltPlusIndex = new Uint8Array(saltBytes.length + 4);
  saltPlusIndex.set(saltBytes);
  const idxView = new DataView(saltPlusIndex.buffer);
  const t = new Uint8Array(hashLen);

  for (let block = 1; block <= blockCount; block++) {
    idxView.setUint32(saltBytes.length, block, false);
    ipadMsg.set(saltPlusIndex, blockSize);
    const firstInner = sha256Pure(ipadMsg.subarray(0, blockSize + saltPlusIndex.length));
    opadMsg.set(firstInner, blockSize);
    let u = sha256Pure(opadMsg);
    t.set(u);

    for (let iter = 1; iter < iterations; iter++) {
      ipadMsg.set(u, blockSize);
      const inner = sha256Pure(ipadMsg.subarray(0, blockSize + hashLen));
      opadMsg.set(inner, blockSize);
      u = sha256Pure(opadMsg);
      for (let j = 0; j < hashLen; j++) {
        t[j] ^= u[j];
      }
    }
    derived.set(t, (block - 1) * hashLen);
  }

  return derived.slice(0, keyLengthBytes);
}

async function importPbkdf2Key(secret: string): Promise<CryptoKey | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.importKey !== 'function' || typeof subtle.deriveBits !== 'function') {
    return null;
  }
  try {
    const secretBytes = encodeUtf8(secret);
    return await subtle.importKey(
      'raw',
      secretBytes as BufferSource,
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
  } catch {
    return null;
  }
}

async function derivePbkdf2HexWithKey(
  secret: string,
  saltBytes: Uint8Array,
  iterations: number,
  keyLengthBytes: number,
  cachedKey?: CryptoKey | null
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;

  if (subtle && typeof subtle.deriveBits === 'function') {
    try {
      const baseKey = cachedKey ?? (await importPbkdf2Key(secret));
      if (baseKey) {
        const bits = await subtle.deriveBits(
          {
            name: 'PBKDF2',
            salt: saltBytes as BufferSource,
            iterations,
            hash: 'SHA-256',
          },
          baseKey,
          keyLengthBytes * 8
        );
        return bytesToHex(new Uint8Array(bits));
      }
    } catch {
      // Fall through to pure-JS PBKDF2-SHA256 when WebCrypto fails in restricted environments
    }
  }

  const secretBytes = encodeUtf8(secret);
  return bytesToHex(pbkdf2Sha256Pure(secretBytes, saltBytes, iterations, keyLengthBytes));
}

async function derivePbkdf2Hex(
  secret: string,
  saltBytes: Uint8Array,
  iterations: number,
  keyLengthBytes: number
): Promise<string> {
  return derivePbkdf2HexWithKey(secret, saltBytes, iterations, keyLengthBytes);
}

/**
 * Constant-time string comparison to avoid timing side-channels when verifying secrets.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const lenA = a.length;
  const lenB = b.length;
  const maxLen = Math.max(lenA, lenB);
  let diff = lenA ^ lenB;
  for (let i = 0; i < maxLen; i++) {
    const codeA = i < lenA ? a.charCodeAt(i) : 0;
    const codeB = i < lenB ? b.charCodeAt(i) : 0;
    diff |= codeA ^ codeB;
  }
  return diff === 0;
}

/**
 * Returns true if `stored` matches the canonical PBKDF2-SHA256 hash format.
 */
export function isHashedCredential(stored?: string | null): boolean {
  if (typeof stored !== 'string') return false;
  const match = /^pbkdf2\$sha256\$(\d+)\$([0-9a-f]{16,})\$([0-9a-f]{32,})$/i.exec(stored.trim());
  if (!match) return false;
  const iterations = Number(match[1]);
  return (
    Number.isInteger(iterations) &&
    iterations >= 1000 &&
    iterations <= MAX_PBKDF2_ITERATIONS &&
    match[2].length % 2 === 0 &&
    match[3].length % 2 === 0
  );
}

/**
 * Computes a salted one-way PBKDF2-SHA256 hash string for a password or PIN.
 */
export async function hashCredentialSecret(secret: string): Promise<string> {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('Credential secret cannot be empty.');
  }
  const iterations = Math.max(DEFAULT_PBKDF2_ITERATIONS, MIN_PBKDF2_ITERATIONS);
  const salt = getRandomBytes(SALT_BYTES);
  const derivedHex = await derivePbkdf2Hex(secret, salt, iterations, DERIVED_BYTES);
  return `${HASH_PREFIX}$${HASH_ALGO}$${iterations}$${bytesToHex(salt)}$${derivedHex}`;
}

/**
 * Computes unique-salted PBKDF2-SHA256 hashes for a batch of secrets in parallel chunks,
 * reusing imported WebCrypto CryptoKeys per distinct secret to avoid main-thread stalls.
 */
export async function hashCredentialSecretsBatch(
  secrets: string[],
  chunkSize = 25
): Promise<string[]> {
  if (secrets.length === 0) return [];
  const iterations = Math.max(DEFAULT_PBKDF2_ITERATIONS, MIN_PBKDF2_ITERATIONS);
  const keyCache = new Map<string, Promise<CryptoKey | null>>();

  const getKey = (secret: string): Promise<CryptoKey | null> => {
    if (typeof secret !== 'string' || secret.length === 0) {
      return Promise.reject(new Error('Credential secret cannot be empty.'));
    }
    let pending = keyCache.get(secret);
    if (!pending) {
      pending = importPbkdf2Key(secret);
      keyCache.set(secret, pending);
    }
    return pending;
  };

  const results: string[] = new Array(secrets.length);
  const effectiveChunk = Math.max(1, chunkSize);

  for (let start = 0; start < secrets.length; start += effectiveChunk) {
    const end = Math.min(secrets.length, start + effectiveChunk);
    const slicePromises: Promise<void>[] = [];
    for (let i = start; i < end; i++) {
      const secret = secrets[i];
      slicePromises.push(
        (async () => {
          const baseKey = await getKey(secret);
          const salt = getRandomBytes(SALT_BYTES);
          const derivedHex = await derivePbkdf2HexWithKey(
            secret,
            salt,
            iterations,
            DERIVED_BYTES,
            baseKey
          );
          results[i] = `${HASH_PREFIX}$${HASH_ALGO}$${iterations}$${bytesToHex(salt)}$${derivedHex}`;
        })()
      );
    }
    await Promise.all(slicePromises);
  }

  return results;
}

/**
 * Verifies a candidate password or PIN against a stored PBKDF2 hash, or falls back to
 * legacy plaintext comparison (marking `needsRehash: true` for transparent migration).
 */
export async function verifyCredentialSecret(
  candidate: string,
  storedHash?: string | null,
  legacyPlaintext?: string | null
): Promise<{ matched: boolean; needsRehash: boolean }> {
  if (typeof candidate !== 'string' || candidate.length === 0) {
    return { matched: false, needsRehash: false };
  }

  if (isHashedCredential(storedHash)) {
    const parts = storedHash!.trim().split('$');
    const iterations = Number(parts[2]);
    const saltBytes = hexToBytes(parts[3]);
    const expectedHex = parts[4].toLowerCase();
    const derivedHex = await derivePbkdf2Hex(
      candidate,
      saltBytes,
      iterations,
      expectedHex.length / 2
    );
    const matched = timingSafeEqual(derivedHex.toLowerCase(), expectedHex);
    return { matched, needsRehash: matched && iterations < DEFAULT_PBKDF2_ITERATIONS };
  }

  if (typeof legacyPlaintext === 'string' && legacyPlaintext.length > 0) {
    const matched = timingSafeEqual(candidate, legacyPlaintext);
    return { matched, needsRehash: matched };
  }

  return { matched: false, needsRehash: false };
}

function getRandomIndex(maxExclusive: number): number {
  const limit = 256 - (256 % maxExclusive);
  let byte = 0;
  do {
    byte = getRandomBytes(1)[0];
  } while (byte >= limit);
  return byte % maxExclusive;
}

/**
 * Generates a cryptographically strong, human-readable temporary password
 * excluding ambiguous characters (`0`, `O`, `1`, `I`, `l`).
 */
export function generateSecureTempPassword(length = 10): string {
  const targetLength = Math.max(MIN_PASSWORD_LENGTH, Math.floor(length));
  const chars: string[] = [
    TEMP_PASSWORD_UPPER[getRandomIndex(TEMP_PASSWORD_UPPER.length)],
    TEMP_PASSWORD_LOWER[getRandomIndex(TEMP_PASSWORD_LOWER.length)],
    TEMP_PASSWORD_DIGITS[getRandomIndex(TEMP_PASSWORD_DIGITS.length)],
  ];
  while (chars.length < targetLength) {
    chars.push(TEMP_PASSWORD_ALPHABET[getRandomIndex(TEMP_PASSWORD_ALPHABET.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = getRandomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function isSequentialDigits(pin: string): boolean {
  if (pin.length < 4) return false;
  let asc = true;
  let desc = true;
  for (let i = 1; i < pin.length; i++) {
    const diff = pin.charCodeAt(i) - pin.charCodeAt(i - 1);
    if (diff !== 1) asc = false;
    if (diff !== -1) desc = false;
  }
  return asc || desc;
}

/**
 * Validates strength rules for user passwords and numeric 4-6 digit PINs.
 */
export function validatePasswordStrength(
  secret: string,
  mode: 'password' | 'pin' = 'password'
): { valid: boolean; reason?: string } {
  if (typeof secret !== 'string') {
    return { valid: false, reason: 'Credential value is required.' };
  }

  if (mode === 'pin') {
    const trimmedPin = secret.trim();
    if (!/^\d{4,6}$/.test(trimmedPin)) {
      return { valid: false, reason: 'PIN must be 4 to 6 numeric digits.' };
    }
    if (
      WEAK_PIN_SEQUENCES.has(trimmedPin) ||
      /^(\d)\1+$/.test(trimmedPin) ||
      isSequentialDigits(trimmedPin)
    ) {
      return {
        valid: false,
        reason: 'Please choose a stronger PIN (sequences like 0000, 0001, 1111, or 1234 are not allowed).',
      };
    }
    return { valid: true };
  }

  const trimmedPassword = secret.trim();
  if (/^\d{4,6}$/.test(trimmedPassword)) {
    return {
      valid: false,
      reason: `A 4–6 digit PIN cannot be used as your account password. Use at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }
  if (trimmedPassword.length < MIN_PASSWORD_LENGTH) {
    return {
      valid: false,
      reason: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
    };
  }
  const lower = trimmedPassword.toLowerCase();
  if (lower === 'welcome123') {
    return {
      valid: false,
      reason: 'Please choose a personal password instead of the default "welcome123".',
    };
  }
  if (COMMON_WEAK_PASSWORDS.has(lower) || /^(.)\1+$/.test(trimmedPassword)) {
    return {
      valid: false,
      reason: 'Password is too common or trivial. Choose a stronger password with mixed characters.',
    };
  }
  return { valid: true };
}
