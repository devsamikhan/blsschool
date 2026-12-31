#!/usr/bin/env node
/**
 * Streaming AES-256-GCM Encrypted PostgreSQL Backup (Zero Unencrypted Temp Files)
 *
 * Streams `pg_dump --format=custom` stdout directly through AES-256-GCM cipher
 * into `<outDir>/bls-full-<timestamp>.dump.enc`. An unencrypted dump NEVER hits disk.
 *
 * Binary format:
 *   [5 bytes ASCII magic "BLSE1"] [12 bytes random IV] [ciphertext...] [16 bytes GCM authTag]
 *
 * Environment variables (NEVER pass secrets as CLI args or log them!):
 *   BLS_PG_URI           - PostgreSQL 17 connection string (with ?sslmode=require)
 *   BLS_PG_BIN_DIR       - Optional path to pg_dump.exe directory (default: PATH / user tools)
 *   BLS_BACKUP_OUT_DIR   - Output directory OUTSIDE Git repo (required)
 *   BLS_BACKUP_KEY_FILE  - Path to 32-byte key file (hex or raw base64) stored SEPARATELY from backups
 *                          If file does not exist and BLS_GENERATE_KEY_FILE=true, creates a new 32-byte key.
 *   BLS_SCHEMAS          - Comma-separated schemas (default: public,archive_pre_2027,archive_users_pre_phase1,supabase_migrations)
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAGIC = Buffer.from('BLSE1', 'ascii');
const IV_LEN = 12;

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

function loadOrCreateKey(keyFile) {
  if (!keyFile) {
    throw new Error('BLS_BACKUP_KEY_FILE is required (must be stored separately from backup files).');
  }
  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    const buf = /^[0-9a-f]{64}$/i.test(raw)
      ? Buffer.from(raw, 'hex')
      : Buffer.from(raw, 'base64');
    if (buf.length !== 32) {
      throw new Error('Existing backup key file must decode to exactly 32 bytes (256 bits).');
    }
    return buf;
  }
  if (process.env.BLS_GENERATE_KEY_FILE !== 'true') {
    throw new Error('Backup key file not found. Set BLS_GENERATE_KEY_FILE=true to generate a new 256-bit key.');
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, key.toString('base64'), { encoding: 'utf8', mode: 0o600 });
  return key;
}

function assertOutsideRepo(targetPath) {
  const resolved = path.resolve(targetPath).toLowerCase();
  const cwd = path.resolve(process.cwd()).toLowerCase();
  if (resolved === cwd || resolved.startsWith(cwd + path.sep)) {
    throw new Error(`Refusing to write backup or key inside workspace/Git repository: ${targetPath}`);
  }
}

async function main() {
  const pgUri = (process.env.BLS_PG_URI || '').trim();
  const outDir = (process.env.BLS_BACKUP_OUT_DIR || '').trim();
  const keyFile = (process.env.BLS_BACKUP_KEY_FILE || '').trim();
  const schemas = (
    process.env.BLS_SCHEMAS ||
    'public,archive_pre_2027,archive_users_pre_phase1,supabase_migrations'
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (!pgUri) throw new Error('BLS_PG_URI environment variable is required.');
  if (!outDir) throw new Error('BLS_BACKUP_OUT_DIR environment variable is required.');
  assertOutsideRepo(outDir);
  assertOutsideRepo(keyFile);

  const key = loadOrCreateKey(keyFile);
  fs.mkdirSync(outDir, { recursive: true });

  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const outFile = path.join(outDir, `bls-full-${ts}.dump.enc`);
  const shaFile = `${outFile}.sha256`;

  const pgDump = resolvePgBin('pg_dump');
  const args = [
    '--format=custom',
    '--no-owner',
    '--no-acl',
    '--encoding=UTF8',
    ...schemas.flatMap((s) => ['--schema', s]),
  ];

  // Pass connection URI via child env (PGDATABASE? libpq supports URI via argv? Better: parse into PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE/PGSSLMODE so password never sits in argv!)
  const parsed = new URL(pgUri);
  const childEnv = {
    ...process.env,
    PGHOST: parsed.hostname,
    PGPORT: parsed.port || '5432',
    PGUSER: decodeURIComponent(parsed.username),
    PGPASSWORD: decodeURIComponent(parsed.password),
    PGDATABASE: parsed.pathname.replace(/^\//, '') || 'postgres',
    PGSSLMODE: parsed.searchParams.get('sslmode') || 'require',
  };
  delete childEnv.BLS_PG_URI;

  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const fileHash = crypto.createHash('sha256');
  const outStream = fs.createWriteStream(outFile, { flags: 'wx', mode: 0o600 });

  outStream.write(MAGIC);
  fileHash.update(MAGIC);
  outStream.write(iv);
  fileHash.update(iv);

  let encryptedBytes = MAGIC.length + IV_LEN;
  let plainBytes = 0;
  let stderrBuf = '';

  const proc = spawn(pgDump, args, {
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  proc.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  await new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.stdout.on('data', (chunk) => {
      plainBytes += chunk.length;
      const enc = cipher.update(chunk);
      if (enc.length > 0) {
        encryptedBytes += enc.length;
        fileHash.update(enc);
        if (!outStream.write(enc)) {
          proc.stdout.pause();
          outStream.once('drain', () => proc.stdout.resume());
        }
      }
    });
    proc.on('close', (code) => {
      if (code !== 0) {
        outStream.destroy();
        fs.rmSync(outFile, { force: true });
        return reject(new Error(`pg_dump exited with code ${code}: ${stderrBuf.trim().slice(0, 500)}`));
      }
      const tail = cipher.final();
      const authTag = cipher.getAuthTag();
      if (tail.length > 0) {
        encryptedBytes += tail.length;
        fileHash.update(tail);
        outStream.write(tail);
      }
      encryptedBytes += authTag.length;
      fileHash.update(authTag);
      outStream.end(authTag, () => resolve());
    });
  });

  const sha256 = fileHash.digest('hex');
  fs.writeFileSync(shaFile, `${sha256}  ${path.basename(outFile)}\n`, 'utf8');

  // Zero-out key buffer in memory
  key.fill(0);

  console.log(
    JSON.stringify(
      {
        ok: true,
        timestampUtc: ts,
        encryptedFile: outFile,
        sha256File: shaFile,
        sha256,
        plainStreamBytes: plainBytes,
        encryptedBytes,
        schemas,
        cipher: 'aes-256-gcm',
        tempPlaintextFileCreated: false,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('[BACKUP ERROR]', err.message);
  process.exit(1);
});
