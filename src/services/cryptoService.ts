/**
 * End-to-End Encryption (E2EE) Service using Web Crypto API (SubtleCrypto).
 * Uses ECDH (P-256) + HKDF-SHA-256 for Key Derivation and AES-256-GCM with AAD for Message Encryption.
 */

import { localChatDb } from './localChatDb';

const HKDF_SALT = new TextEncoder().encode('bls-e2ee-hkdf-salt-v1');
const HKDF_INFO = new TextEncoder().encode('bls-e2ee-v1:aes-256-gcm');
const DEFAULT_AAD_CONTEXT = 'bls-e2ee-v1';

interface StoredKeyPairRecord {
  publicKey?: CryptoKey;
  privateKey?: CryptoKey;
  publicKeyJwk?: JsonWebKey;
  privateKeyJwk?: JsonWebKey;
}

export class CryptoService {
  private keyPair: CryptoKeyPair | null = null;
  private sharedKeys: Map<string, CryptoKey> = new Map();

  private getCrypto(): Crypto {
    if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
      throw new Error('Web Crypto API (SubtleCrypto) is not available in this environment.');
    }
    return globalThis.crypto;
  }

  /**
   * Initializes local E2EE device keypair. Loads from IndexedDB or generates a new non-extractable one.
   */
  public async initKeyPair(): Promise<string> {
    const webCrypto = this.getCrypto();
    const saved = (await localChatDb.getKeyPair('device_keypair')) as StoredKeyPairRecord | null;

    if (saved?.publicKey && saved?.privateKey) {
      this.keyPair = {
        publicKey: saved.publicKey,
        privateKey: saved.privateKey,
      };
    } else if (saved?.publicKeyJwk && saved?.privateKeyJwk) {
      // Legacy migration: re-import private key as non-extractable and replace JWK record
      const publicKey = await webCrypto.subtle.importKey(
        'jwk',
        saved.publicKeyJwk,
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        []
      );
      const privateKey = await webCrypto.subtle.importKey(
        'jwk',
        saved.privateKeyJwk,
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveKey', 'deriveBits']
      );
      this.keyPair = { publicKey, privateKey };

      try {
        await localChatDb.saveKeyPair('device_keypair', {
          publicKey: this.keyPair.publicKey,
          privateKey: this.keyPair.privateKey,
        });
      } catch {
        // Ignore if environment storage cannot structured-clone CryptoKey
      }
    } else {
      this.keyPair = await webCrypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveKey', 'deriveBits']
      );

      await localChatDb.saveKeyPair('device_keypair', {
        publicKey: this.keyPair.publicKey,
        privateKey: this.keyPair.privateKey,
      });
    }

    const exportedPub = await webCrypto.subtle.exportKey('spki', this.keyPair.publicKey);
    return this.arrayBufferToBase64(exportedPub);
  }

  /**
   * Derives a 256-bit AES-GCM shared key with a peer's public key using ECDH -> HKDF-SHA-256.
   */
  public async getSharedKey(peerPublicKeyBase64: string, peerId: string): Promise<CryptoKey> {
    if (this.sharedKeys.has(peerId)) {
      return this.sharedKeys.get(peerId)!;
    }

    if (!this.keyPair) {
      await this.initKeyPair();
    }

    const webCrypto = this.getCrypto();
    const peerPubArrayBuffer = this.base64ToArrayBuffer(peerPublicKeyBase64);
    const peerPublicKey = await webCrypto.subtle.importKey(
      'spki',
      peerPubArrayBuffer,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );

    const sharedBits = await webCrypto.subtle.deriveBits(
      { name: 'ECDH', public: peerPublicKey },
      this.keyPair!.privateKey,
      256
    );

    const hkdfBaseKey = await webCrypto.subtle.importKey(
      'raw',
      sharedBits,
      'HKDF',
      false,
      ['deriveKey']
    );

    const sharedKey = await webCrypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: HKDF_SALT,
        info: HKDF_INFO,
      },
      hkdfBaseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    this.sharedKeys.set(peerId, sharedKey);
    return sharedKey;
  }

  /**
   * Encrypts plaintext string using AES-256-GCM bound with Additional Authenticated Data (AAD).
   */
  public async encryptText(
    text: string,
    sharedKey: CryptoKey,
    additionalDataContext: string = DEFAULT_AAD_CONTEXT
  ): Promise<{ cipherText: string; iv: string }> {
    const webCrypto = this.getCrypto();
    const encoder = new TextEncoder();
    const data = encoder.encode(text);
    const iv = webCrypto.getRandomValues(new Uint8Array(12));
    const additionalData = encoder.encode(additionalDataContext);

    const encryptedContent = await webCrypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData },
      sharedKey,
      data
    );

    return {
      cipherText: this.arrayBufferToBase64(encryptedContent),
      iv: this.arrayBufferToBase64(iv.buffer as ArrayBuffer),
    };
  }

  /**
   * Decrypts ciphertext using AES-256-GCM verified against Additional Authenticated Data (AAD).
   */
  public async decryptText(
    cipherTextBase64: string,
    ivBase64: string,
    sharedKey: CryptoKey,
    additionalDataContext: string = DEFAULT_AAD_CONTEXT
  ): Promise<string> {
    const webCrypto = this.getCrypto();
    const cipherData = this.base64ToArrayBuffer(cipherTextBase64);
    const ivData = this.base64ToArrayBuffer(ivBase64);
    const additionalData = new TextEncoder().encode(additionalDataContext);

    const decryptedContent = await webCrypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(ivData), additionalData },
      sharedKey,
      cipherData
    );

    return new TextDecoder().decode(decryptedContent);
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.byteLength; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return globalThis.btoa(binary);
  }

  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binaryString = globalThis.atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer as ArrayBuffer;
  }
}

export const cryptoService = new CryptoService();
