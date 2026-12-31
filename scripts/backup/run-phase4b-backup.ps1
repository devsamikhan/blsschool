<#
.SYNOPSIS
  BLS ERP Phase 4B — Zero-Temp-File Streaming AES-256-GCM 3-Copy Backup & Isolated PG 17 Restore Test.
.NOTES
  - NEVER pass passwords on the command line or paste them in chat.
  - Encryption key is stored SEPARATELY from backup files, ACL-restricted to the current Windows user.
  - Restores ONLY into a temporary isolated localhost:54399 PostgreSQL 17 cluster (never live Supabase).
#>
param(
  [string]$BackupRoot = "C:\BLS-Secure-Backups",
  [string]$KeyRoot    = "C:\BLS-Secure-Keys",
  [string]$Copy2Dir   = "",
  [string]$Copy3Dir   = "",
  [switch]$SkipRestoreTest
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pgBin = Join-Path $env:USERPROFILE "tools\pg17\pgsql\bin"
if (-not (Test-Path (Join-Path $pgBin "pg_dump.exe"))) {
  $pgBin = "C:\Program Files\PostgreSQL\17\bin"
}
if (-not (Test-Path (Join-Path $pgBin "pg_dump.exe"))) {
  throw "PostgreSQL 17 pg_dump.exe not found in $env:USERPROFILE\tools\pg17\pgsql\bin or C:\Program Files\PostgreSQL\17\bin"
}

$ts = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$copy1Dir = Join-Path $BackupRoot $ts
New-Item -ItemType Directory -Force -Path $copy1Dir | Out-Null
New-Item -ItemType Directory -Force -Path $KeyRoot | Out-Null

# Restrict key folder ACL to current user only
icacls $KeyRoot /inheritance:r /grant:r "${env:USERDOMAIN}\${env:USERNAME}:(OI)(CI)F" | Out-Null
$keyFile = Join-Path $KeyRoot "bls-backup-$ts.key"

$secUri = Read-Host "Paste Supabase PostgreSQL 17 URI (input hidden, sslmode=require recommended)" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secUri)
try {
  $env:BLS_PG_URI = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

try {
  $env:BLS_PG_BIN_DIR = $pgBin
  $env:BLS_BACKUP_OUT_DIR = $copy1Dir
  $env:BLS_BACKUP_KEY_FILE = $keyFile
  $env:BLS_GENERATE_KEY_FILE = "true"

  Write-Host "`n[1/4] Streaming pg_dump directly into AES-256-GCM encrypted Copy 1..."
  $backupJson = node (Join-Path $scriptDir "stream-encrypt-backup.mjs")
  if ($LASTEXITCODE -ne 0) { throw "Streaming backup failed." }
  $backupMeta = $backupJson | ConvertFrom-Json
  $encFile = $backupMeta.encryptedFile
  $expectedSha = $backupMeta.sha256
  Write-Host "  Copy 1 OK: $encFile"
  Write-Host "  SHA-256  : $expectedSha"
  Write-Host "  Key file : $keyFile (ACL restricted — copy to password manager & store separately!)"
} finally {
  Remove-Item Env:BLS_PG_URI -ErrorAction SilentlyContinue
  Remove-Item Env:BLS_GENERATE_KEY_FILE -ErrorAction SilentlyContinue
}

# Copy 2 (Private Cloud) & Copy 3 (Offline USB) with independent SHA-256 check
foreach ($target in @(
  @{ Label = "Copy 2 (Private Cloud)"; Dir = $Copy2Dir },
  @{ Label = "Copy 3 (Offline USB)";   Dir = $Copy3Dir }
)) {
  if ($target.Dir) {
    if (-not (Test-Path $target.Dir)) {
      throw "$($target.Label) destination does not exist: $($target.Dir)"
    }
    if ($target.Label -like "Copy 3*") {
      $driveLetter = (Split-Path -Qualifier (Resolve-Path $target.Dir).Path).TrimEnd(':')
      $vol = Get-Volume -DriveLetter $driveLetter -ErrorAction SilentlyContinue
      if ($vol -and $vol.DriveType -eq 'Fixed' -and $driveLetter.ToUpper() -eq 'C') {
        throw "Copy 3 must be on a separate removable/offline drive, not fixed drive C:!"
      }
    }
    $destSub = Join-Path $target.Dir "BLS-Backup-$ts"
    New-Item -ItemType Directory -Force -Path $destSub | Out-Null
    $destEnc = Join-Path $destSub (Split-Path -Leaf $encFile)
    Copy-Item -Path $encFile -Destination $destEnc -Force
    Copy-Item -Path "$encFile.sha256" -Destination "$destEnc.sha256" -Force
    $destSha = (Get-FileHash $destEnc -Algorithm SHA256).Hash.ToLower()
    if ($destSha -ne $expectedSha.ToLower()) {
      throw "$($target.Label) SHA-256 MISMATCH!"
    }
    Write-Host "  $($target.Label) LOCAL FILE VERIFIED: $destEnc ($destSha)"
    if ($target.Label -like "Copy 2*" -and $target.Dir -match "OneDrive") {
      if (Get-Process -Name OneDrive -ErrorAction SilentlyContinue) {
        Write-Host "  [NOTE] OneDrive process is running — confirm cloud checkmark (green tick) finishes uploading!"
      } else {
        Write-Host "  [WARNING] OneDrive process is NOT running — cloud sync is PENDING until OneDrive launches & signs in!"
      }
    }
  } else {
    Write-Host "  $($target.Label) SKIPPED (pass -Copy2Dir / -Copy3Dir to write & verify)"
  }
}

if (-not $SkipRestoreTest) {
  Write-Host "`n[3/4] Spinning up isolated local PostgreSQL 17 cluster (127.0.0.1:54399)..."
  $pgData = Join-Path $env:TEMP "bls_pg17_recovery_$ts"
  $pgLog  = Join-Path $env:TEMP "bls_pg17_recovery_$ts.log"
  $port   = 54399
  $tempPw = [Convert]::ToBase64String((1..18 | ForEach-Object { Get-Random -Maximum 256 }))
  $pwFile = Join-Path $env:TEMP "bls_pg17_pw_$ts.tmp"
  [IO.File]::WriteAllText($pwFile, $tempPw)
  try {
    & (Join-Path $pgBin "initdb.exe") -D $pgData -U postgres --pwfile=$pwFile --encoding=UTF8 --locale=C -A scram-sha-256 | Out-Null
    Remove-Item $pwFile -Force -ErrorAction SilentlyContinue
    Add-Content -Path (Join-Path $pgData "postgresql.conf") -Value "`nlisten_addresses = '127.0.0.1'`nport = $port`n"
    $pgProc = Start-Process -FilePath (Join-Path $pgBin "postgres.exe") -ArgumentList @("-D", "`"$pgData`"") -PassThru -WindowStyle Hidden
    for ($i = 0; $i -lt 20; $i++) {
      & (Join-Path $pgBin "pg_isready.exe") -h 127.0.0.1 -p $port 2>$null | Out-Null
      if ($LASTEXITCODE -eq 0) { break }
      Start-Sleep -Milliseconds 500
    }

    $env:PGPASSWORD = $tempPw
    & (Join-Path $pgBin "psql.exe") -h 127.0.0.1 -p $port -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE bls_recovery_test;" | Out-Null
    & (Join-Path $pgBin "psql.exe") -h 127.0.0.1 -p $port -U postgres -d bls_recovery_test -v ON_ERROR_STOP=1 -c "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions; CREATE SCHEMA IF NOT EXISTS auth; CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS \$\$ SELECT '{}'::jsonb; \$\$; CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS \$\$ SELECT NULL::uuid; \$\$; DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF; IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF; END \$\$;" | Out-Null

    $env:BLS_BACKUP_ENC_FILE = $encFile
    $env:BLS_BACKUP_KEY_FILE = $keyFile
    $env:BLS_EXPECTED_SHA256 = $expectedSha
    $env:BLS_RESTORE_PG_URI  = "postgresql://postgres:$([uri]::EscapeDataString($tempPw))@127.0.0.1:$port/bls_recovery_test?sslmode=disable"

    Write-Host "[4/4] Streaming decrypt -> pg_restore -> verifying 60 tables & 25 SHA-256 digests..."
    node (Join-Path $scriptDir "stream-decrypt-restore.mjs")
    if ($LASTEXITCODE -ne 0) { throw "Streaming restore test FAILED!" }

    $verifyOut = Join-Path $copy1Dir "recovery-verification-$ts.txt"
    & (Join-Path $pgBin "psql.exe") -h 127.0.0.1 -p $port -U postgres -d bls_recovery_test -v ON_ERROR_STOP=1 -f (Join-Path $scriptDir "verify-recovery-checksums.sql") | Tee-Object -FilePath $verifyOut
    Write-Host "`nRecovery verification report saved (zero PII/passwords): $verifyOut"
  } finally {
    Remove-Item $pwFile -Force -ErrorAction SilentlyContinue
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:BLS_RESTORE_PG_URI -ErrorAction SilentlyContinue
    Remove-Item Env:BLS_BACKUP_ENC_FILE -ErrorAction SilentlyContinue
    Remove-Item Env:BLS_EXPECTED_SHA256 -ErrorAction SilentlyContinue
    if (Test-Path (Join-Path $pgData "postmaster.pid")) {
      & (Join-Path $pgBin "pg_ctl.exe") -D $pgData stop -m immediate | Out-Null
    }
    Remove-Item $pgData -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $pgLog -Force -ErrorAction SilentlyContinue
  }
}

Write-Host "`nDONE. Remember: backup files remain encrypted at rest with zero temp plaintext dumps."
