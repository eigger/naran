# Generates the placeholder logos for the Sparse Package into packaging\msix\Assets (committed PNGs).
# Replace them with real artwork later; the file names and sizes are what the manifest expects.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\_common.ps1"
Add-Type -AssemblyName System.Drawing
$dir = Join-Path $script:RepoRoot 'packaging\msix\Assets'
New-Item -ItemType Directory -Force $dir | Out-Null

function New-Logo([int]$w, [int]$h, [string]$path) {
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::Transparent)
    $s = [Math]::Min($w, $h)
    $bar = [Math]::Max(2, [int]($s * 0.16))
    $left  = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 31, 136, 61))   # "left" green
    $right = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 9, 105, 218))   # "right" blue
    $x0 = [int](($w - $s) / 2); $y0 = [int](($h - $s) / 2)
    $g.FillRectangle($left,  $x0 + [int]($s * 0.22), $y0 + [int]($s * 0.15), $bar, [int]($s * 0.70))
    $g.FillRectangle($right, $x0 + [int]($s * 0.62), $y0 + [int]($s * 0.15), $bar, [int]($s * 0.70))
    $g.Dispose()
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}
New-Logo 50  50  (Join-Path $dir 'StoreLogo.png')
New-Logo 44  44  (Join-Path $dir 'Square44x44Logo.png')
New-Logo 150 150 (Join-Path $dir 'Square150x150Logo.png')
Write-Host "Wrote placeholder assets to $dir"
