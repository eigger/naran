# Regenerates the Windows application icon and Sparse Package logos from the checked-in artwork.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\_common.ps1"

$source = Join-Path $script:RepoRoot 'assets\icons\naran.png'
$output = Join-Path $script:OutRoot 'generated-icons'
$tauri = Join-Path $script:RepoRoot 'app\ui\scripts\tauri.mjs'
New-Item -ItemType Directory -Force $output | Out-Null

& node $tauri icon $source --output $output
if ($LASTEXITCODE) { throw "Tauri icon generation failed ($LASTEXITCODE)." }

$iconDir = Join-Path $script:RepoRoot 'app\src-tauri\icons'
$logoDir = Join-Path $script:RepoRoot 'packaging\msix\Assets'
Copy-Item -LiteralPath (Join-Path $output 'icon.ico') -Destination $iconDir
foreach ($logo in 'StoreLogo.png', 'Square44x44Logo.png', 'Square150x150Logo.png') {
    Copy-Item -LiteralPath (Join-Path $output $logo) -Destination $logoDir
}
