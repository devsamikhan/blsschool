#!/usr/bin/env node
/**
 * BLS ERP — Safe Legacy Credential Hashing Migrator (Dry-Run by Default)
 * ============================================================================
 * Converts legacy plaintext `password`, `pin`, and (optionally)
 * `parent_access_password` values into PBKDF2-SHA256 (100,000 rounds)
 * matching `supabase/functions/bls-auth/index.ts` format:
 *   pbkdf2$sha256$100000$<16-byte-hex-salt>$<32-byte-hex-derived>
 *
 * SECURITY RULES:
 *   - NEVER prints, logs, or writes any password, PIN, salt, or hash.
 *   - Prints aggregate counts ONLY.
 *   - Dry-run is DEFAULT. Mutates DB ONLY when BOTH `--apply` AND
 *     `--confirm-backup` flags are explicitly supplied.
 *   - Reads `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from process env.
 *
 * USAGE:
 *   node scripts/security/migrate-legacy-credentials.mjs
 *   node scripts/security/migrate-legacy-credentials.mjs --apply --confirm-backup
 *   node scripts/security/migrate-legacy-credentials.mjs --apply --confirm-backup --include-parent-pin
 * ============================================================================
 */

import { webcrypto } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const rawArgs = process.argv.slice(2);
const args = new Set(rawArgs);
const APPLY = args.has('--apply');
const CONFIRM_BACKUP = args.has('--confirm-backup');
const INCLUDE_PARENT_PIN = args.has('--include-parent-pin');
const iterFlagIdx = rawArgs.indexOf('--iterations');
const requestedIterations =
  iterFlagIdx >= 0 && rawArgs[iterFlagIdx + 1] ? Number(rawArgs[iterFlagIdx + 1]) : 100_000;
const ITERATIONS =
  Number.isInteger(requestedIterations) && requestedIterations >= 100_000 && requestedIterations <= 600_000
    ? requestedIterations
    : 100_000;

if (APPLY && !CONFIRM_BACKUP) {
  console.error('Refusing to mutate database without --confirm-backup flag.');
  process.exit(2);
}

const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

if (!supabaseUrl || !serviceRoleKey) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.');
  process.exit(2);
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPbkdf2(secret) {
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await webcrypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = new Uint8Array(
    await webcrypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
      keyMaterial,
      256
    )
  );
  return `pbkdf2$sha256$${ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

const isPbkdf2 = (v) => typeof v === 'string' && v.startsWith('pbkdf2$sha256$');

async function main() {
  const sb = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: rows, error } = await sb
    .from('users')
    .select('id, tenant_id, role, password, pin, parent_access_password, data');

  if (error) {
    console.error('Failed to query users:', error.message);
    process.exit(1);
  }

  const stats = {
    totalRows: rows.length,
    plaintextPasswordsFound: 0,
    plaintextPinsFound: 0,
    plaintextParentAccessFound: 0,
    upgradedPasswords: 0,
    upgradedPins: 0,
    upgradedParentAccess: 0,
    failedUpdates: 0,
  };

  for (const row of rows) {
    const data = row.data && typeof row.data === 'object' ? { ...row.data } : {};
    let dirty = false;
    const dbPatch = {};

    const plainPwd = String(row.password || data.password || '').trim();
    const hasHashPwd = isPbkdf2(data.passwordHash) || isPbkdf2(data.password_hash);
    if (plainPwd && !isPbkdf2(plainPwd) && !hasHashPwd) {
      stats.plaintextPasswordsFound += 1;
      if (APPLY) {
        data.passwordHash = await hashPbkdf2(plainPwd);
        data.password = '';
        data.hasPassword = true;
        data.passwordUpdatedAt = new Date().toISOString();
        dbPatch.password = '';
        dirty = true;
        stats.upgradedPasswords += 1;
      }
    }

    const plainPin = String(row.pin || data.pin || '').trim();
    const hasHashPin = isPbkdf2(data.pinHash) || isPbkdf2(data.pin_hash);
    if (plainPin && !isPbkdf2(plainPin) && !hasHashPin) {
      stats.plaintextPinsFound += 1;
      if (APPLY) {
        data.pinHash = await hashPbkdf2(plainPin);
        data.pin = '';
        data.hasPin = true;
        dbPatch.pin = '';
        dirty = true;
        stats.upgradedPins += 1;
      }
    }

    const plainParentPin = String(
      row.parent_access_password || data.parentAccessPassword || ''
    ).trim();
    const hasHashParentPin =
      isPbkdf2(data.parentAccessPasswordHash) || isPbkdf2(data.parent_access_password_hash);
    if (plainParentPin && !isPbkdf2(plainParentPin) && !hasHashParentPin) {
      stats.plaintextParentAccessFound += 1;
      if (APPLY && INCLUDE_PARENT_PIN) {
        data.parentAccessPasswordHash = await hashPbkdf2(plainParentPin);
        data.parentAccessPassword = '';
        data.hasParentPin = true;
        dbPatch.parent_access_password = '';
        dirty = true;
        stats.upgradedParentAccess += 1;
      }
    }

    if (APPLY && dirty) {
      dbPatch.data = data;
      dbPatch.updated_at = new Date().toISOString();
      const { error: upErr } = await sb
        .from('users')
        .update(dbPatch)
        .eq('id', row.id)
        .eq('tenant_id', row.tenant_id);
      if (upErr) {
        stats.failedUpdates += 1;
        console.error(`Update failed for row id=${row.id}: ${upErr.message}`);
      }
    }
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? 'APPLY' : 'DRY_RUN',
        includeParentPin: INCLUDE_PARENT_PIN,
        iterations: ITERATIONS,
        ...stats,
      },
      null,
      2
    )
  );
  if (stats.failedUpdates > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Migration error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
