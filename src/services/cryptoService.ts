/**
 * End-to-End Encryption (E2EE) Service using Web Crypto API (SubtleCrypto).
 * Uses ECDH (P-256) for Key Exchange and AES-256-GCM for Message Encryption.
 */

import { localChatDb } from './localChatDb';

export class CryptoService {
  private keyPair: CryptoKeyPair | null = null;
  private sharedKeys: Map<string, CryptoKey> = new Map();

  /**
   * Initializes local E2EE device keypair. Loads from IndexedDB or generates a new one.
   */
  public async initKeyPair(): Promise<string> {
    const saved = await localChatDb.getKeyPair('device_keypair');
    if (saved) {
      this.keyPair = {
        publicKey: await window.crypto.subtle.importKey(
          'jwk',
          saved.publicKeyJwk,
          { name: 'ECDH', namedCurve: 'P-256' },
          true,
          []
        ),
        privateKey: await window.crypto.subtle.importKey(
          'jwk',
          saved.privateKeyJwk,
          { name: 'ECDH', namedCurve: 'P-256' },
          true,
          ['deriveKey', 'deriveBits']
        ),
      };
    } else {
      this.keyPair = await window.crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveKey', 'deriveBits']
      );

      const pubJwk = await window.crypto.subtle.exportKey('jwk', this.keyPair.publicKey);
      const privJwk = await window.crypto.subtle.exportKey('jwk', this.keyPair.privateKey);

      await localChatDb.saveKeyPair('device_keypair', {
        publicKeyJwk: pubJwk,
        privateKeyJwk: privJwk,
      });
    }

    const exportedPub = await window.crypto.subtle.exportKey('spki', this.keyPair.publicKey);
    return this.arrayBufferToBase64(exportedPub);
  }

  /**
   * Derives shared secret key with a peer's public key
   */
  public async getSharedKey(peerPublicKeyBase64: string, peerId: string): Promise<CryptoKey> {
    if (this.sharedKeys.has(peerId)) {
      return this.sharedKeys.get(peerId)!;
    }

    if (!this.keyPair) {
      await this.initKeyPair();
    }

    const peerPubArrayBuffer = this.base64ToArrayBuffer(peerPublicKeyBase64);
    const peerPublicKey = await window.crypto.subtle.importKey(
      'spki',
      peerPubArrayBuffer,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      []
    );

    const sharedKey = await window.crypto.subtle.deriveKey(
      { name: 'ECDH', public: peerPublicKey },
      this.keyPair!.privateKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    this.sharedKeys.set(peerId, sharedKey);
    return sharedKey;
  }

  /**
   * Encrypts plaintext string using AES-256-GCM
   */
  public async encryptText(text: string, sharedKey: CryptoKey): Promise<{ cipherText: string; iv: string }> {
    const encoder = new TextEncoder();
    const data = encoder.encode(text);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));

    const encryptedContent = await window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      sharedKey,
      data
    );

    return {
      cipherText: this.arrayBufferToBase64(encryptedContent),
      iv: this.arrayBufferToBase64(iv.buffer as ArrayBuffer),
    };
  }

  /**
   * Decrypts ciphertext using AES-256-GCM
   */
  public async decryptText(cipherTextBase64: string, ivBase64: string, sharedKey: CryptoKey): Promise<string> {
    const cipherData = this.base64ToArrayBuffer(cipherTextBase64);
    const ivData = this.base64ToArrayBuffer(ivBase64);

    const decryptedContent = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(ivData) },
      sharedKey,
      cipherData
    );

    const decoder = new TextDecoder();
    return decoder.decode(decryptedContent);
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  }

  private base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binaryString = window.atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer as ArrayBuffer;
  }
}

export const cryptoService = new CryptoService();
