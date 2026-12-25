import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { toast } from 'sonner';
import { requestServerActivationToken } from '@/lib/security/serverAuthClient';

/**
 * SECURITY / V1 SEED RETIREMENT NOTICE:
 * - On native desktop (Tauri), existing v1 installations signed by `ROOT_ADMIN_SEED`
 *   in `src-tauri/src/activation.rs` continue to be verified during the migration
 *   grace period so installed campus PCs are not locked out.
 * - Retire `ROOT_ADMIN_SEED` by building desktop releases with
 *   `BLS_ACTIVATION_V2_PUBKEY_HEX` pinned and `BLS_DISABLE_LOCAL_SIGNING=true`
 *   once all nodes have re-activated with server-signed v2 Ed25519 bundles
 *   from the `bls-activation` Edge Function.
 * - On Web/PWA, unsigned payloads, fake placeholder signatures, and unpinned
 *   public keys are ALWAYS rejected (fail-closed).
 */

export interface ActiveSession {
  is_activated: boolean;
  device_id: string;
  school_id: string;
  user_id: string;
  name: string;
  role: string;
  permissions: string[];
  activated_at: string;
  expires_at?: number;
  payload_b64?: string;
  signature_hex?: string;
  public_key_hex?: string;
  key_version?: string;
}

const ALLOWED_ACTIVATION_ROLES = new Set([
  'superadmin',
  'admin',
  'principal',
  'vice_principal',
  'accountant',
  'teacher',
  'parent',
  'student',
]);

const ALLOWED_ACTIVATION_PERMISSIONS = new Set([
  'users.view',
  'users.create',
  'users.edit',
  'users.archive',
  'users.reset_credentials',
  'users.manage_permissions',
  'approvals.review',
  'fees.collect',
  'fees.waive',
  'salary.disburse',
  'attendance.unlock',
  'reports.export',
]);

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const HEX_128_RE = /^[0-9a-fA-F]{128}$/;

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function getPinnedV2PublicKeyHex(): string | null {
  const envVal = (import.meta.env.VITE_BLS_ACTIVATION_V2_PUBKEY_HEX || '').trim().toLowerCase();
  return HEX_64_RE.test(envVal) ? envVal : null;
}

async function verifyEd25519BundleSignature(
  payloadB64: string,
  signatureHex: string,
  publicKeyHex: string
): Promise<{ valid: boolean; reason?: string }> {
  const pinnedV2PubKey = getPinnedV2PublicKeyHex();
  if (!pinnedV2PubKey) {
    return {
      valid: false,
      reason: 'Server v2 Ed25519 public key (VITE_BLS_ACTIVATION_V2_PUBKEY_HEX) is not pinned.',
    };
  }
  if (!HEX_128_RE.test(signatureHex.trim()) || !HEX_64_RE.test(publicKeyHex.trim())) {
    return {
      valid: false,
      reason: 'Invalid Ed25519 signature or public key encoding.',
    };
  }
  if (publicKeyHex.trim().toLowerCase() !== pinnedV2PubKey) {
    return {
      valid: false,
      reason: 'Activation public key does not match the pinned server authority key.',
    };
  }
  if (!globalThis.crypto?.subtle) {
    return {
      valid: false,
      reason: 'Web Crypto API unavailable; cannot verify Ed25519 activation signature.',
    };
  }
  try {
    const pubKeyBytes = hexToBytes(pinnedV2PubKey);
    const sigBytes = hexToBytes(signatureHex.trim());
    const msgBytes = new TextEncoder().encode(payloadB64);
    const pubKey = await globalThis.crypto.subtle.importKey(
      'raw',
      pubKeyBytes as BufferSource,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    const verified = await globalThis.crypto.subtle.verify(
      'Ed25519',
      pubKey,
      sigBytes as BufferSource,
      msgBytes as BufferSource
    );
    return verified
      ? { valid: true }
      : { valid: false, reason: 'Ed25519 signature verification failed.' };
  } catch {
    return {
      valid: false,
      reason: 'Ed25519 verification unsupported or signature malformed in this runtime.',
    };
  }
}

const isNonEmptyString = (val: unknown): val is string =>
  typeof val === 'string' && val.trim().length > 0;

const isTokenExpired = (expiresAt: unknown): boolean => {
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) {
    return true;
  }
  const nowComparison = expiresAt < 1e12 ? Math.floor(Date.now() / 1000) : Date.now();
  return expiresAt <= nowComparison;
};

const isValidWebActiveSession = (session: unknown): session is ActiveSession => {
  if (!session || typeof session !== 'object') return false;
  const s = session as Partial<ActiveSession>;
  const role = isNonEmptyString(s.role) ? s.role.trim().toLowerCase() : '';
  return (
    s.is_activated === true &&
    isNonEmptyString(s.device_id) &&
    isNonEmptyString(s.school_id) &&
    isNonEmptyString(s.user_id) &&
    isNonEmptyString(s.name) &&
    ALLOWED_ACTIVATION_ROLES.has(role) &&
    Array.isArray(s.permissions) &&
    s.permissions.every((p) => typeof p === 'string' && ALLOWED_ACTIVATION_PERMISSIONS.has(p)) &&
    isNonEmptyString(s.payload_b64) &&
    isNonEmptyString(s.signature_hex) &&
    HEX_128_RE.test(s.signature_hex.trim()) &&
    isNonEmptyString(s.public_key_hex) &&
    HEX_64_RE.test(s.public_key_hex.trim()) &&
    !isTokenExpired(s.expires_at)
  );
};

interface ActivationContextType {
  isActivated: boolean;
  activeSession: ActiveSession | null;
  isLoading: boolean;
  activateDevice: (tokenBundle: string) => Promise<boolean>;
  deactivateDevice: () => void;
  generateToken: (params: {
    schoolId: string;
    userId: string;
    name: string;
    role: string;
    permissions?: string[];
    validityDays?: number;
  }) => Promise<string>;
}

const ActivationContext = createContext<ActivationContextType | undefined>(undefined);

export function ActivationProvider({ children }: { children: ReactNode }) {
  const [isActivated, setIsActivated] = useState<boolean>(false);
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

  const checkStatus = async () => {
    setIsLoading(true);
    try {
      if (isTauri) {
        const { invoke } = await import('@tauri-apps/api/core');
        const session: ActiveSession | null = await invoke('check_activation_status');
        if (session && session.is_activated) {
          setIsActivated(true);
          setActiveSession(session);
        } else {
          setIsActivated(false);
          setActiveSession(null);
        }
      } else {
        // Web / PWA fallback storage — ALWAYS re-verify pinned Ed25519 signature on load
        const stored = localStorage.getItem('bls_device_activation');
        if (stored) {
          const session: unknown = JSON.parse(stored);
          if (isValidWebActiveSession(session)) {
            const sigCheck = await verifyEd25519BundleSignature(
              session.payload_b64!,
              session.signature_hex!,
              session.public_key_hex!
            );
            if (!sigCheck.valid) {
              console.error('[ActivationContext] Stored web activation rejected:', sigCheck.reason);
              localStorage.removeItem('bls_device_activation');
              setIsActivated(false);
              setActiveSession(null);
            } else {
              const decodedPayload = JSON.parse(
                decodeURIComponent(escape(atob(session.payload_b64!)))
              ) as Record<string, unknown>;
              const signedRole = String(decodedPayload.role || '').trim().toLowerCase();
              const signedSchoolId = String(decodedPayload.school_id || '').trim();
              const signedUserId = String(decodedPayload.user_id || '').trim();
              if (
                signedRole !== session.role.trim().toLowerCase() ||
                signedSchoolId !== session.school_id ||
                signedUserId !== session.user_id ||
                isTokenExpired(decodedPayload.expires_at)
              ) {
                localStorage.removeItem('bls_device_activation');
                setIsActivated(false);
                setActiveSession(null);
              } else {
                setIsActivated(true);
                setActiveSession({
                  ...session,
                  role: signedRole,
                });
              }
            }
          } else {
            localStorage.removeItem('bls_device_activation');
            setIsActivated(false);
            setActiveSession(null);
          }
        } else {
          setIsActivated(false);
          setActiveSession(null);
        }
      }
    } catch (e) {
      console.warn('[ActivationContext] Status check error:', e);
      setIsActivated(false);
      setActiveSession(null);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    checkStatus();
  }, []);

  const activateDevice = async (tokenBundle: string): Promise<boolean> => {
    try {
      if (isTauri) {
        const { invoke } = await import('@tauri-apps/api/core');
        const session: ActiveSession = await invoke('activate_user_session', { tokenBundle });
        setIsActivated(true);
        setActiveSession(session);
        toast.success('Device Cryptographically Activated', {
          description: `Provisioned for ${session.name} (${session.role.toUpperCase()})`,
        });
        return true;
      } else {
        // Web / PWA client validation
        let envelope: Record<string, unknown>;
        try {
          const raw = JSON.parse(tokenBundle);
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error('Invalid token bundle format');
          }
          envelope = raw as Record<string, unknown>;
        } catch {
          const decoded = JSON.parse(decodeURIComponent(escape(atob(tokenBundle))));
          if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
            throw new Error('Invalid token bundle format');
          }
          envelope = decoded as Record<string, unknown>;
        }

        if (
          !isNonEmptyString(envelope.payload_b64) ||
          !isNonEmptyString(envelope.signature_hex) ||
          !isNonEmptyString(envelope.public_key_hex)
        ) {
          throw new Error('Missing signed token payload, signature, or authority public key');
        }

        // Real cryptographic Ed25519 verification against pinned server v2 authority key
        const sigCheck = await verifyEd25519BundleSignature(
          envelope.payload_b64,
          envelope.signature_hex,
          envelope.public_key_hex
        );
        if (!sigCheck.valid) {
          throw new Error(sigCheck.reason || 'Cryptographic signature verification failed');
        }

        const decodedPayload = JSON.parse(
          decodeURIComponent(escape(atob(envelope.payload_b64)))
        );
        if (!decodedPayload || typeof decodedPayload !== 'object' || Array.isArray(decodedPayload)) {
          throw new Error('Invalid token payload');
        }
        const payload = decodedPayload as Record<string, unknown>;

        if (
          !isNonEmptyString(payload.school_id) ||
          !isNonEmptyString(payload.user_id) ||
          !isNonEmptyString(payload.name) ||
          !isNonEmptyString(payload.role)
        ) {
          throw new Error('Token payload missing required identity fields');
        }

        const normalizedRole = payload.role.trim().toLowerCase();
        if (!ALLOWED_ACTIVATION_ROLES.has(normalizedRole)) {
          throw new Error(`Unsupported activation role: ${normalizedRole}`);
        }

        if (isTokenExpired(payload.expires_at)) {
          throw new Error('Activation token has expired or lacks expiry');
        }

        const rawPerms = Array.isArray(payload.permissions) ? payload.permissions : [];
        const validatedPermissions = rawPerms.filter(
          (p): p is string => typeof p === 'string' && ALLOWED_ACTIVATION_PERMISSIONS.has(p)
        );
        if (rawPerms.some((p) => String(p).toLowerCase() === 'all')) {
          throw new Error('Unsigned or wildcard "all" permissions are not accepted.');
        }

        const session: ActiveSession = {
          is_activated: true,
          device_id: 'web-node-' + crypto.randomUUID().slice(0, 8),
          school_id: payload.school_id,
          user_id: payload.user_id,
          name: payload.name,
          role: normalizedRole,
          permissions: validatedPermissions,
          activated_at: new Date().toISOString(),
          expires_at: payload.expires_at as number,
          payload_b64: envelope.payload_b64,
          signature_hex: envelope.signature_hex,
          public_key_hex: envelope.public_key_hex,
          key_version: typeof envelope.key_version === 'string' ? envelope.key_version : 'v2',
        };

        if (!isValidWebActiveSession(session)) {
          throw new Error('Invalid activation session');
        }

        localStorage.setItem('bls_device_activation', JSON.stringify(session));
        setIsActivated(true);
        setActiveSession(session);
        toast.success('Device Activated Successfully', {
          description: `Provisioned for ${session.name} (${session.role.toUpperCase()})`,
        });
        return true;
      }
    } catch (err: unknown) {
      setIsActivated(false);
      setActiveSession(null);
      const message =
        typeof err === 'string'
          ? err
          : err instanceof Error
            ? err.message
            : 'Invalid or expired token';
      toast.error('Activation Failed', {
        description: message,
      });
      return false;
    }
  };

  const deactivateDevice = () => {
    localStorage.removeItem('bls_device_activation');
    setIsActivated(false);
    setActiveSession(null);
    toast.info('Device Deactivated', {
      description: 'Local session cleared. Device reset to uninitialized state.',
    });
  };

  const generateToken = async (params: {
    schoolId: string;
    userId: string;
    name: string;
    role: string;
    permissions?: string[];
    validityDays?: number;
  }): Promise<string> => {
    const requestedRole = params.role.trim().toLowerCase();
    if (!ALLOWED_ACTIVATION_ROLES.has(requestedRole)) {
      throw new Error(`Unsupported target role: ${params.role}`);
    }

    const requestedPermissions = (params.permissions || []).filter(
      (p) => typeof p === 'string' && p.trim().length > 0
    );

    if (isTauri) {
      const { invoke } = await import('@tauri-apps/api/core');
      const token: string = await invoke('admin_create_user', {
        schoolId: params.schoolId,
        userId: params.userId,
        name: params.name,
        role: requestedRole,
        permissions: requestedPermissions,
        validityDays: params.validityDays || 365,
      });
      if (!token) {
        throw new Error('Native activation signer returned an empty token.');
      }
      return token;
    }

    // Web/PWA: NEVER mint fake unsigned client-side signatures. Require server Edge Function signing.
    const res = await requestServerActivationToken({
      school_id: params.schoolId,
      user_id: params.userId,
      name: params.name,
      role: requestedRole,
      permissions: requestedPermissions,
      validity_days: params.validityDays || 365,
    });
    if (!res.ok || !res.bundle) {
      throw new Error(
        res.error ||
          'Server-side activation signing (bls-activation) is required on Web/PWA.'
      );
    }
    return JSON.stringify(res.bundle);
  };

  return (
    <ActivationContext.Provider
      value={{
        isActivated,
        activeSession,
        isLoading,
        activateDevice,
        deactivateDevice,
        generateToken,
      }}
    >
      {children}
    </ActivationContext.Provider>
  );
}

export function useActivation() {
  const context = useContext(ActivationContext);
  if (!context) {
    throw new Error('useActivation must be used within an ActivationProvider');
  }
  return context;
}
