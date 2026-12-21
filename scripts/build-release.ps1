<#
.SYNOPSIS
  Cross-Platform Release Builder for BLS School Management System
  Builds Windows (.exe NSIS + Tauri updater sig) and Android (.apk),
  computes SHA-256 checksums, and emits Tauri `latest.json` + `release-manifest.json`.
#>
[CmdletBinding()]
param(
  [string]$Version = "",
  [ValidateSet("stable", "beta")]
  [string]$Channel = "stable",
  [ValidatePattern('^https://')]
  [string]$ReleaseBaseUrl = "https://github.com/devsamikhan/blsschool/releases/latest/download",
  [ValidateSet("debug", "release")]
  [string]$AndroidBuildType = "release",
  [switch]$AllowDebug,
  [switch]$SkipWindows,
  [switch]$SkipAndroid,
  [switch]$SkipFrontendBuild
)

$ErrorActionPreference = "Stop"

if ($AndroidBuildType -eq "debug" -and -not $AllowDebug) {
  throw "Building a debug APK requires the -AllowDebug switch. Production releases must use -AndroidBuildType release."
}
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

$PkgJson = Get-Content (Join-Path $RepoRoot "package.json") -Raw | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($Version)) {
  $Version = $PkgJson.version
}

# Assert version parity across package.json, tauri.conf.json, Cargo.toml, and android/app/build.gradle
$TauriConf = Get-Content (Join-Path $RepoRoot "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json
$CargoToml = Get-Content (Join-Path $RepoRoot "src-tauri\Cargo.toml") -Raw
$CargoVersion = if ($CargoToml -match '(?m)^version\s*=\s*"([^"]+)"') { $Matches[1] } else { "" }
$GradleText = Get-Content (Join-Path $RepoRoot "android\app\build.gradle") -Raw
$GradleVersion = if ($GradleText -match '(?m)^\s*versionName\s+"([^"]+)"') { $Matches[1] } else { "" }

$VersionSources = [ordered]@{
  "package.json"              = $PkgJson.version
  "src-tauri/tauri.conf.json" = $TauriConf.version
  "src-tauri/Cargo.toml"      = $CargoVersion
  "android/app/build.gradle"  = $GradleVersion
  "target (-Version)"         = $Version
}
$VersionMismatches = @($VersionSources.GetEnumerator() | Where-Object { [string]::IsNullOrWhiteSpace($_.Value) -or $_.Value -ne $Version })
if ($VersionMismatches.Count -gt 0) {
  $Summary = ($VersionSources.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ", "
  throw "Version parity check failed: $Summary"
}

$OutDir = Join-Path $RepoRoot "release-artifacts"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " BLS School Cross-Platform Release Builder (v$Version / $Channel)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

if (-not $SkipFrontendBuild) {
  Write-Host "`n[1/4] Building Vite production bundle..." -ForegroundColor Yellow
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "Vite frontend build failed." }
}

$WindowsArtifact = $null
$WindowsSigContent = ""
$AndroidArtifact = $null

# --- Windows Tauri Build ---
if (-not $SkipWindows) {
  Write-Host "`n[2/4] Building Tauri v2 Windows NSIS (.exe) & updater artifacts..." -ForegroundColor Yellow
  $KeyPath = Join-Path $RepoRoot "src-tauri\keys\tauri-updater.key"
  try {
    if (-not [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) {
      $env:CI = "1"
      Write-Host "Using TAURI_SIGNING_PRIVATE_KEY from environment." -ForegroundColor DarkGray
    } elseif (Test-Path $KeyPath) {
      $env:CI = "1"
      $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content $KeyPath -Raw).Trim()
      $env:TAURI_SIGNING_PRIVATE_KEY_PATH = $KeyPath
      Write-Host "Using Tauri signing key: $KeyPath" -ForegroundColor DarkGray
    } else {
      throw "TAURI_SIGNING_PRIVATE_KEY environment variable is not set and fallback key file not found at $KeyPath."
    }

    npx tauri build --ci
    if ($LASTEXITCODE -ne 0) { throw "Tauri Windows build failed." }
  } finally {
    Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
    Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY_PATH -ErrorAction SilentlyContinue
  }

  $NsisDir = Join-Path $RepoRoot "src-tauri\target\release\bundle\nsis"
  $SetupExe = Get-ChildItem -Path $NsisDir -Filter "*-setup.exe" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($SetupExe) {
    $DestExeName = "BLS-School-Setup-x64.exe"
    $DestExePath = Join-Path $OutDir $DestExeName
    Copy-Item $SetupExe.FullName $DestExePath -Force
    $Hash = (Get-FileHash $DestExePath -Algorithm SHA256).Hash.ToLowerInvariant()
    $ExpectedSigPath = "$($SetupExe.FullName).sig"
    if (-not (Test-Path -LiteralPath $ExpectedSigPath -PathType Leaf)) {
      throw "Tauri updater signature (.sig) file not found for $($SetupExe.Name) at $ExpectedSigPath. Refusing to publish unsigned Windows release."
    }
    $SigFile = Get-Item -LiteralPath $ExpectedSigPath
    $WindowsSigContent = (Get-Content $SigFile.FullName -Raw).Trim()
    if ([string]::IsNullOrWhiteSpace($WindowsSigContent)) {
      throw "Tauri updater signature (.sig) file is empty: $($SigFile.FullName)"
    }
    Copy-Item $SigFile.FullName (Join-Path $OutDir "$DestExeName.sig") -Force
    $WindowsArtifact = [ordered]@{
      platform        = "windows"
      channel         = $Channel
      version         = $Version
      file_name       = $DestExeName
      file_path       = $DestExePath
      file_size_bytes = (Get-Item $DestExePath).Length
      sha256          = $Hash
      download_url    = "$ReleaseBaseUrl/$DestExeName"
      signature       = $WindowsSigContent
    }
    Write-Host "Windows EXE ready: $DestExePath (SHA256: $Hash)" -ForegroundColor Green
  } else {
    Write-Warning "No NSIS setup .exe found under $NsisDir"
  }
}

# --- Android Capacitor Build ---
if (-not $SkipAndroid) {
  Write-Host "`n[3/4] Syncing Capacitor & building Android APK ($AndroidBuildType)..." -ForegroundColor Yellow
  npx cap sync android
  if ($LASTEXITCODE -ne 0) { throw "Capacitor Android sync failed." }

  $AndroidDir = Join-Path $RepoRoot "android"
  Push-Location $AndroidDir
  try {
    $GradleTask = if ($AndroidBuildType -eq "release") { "assembleRelease" } else { "assembleDebug" }
    & .\gradlew.bat $GradleTask
    if ($LASTEXITCODE -ne 0) { throw "Gradle $GradleTask failed." }
  } finally {
    Pop-Location
  }

  $ApkSearchDir = if ($AndroidBuildType -eq "release") {
    Join-Path $AndroidDir "app\build\outputs\apk\release"
  } else {
    Join-Path $AndroidDir "app\build\outputs\apk\debug"
  }

  $BuiltApk = Get-ChildItem -Path $ApkSearchDir -Filter "*.apk" -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notlike "*-unsigned.apk" } |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if ($BuiltApk) {
    $DestApkName = "bls-school-mobile.apk"
    $DestApkPath = Join-Path $OutDir $DestApkName
    Copy-Item $BuiltApk.FullName $DestApkPath -Force
    $ApkHash = (Get-FileHash $DestApkPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $AndroidArtifact = [ordered]@{
      platform        = "android"
      channel         = $Channel
      version         = $Version
      file_name       = $DestApkName
      file_path       = $DestApkPath
      file_size_bytes = (Get-Item $DestApkPath).Length
      sha256          = $ApkHash
      download_url    = "$ReleaseBaseUrl/$DestApkName"
    }
    Write-Host "Android APK ready: $DestApkPath (SHA256: $ApkHash)" -ForegroundColor Green
  } else {
    throw "No signed APK found under $ApkSearchDir (unsigned APKs are excluded)."
  }
}

# --- Emit Tauri latest.json & Supabase release-manifest.json ---
Write-Host "`n[4/4] Generating release manifests..." -ForegroundColor Yellow
$PubDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")

if ($WindowsArtifact) {
  $LatestJson = [ordered]@{
    version   = $Version
    notes     = "BLS School Management System v$Version ($Channel)"
    pub_date  = $PubDate
    platforms = [ordered]@{
      "windows-x86_64" = [ordered]@{
        signature = $WindowsSigContent
        url       = $WindowsArtifact.download_url
      }
    }
  }
  $LatestJsonPath = Join-Path $OutDir "latest.json"
  $LatestJson | ConvertTo-Json -Depth 6 | Set-Content -Path $LatestJsonPath -Encoding UTF8
  Write-Host "Tauri updater manifest: $LatestJsonPath" -ForegroundColor Green
}

$ManifestEntries = @()
if ($WindowsArtifact) { $ManifestEntries += $WindowsArtifact }
if ($AndroidArtifact) { $ManifestEntries += $AndroidArtifact }

$ReleaseManifestPath = Join-Path $OutDir "release-manifest.json"
[ordered]@{
  version      = $Version
  channel      = $Channel
  generated_at = $PubDate
  artifacts    = $ManifestEntries
} | ConvertTo-Json -Depth 6 | Set-Content -Path $ReleaseManifestPath -Encoding UTF8

Write-Host "Release manifest written to: $ReleaseManifestPath" -ForegroundColor Green
Write-Host "Done." -ForegroundColor Cyan
