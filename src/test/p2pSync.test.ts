import { describe, it, expect } from 'vitest';
import { encryptData, decryptData } from '../lib/storage/localSecureCache';
import { firebaseSignaling } from '../lib/p2p/firebaseSignaling';
import { webrtcManager } from '../lib/p2p/webrtcManager';

describe('WebRTC P2P & Firebase Signaling Integration Tests', () => {
  it('should initialize Firebase signaling for a user', () => {
    expect(() => firebaseSignaling.init('TEST_USER_001')).not.toThrow();
  });

  it('should encrypt and decrypt data using Web Crypto API or fallback', async () => {
    const testPayload = { homeworkId: 'HW-101', title: 'Math Algebra Quiz', marks: 100 };
    const encrypted = await encryptData(testPayload);
    expect(encrypted).toBeDefined();
    expect(typeof encrypted).toBe('string');

    const decrypted = await decryptData<typeof testPayload>(encrypted);
    expect(decrypted.homeworkId).toBe('HW-101');
    expect(decrypted.title).toBe('Math Algebra Quiz');
  });

  it('should initialize WebRTC manager without error', () => {
    expect(() => webrtcManager.init('TEST_USER_001')).not.toThrow();
  });
});
