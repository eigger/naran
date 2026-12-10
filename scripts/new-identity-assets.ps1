# Regenerates the master PNG, multi-platform Tauri icons, and Sparse Package logos from the checked-in SVG artwork.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\_common.ps1"

$source = Join-Path $script:RepoRoot 'assets\icons\naran.svg'
$pngOut = Join-Path $script:OutRoot 'generated-png'
$output = Join-Path $script:OutRoot 'generated-icons'
$tauri = Join-Path $script:RepoRoot 'app\ui\scripts\tauri.mjs'
New-Item -ItemType Directory -Force $pngOut, $output | Out-Null

# Export a 1024x1024 master PNG first because pack-identity.ps1 renders targetsize assets from it.
& node $tauri icon $source --png 1024 --output $pngOut
if ($LASTEXITCODE) { throw "Master PNG generation failed ($LASTEXITCODE)." }
Copy-Item -LiteralPath (Join-Path $pngOut '1024x1024.png') -Destination (Join-Path $script:RepoRoot 'assets\icons\naran.png') -Force

& node $tauri icon $source --output $output
if ($LASTEXITCODE) { throw "Tauri icon generation failed ($LASTEXITCODE)." }

$iconDir = Join-Path $script:RepoRoot 'app\src-tauri\icons'
$logoDir = Join-Path $script:RepoRoot 'packaging\msix\Assets'
foreach ($icon in 'icon.ico', 'icon.icns', 'icon.png', '32x32.png', '128x128.png', '128x128@2x.png') {
    Copy-Item -LiteralPath (Join-Path $output $icon) -Destination $iconDir -Force
}
foreach ($logo in 'StoreLogo.png', 'Square44x44Logo.png', 'Square150x150Logo.png') {
    Copy-Item -LiteralPath (Join-Path $output $logo) -Destination $logoDir -Force
}
