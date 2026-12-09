# Packs and signs the Sparse Package (identity only): packaging\msix -> out\identity\NaranIdentity.msix
#
# Signing input (any one):
#   -PfxPath / -PfxPassword parameters, or env NARAN_PFX_PATH / NARAN_PFX_PASSWORD, or -NoSign.
# The certificate subject must be exactly CN=Naran (same as Identity Publisher in the manifest).
param(
    [string]$Version = '',          # x.y.z (the package version becomes x.y.z.0)
    [string]$OutDir = '',
    [string]$PfxPath = $env:NARAN_PFX_PATH,
    [string]$PfxPassword = $env:NARAN_PFX_PASSWORD,
    [string]$TimestampUrl = '',
    [switch]$NoSign
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\_common.ps1"

if (-not $Version) { $Version = Get-RepoVersion }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must be x.y.z, got '$Version'" }
if (-not $OutDir) { $OutDir = Join-Path $script:OutRoot 'identity' }
$srcDir = Join-Path $script:RepoRoot 'packaging\msix'
$work = Join-Path $OutDir 'pkg'
$msix = Join-Path $OutDir 'NaranIdentity.msix'

if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory -Force $work, (Join-Path $work 'Assets') | Out-Null
Copy-Item (Join-Path $srcDir 'Assets\*.png') (Join-Path $work 'Assets') -Force

# The manifest is ASCII-only; still write it BOM-less UTF-8.
$manifest = (Get-Content (Join-Path $srcDir 'AppxManifest.xml') -Raw -Encoding UTF8).Replace('__VERSION__', "$Version.0")
Write-Utf8NoBom (Join-Path $work 'AppxManifest.xml') $manifest

# /nv: a sparse package has no executables inside, so skip the semantic validation.
$makeappx = Find-SdkTool 'makeappx.exe'
& $makeappx pack /o /nv /d $work /p $msix | Out-Null
if ($LASTEXITCODE) { throw "makeappx failed ($LASTEXITCODE)" }

if ($NoSign) {
    Write-Host "Packed (UNSIGNED, cannot be registered): $msix"
} else {
    if (-not $PfxPath -or -not (Test-Path $PfxPath)) { throw 'No certificate: pass -PfxPath or set NARAN_PFX_PATH (or use -NoSign).' }
    Invoke-SignTool $PfxPath $PfxPassword @($msix) $TimestampUrl
    Write-Host "Packed and signed: $msix"
}
