# Release build: shell DLL -> sign -> identity package -> stage -> tauri build (NSIS) -> latest.json
# Output: out\release\  Naran-Setup-<ver>-x64.exe, Naran-Setup-<ver>-x64.exe.sig, latest.json
#
# Signing certificate (one of):
#   -PfxPath/-PfxPassword (or env NARAN_PFX_PATH/NARAN_PFX_PASSWORD)  release / CI
#   -DevCert                                                          throwaway dev cert in out\dev-cert (local test)
# Updater signature: env TAURI_SIGNING_PRIVATE_KEY (+ _PASSWORD). Without it no updater artifacts are made.
#
# The certificate public part that goes into the installer (naran.cer) must match the signing
# certificate: packaging\certs\naran.cer for releases, the dev .cer with -DevCert. The script checks this.
#
# Nothing here installs a certificate, registers a package or changes system settings.
param(
    [string]$Version = '',
    [string]$PfxPath = $env:NARAN_PFX_PATH,
    [string]$PfxPassword = $env:NARAN_PFX_PASSWORD,
    [switch]$DevCert,
    [switch]$NoSign,                       # unsigned build (the sparse package cannot be registered then)
    [string]$TimestampUrl = '',
    [string]$Repository = $env:GITHUB_REPOSITORY,   # owner/name, used for the latest.json download URL
    [string]$TauriWorkDir = '',            # directory the Tauri CLI runs in (default: app\ui)
    [string]$TauriCommand = 'npm run tauri -- build',
    [string]$Notes = ''
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\_common.ps1"
$root = $script:RepoRoot
$out = $script:OutRoot
if (-not $Version) { $Version = Get-RepoVersion }
if (-not $TauriWorkDir) { $TauriWorkDir = Join-Path $root 'app\ui' }
if (-not $Repository) {
    $url = & git -C $root remote get-url origin 2>$null
    if ($url -match 'github\.com[:/]([^/]+/[^/.]+)') { $Repository = $Matches[1] } else { $Repository = 'eigger/naran'; Write-Warning "No repository known, using placeholder $Repository for latest.json" }
}

# --- certificate selection ---------------------------------------------------------------------------
$cerPath = Join-Path $root 'packaging\certs\naran.cer'
if ($DevCert) {
    & "$PSScriptRoot\new-dev-cert.ps1"
    $PfxPath = Join-Path $out 'dev-cert\naran-dev.pfx'
    $PfxPassword = 'naran-dev'
    $cerPath = Join-Path $out 'dev-cert\naran-dev.cer'
    Write-Warning 'DEV certificate: this build is for local testing only, never publish it.'
}
$sign = -not $NoSign
if ($sign) {
    if (-not $PfxPath -or -not (Test-Path $PfxPath)) { throw 'No signing certificate. Pass -PfxPath/-PfxPassword, set NARAN_PFX_PATH, or use -DevCert / -NoSign.' }
    if (-not (Test-Path $cerPath)) { throw "Public certificate missing: $cerPath (commit it to packaging\certs\ or use -DevCert)" }
    $pfxThumb = (New-Object Security.Cryptography.X509Certificates.X509Certificate2 $PfxPath, $PfxPassword).Thumbprint
    $cerThumb = (New-Object Security.Cryptography.X509Certificates.X509Certificate2 $cerPath).Thumbprint
    if ($pfxThumb -ne $cerThumb) { throw "Certificate mismatch: pfx=$pfxThumb but $cerPath=$cerThumb. The installer would trust the wrong certificate." }
    $env:NARAN_PFX_PATH = $PfxPath
    $env:NARAN_PFX_PASSWORD = $PfxPassword
    if ($TimestampUrl) { $env:NARAN_TIMESTAMP_URL = $TimestampUrl }
} elseif (-not (Test-Path $cerPath)) {
    Write-Warning "No $cerPath; staging without naran.cer (unsigned test build only)."
}

$stage = Join-Path $out 'stage'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force $stage | Out-Null

# --- 1. shell DLL ------------------------------------------------------------------------------------------
& "$PSScriptRoot\build-shell.ps1" -Version $Version
$dll = Join-Path $out 'shell\NaranShell.dll'
if ($sign) { Invoke-SignTool $PfxPath $PfxPassword @($dll) $TimestampUrl }

# --- 2. identity package (signed) ------------------------------------------------------------------------
if ($sign) { & "$PSScriptRoot\pack-identity.ps1" -Version $Version -PfxPath $PfxPath -PfxPassword $PfxPassword -TimestampUrl $TimestampUrl }
else { & "$PSScriptRoot\pack-identity.ps1" -Version $Version -NoSign }

# --- 3. stage files that the installer bundles (bundle.resources of the override JSON below) ------------
# tauri.conf.json has no resources (so cargo check / tauri dev work on a clean checkout);
# only files that exist in out\stage are listed in the override.
Copy-Item $dll (Join-Path $stage 'NaranShell.dll')
Copy-Item (Join-Path $out 'identity\NaranIdentity.msix') (Join-Path $stage 'NaranIdentity.msix')
# Windows MRT resolves @{PackageFullName?ms-resource://Naran/Files/Assets/...} against ExternalLocation,
# so taskbar icons require resources.pri and Assets\*.png next to naran.exe in $INSTDIR.
Copy-Item (Join-Path $out 'identity\pkg\resources.pri') (Join-Path $stage 'resources.pri')
$stageAssets = Join-Path $stage 'Assets'
if (Test-Path $stageAssets) { Remove-Item -Recurse -Force $stageAssets }
New-Item -ItemType Directory -Force $stageAssets | Out-Null
Copy-Item (Join-Path $out 'identity\pkg\Assets\*.png') $stageAssets
Copy-Item (Join-Path $root 'packaging\nsis\naran-setup.ps1') (Join-Path $stage 'naran-setup.ps1')
if ($sign) { Copy-Item $cerPath (Join-Path $stage 'naran.cer') }

# --- 4. tauri build (signs naran.exe, setup.exe through signCommand) --------------------------------------
$cfg = @{ version = $Version }
$resources = [ordered]@{}
foreach ($f in 'NaranShell.dll', 'NaranIdentity.msix', 'resources.pri', 'naran.cer', 'naran-setup.ps1') {
    $p = Join-Path $stage $f
    if (Test-Path $p) { $resources[($p.Replace('\', '/'))] = $f }
}
Get-ChildItem $stageAssets -File | Sort-Object Name | ForEach-Object {
    $resources[($_.FullName.Replace('\', '/'))] = "Assets/$($_.Name)"
}
$cfg.bundle = @{ resources = $resources }
if ($sign) {
    $cfg.bundle.windows = @{ signCommand = @{
        cmd  = 'powershell.exe'
        args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'sign-file.ps1'), '%1')
    } }
}
$haveUpdaterKey = $sign -and [bool]$env:TAURI_SIGNING_PRIVATE_KEY
if (-not $haveUpdaterKey) {
    Write-Host 'Building without updater artifacts (.sig, latest.json).'
    $cfg.bundle.createUpdaterArtifacts = $false
}
$override = Join-Path $out 'tauri.release.override.json'
Write-Utf8NoBom $override ($cfg | ConvertTo-Json -Depth 8)

Push-Location $TauriWorkDir   # not inside any target\ folder (the bundler must be able to delete it)
try {
    $cmd = "$TauriCommand --config `"$override`""
    Write-Host "tauri: $cmd   (in $TauriWorkDir)"
    cmd /c $cmd
    if ($LASTEXITCODE) { throw "tauri build failed ($LASTEXITCODE)" }
} finally { Pop-Location }

# --- 5. collect the installer ------------------------------------------------------------------------------
$bundleDirs = @((Join-Path $root 'target\release\bundle\nsis'), (Join-Path $root 'app\src-tauri\target\release\bundle\nsis')) | Where-Object { Test-Path $_ }
$setup = $bundleDirs | ForEach-Object { Get-ChildItem $_ -Filter "*_${Version}_x64-setup.exe" -ErrorAction SilentlyContinue } |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $setup) { throw "setup.exe for $Version not found under: $($bundleDirs -join ', ')" }

$rel = Join-Path $out 'release'
if (Test-Path $rel) { Remove-Item $rel -Recurse -Force }
New-Item -ItemType Directory -Force $rel | Out-Null
$name = "Naran-Setup-$Version-x64.exe"
Copy-Item $setup.FullName (Join-Path $rel $name)
if ($sign) {
    $sig = Get-AuthenticodeSignature (Join-Path $rel $name)
    # Never sign after Tauri: the updater .sig covers the exact bytes of setup.exe.
    if (-not $sig.SignerCertificate) { throw 'setup.exe was not signed by the Tauri signCommand. Not post-signing it: that would invalidate the updater signature. Check scripts\sign-file.ps1.' }
}

# --- 6. updater metadata ---------------------------------------------------------------------------------------
$sigSrc = "$($setup.FullName).sig"
if ($haveUpdaterKey -and (Test-Path $sigSrc)) {
    Copy-Item $sigSrc (Join-Path $rel "$name.sig")
    $latest = [ordered]@{
        version   = $Version
        notes     = $(if ($Notes) { $Notes } else { "Naran $Version" })
        pub_date  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        platforms = [ordered]@{
            'windows-x86_64' = [ordered]@{
                signature = (Get-Content $sigSrc -Raw -Encoding UTF8).Trim()
                url       = "https://github.com/$Repository/releases/download/v$Version/$name"
            }
        }
    }
    # BOM-less UTF-8: the updater cannot parse a BOM (CLAUDE.md).
    Write-Utf8NoBom (Join-Path $rel 'latest.json') ($latest | ConvertTo-Json -Depth 8)
} elseif ($haveUpdaterKey) {
    throw "Updater signature not found: $sigSrc"
}

Write-Host ''
Get-ChildItem $rel | Select-Object Name, @{ n = 'KB'; e = { [int]($_.Length / 1KB) } } | Format-Table -AutoSize
