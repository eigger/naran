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
$assets = Join-Path $work 'Assets'

if (Test-Path $work) {
    $work = (Resolve-Path -LiteralPath $work).ProviderPath
    $expected = Join-Path (Resolve-Path -LiteralPath $OutDir).ProviderPath 'pkg'
    if ($work -ne $expected -or (Get-Item -LiteralPath $work).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Unexpected package staging path: $work"
    }
    Remove-Item -LiteralPath $work -Recurse -Force
}
New-Item -ItemType Directory -Force $assets | Out-Null
Copy-Item (Join-Path $srcDir 'Assets\*.png') $assets -Force

# Windows selects these exact-size images for the taskbar. Supply both unplated variants
# so the shell can use the same artwork directly in light and dark themes.
Add-Type -AssemblyName System.Drawing
$artwork = [Drawing.Image]::FromFile((Join-Path $script:RepoRoot 'assets\icons\naran.png'))
try {
    foreach ($size in 16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256) {
        $bitmap = [Drawing.Bitmap]::new($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
        try {
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            try {
                $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                $graphics.DrawImage($artwork, 0, 0, $size, $size)
            } finally { $graphics.Dispose() }
            $target = Join-Path $assets "Square44x44Logo.targetsize-$size"
            $bitmap.Save("${target}.png", [Drawing.Imaging.ImageFormat]::Png)
            Copy-Item -LiteralPath "${target}.png" -Destination "${target}_altform-unplated.png"
            Copy-Item -LiteralPath "${target}.png" -Destination "${target}_altform-lightunplated.png"
        } finally { $bitmap.Dispose() }
    }
} finally { $artwork.Dispose() }

# The manifest is ASCII-only; still write it BOM-less UTF-8.
$manifest = (Get-Content (Join-Path $srcDir 'AppxManifest.xml') -Raw -Encoding UTF8).Replace('__VERSION__', "$Version.0")
Write-Utf8NoBom (Join-Path $work 'AppxManifest.xml') $manifest

# Index the target-size and theme qualifiers so the shell can resolve the best match.
$makepri = Find-SdkTool 'makepri.exe'
$priConfig = Join-Path $OutDir 'priconfig.xml'
& $makepri createconfig /cf $priConfig /dq en-US /o | Out-Null
if ($LASTEXITCODE) { throw "makepri createconfig failed ($LASTEXITCODE)" }
& $makepri new /pr $work /cf $priConfig /of (Join-Path $work 'resources.pri') /o | Out-Null
if ($LASTEXITCODE) { throw "makepri new failed ($LASTEXITCODE)" }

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
