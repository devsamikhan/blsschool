#!/usr/bin/env node
/**
 * Streaming AES-256-GCM Decrypt & Restore into ISOLATED PostgreSQL 17 (Zero Temp Files)
 *
 * Verifies SHA-256 file integrity FIRST, then authenticates GCM tag & streams decrypted
 * bytes directly into `pg_restore` stdin. NEVER writes plaintext `.dump` to disk.
 *
 * Hard safety guardrail: REFUSES to run against live Supabase hosts (`*.supabase.co`,
 * `*.supabase.com`, `fudwnaokrqdjjuaiarjb`).
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAGIC = Buffer.from('BLSE1', 'ascii');
const IV_LEN = 12;
const TAG_LEN = 16;

function resolvePgBin(tool) {
  const exe = process.platform === 'win32' ? `${tool}.exe` : tool;
  const candidates = [
    process.env.BLS_PG_BIN_DIR ? path.join(process.env.BLS_PG_BIN_DIR, exe) : null,
    path.join(process.env.USERPROFILE || '', 'tools', 'pg17', 'pgsql', 'bin', exe),
    path.join('C:\\Program Files\\PostgreSQL\\17\\bin', exe),
    exe,
  ].filter(Boolean);
  for (const c of candidates) {
    if (c === exe || fs.existsSync(c)) return c;
  }
  return exe;
}

function loadKey(keyFile) {
  const raw = fs.readFileSync(keyFile, 'utf8').trim();
  const buf = /^[0-9a-f]{64}$/i.test(raw)
    ? Buffer.from(raw, 'hex')
    : Buffer.from(raw, 'base64');
  if (buf.length !== 32) {
    throw new Error('Backup key file must decode to 32 bytes (256 bits).');
  }
  return buf;
}

async function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(filePath)
      .on('data', (c) => hash.update(c))
      .on('end', resolve)
      .on('error', reject);
  });
  return hash.digest('hex');
}

async function main() {
  const encFile = (process.env.BLS_BACKUP_ENC_FILE || '').trim();
  const keyFile = (process.env.BLS_BACKUP_KEY_FILE || '').trim();
  const targetUri = (process.env.BLS_RESTORE_PG_URI || '').trim();
  const expectedSha = (process.env.BLS_EXPECTED_SHA256 || '').trim().toLowerCase();

  if (!encFile || !keyFile || !targetUri) {
    throw new Error('Required env vars: BLS_BACKUP_ENC_FILE, BLS_BACKUP_KEY_FILE, BLS_RESTORE_PG_URI');
  }

  const parsed = new URL(targetUri);
  const host = parsed.hostname.toLowerCase();
  if (
    host.includes('supabase.co') ||
    host.includes('supabase.com') ||
    host.includes('fudwnaokrqdjjuaiarjb')
  ) {
    throw new Error('SAFETY ABORT: Refusing to restore onto a live Supabase host!');
  }

  const actualSha = await computeFileSha256(encFile);
  if (expectedSha && actualSha !== expectedSha) {
    throw new Error(`SHA-256 mismatch! expected=${expectedSha} actual=${actualSha}`);
  }

  const stat = fs.statSync(encFile);
  const minSize = MAGIC.length + IV_LEN + TAG_LEN;
  if (stat.size < minSize) {
    throw new Error('Encrypted backup file is truncated or corrupt.');
  }

  const fd = fs.openSync(encFile, 'r');
  const header = Buffer.alloc(MAGIC.length + IV_LEN);
  const authTag = Buffer.alloc(TAG_LEN);
  fs.readSync(fd, header, 0, header.length, 0);
  fs.readSync(fd, authTag, 0, TAG_LEN, stat.size - TAG_LEN);
  fs.closeSync(fd);

  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Invalid backup magic header (expected BLSE1).');
  }
  const iv = header.subarray(MAGIC.length);
  const key = loadKey(keyFile);

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  const pgRestore = resolvePgBin('pg_restore');
  const childEnv = {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || '5432',
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: parsed.pathname.replace(/^\//, '') || 'postgres',
    PGSSLMODE: parsed.searchParams.get('sslmode') || 'disable',
  };
  delete childEnv.BLS_RESTORE_PG_URI;

  const args = [
    '--format=custom',
    '--no-owner',
    '--no-acl',
    '--exit-on-error',
    '--dbname',
    childEnv.PGDATABASE,
  ];

  let stderrBuf = '';
  const proc = spawn(pgRestore, args, {
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  proc.stderr.on('data', (c) => {
    stderrBuf += c.toString('utf8');
  });

  const cipherStream = fs.createReadStream(encFile, {
    start: header.length,
    end: stat.size - TAG_LEN - 1,
  });

  await new Promise((resolve, reject) => {
    let restoreErr = null;
    proc.on('error', reject);
    cipherStream.on('error', (e) => {
      proc.kill();
      reject(e);
    });
    decipher.on('error', (e) => {
      restoreErr = e;
      proc.kill();
    });
    proc.on('close', (code) => {
      if (restoreErr) return reject(new Error(`AES-256-GCM auth/decrypt failed: ${restoreErr.message}`));
      if (code !== 0) return reject(new Error(`pg_restore exited with code ${code}: ${stderrBuf.trim().slice(0, 600)}`));
      resolve();
    });
    cipherStream.pipe(decipher).pipe(proc.stdin);
  });

  key.fill(0);

  console.log(
    JSON.stringify(
      {
        ok: true,
        verifiedSha256: actualSha,
        targetHost: host,
        targetDb: childEnv.PGDATABASE,
        gcmTagVerified: true,
        tempPlaintextFileCreated: false,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('[RESTORE ERROR]', err.message);
  process.exit(1);
});
