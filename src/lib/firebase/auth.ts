/**
 * Firebase Authentication client module (Option C foundation).
 *
 * Target Auth Flow (Phase 6+ — NOT active yet):
 * - Cloud Run API verifies PBKDF2-SHA256 password / PIN / verified Family Login
 *   against Cloud SQL PostgreSQL and mints a Firebase Custom Token carrying
 *   minimal claims (`tenant_id`, `bls_role`, `school_id`).
 * - Client exchanges that token via `signInWithFirebaseCustomToken()`.
 * - Auto-refreshed 1-hour RS256 ID Tokens authorize all Cloud Run requests.
 *
 * Never stores plaintext passwords or logs tokens.
 */

import {
  getAuth,
  signInWithCustomToken,
  signOut,
  onAuthStateChanged,
  type Auth,
  type User as FirebaseUser,
  type Unsubscribe,
} from 'firebase/auth';
import { getFirebaseFoundationApp } from './app';

let cachedAuth: Auth | null = null;

export function getFirebaseFoundationAuth(): Auth | null {
  const app = getFirebaseFoundationApp();
  if (!app) return null;
  if (!cachedAuth || cachedAuth.app.name !== app.name) {
    cachedAuth = getAuth(app);
  }
  return cachedAuth;
}

export async function signInWithFirebaseCustomToken(
  customToken: string
): Promise<FirebaseUser | null> {
  const trimmed = customToken.trim();
  if (!trimmed) {
    throw new Error('Custom authentication token is required.');
  }
  const auth = getFirebaseFoundationAuth();
  if (!auth) {
    throw new Error('Firebase Authentication is not configured in this environment.');
  }
  const cred = await signInWithCustomToken(auth, trimmed);
  return cred.user;
}

export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const auth = getFirebaseFoundationAuth();
  const currentUser = auth?.currentUser;
  if (!currentUser) return null;
  return currentUser.getIdToken(forceRefresh);
}

export async function signOutFirebaseFoundation(): Promise<void> {
  const auth = getFirebaseFoundationAuth();
  if (!auth) return;
  await signOut(auth);
}

export function subscribeFirebaseAuthState(
  listener: (user: FirebaseUser | null) => void
): Unsubscribe {
  const auth = getFirebaseFoundationAuth();
  if (!auth) {
    return () => {};
  }
  return onAuthStateChanged(auth, listener);
}
