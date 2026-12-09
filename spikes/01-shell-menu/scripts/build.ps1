# Builds the spike: DLL + host exe, sparse package (.msix), and signs it with a
# throwaway dev certificate (CN=Naran) kept in out\ (never commit out\).
$ErrorActionPreference = 'Stop'
$root   = Split-Path $PSScriptRoot -Parent
$src    = Join-Path $root 'src'
$out    = Join-Path $root 'out'
$obj    = Join-Path $out 'obj'
$pkg    = Join-Path $out 'pkg'
$assets = Join-Path $pkg 'Assets'
New-Item -ItemType Directory -Force $out, $obj, $pkg, $assets | Out-Null

# --- Toolchain ---------------------------------------------------------------
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
$sdkBin = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*" -Directory |
          Sort-Object { [version]$_.Name } -Descending |
          Where-Object { Test-Path (Join-Path $_.FullName 'x64\makeappx.exe') } | Select-Object -First 1
$makeappx = Join-Path $sdkBin.FullName 'x64\makeappx.exe'
$signtool = Join-Path $sdkBin.FullName 'x64\signtool.exe'
Write-Host "VS:  $vs"
Write-Host "SDK: $($sdkBin.Name)"

# --- Assets (simple generated logo) ------------------------------------------
Add-Type -AssemblyName System.Drawing
function New-Logo([int]$size, [string]$path) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $g.Clear([System.Drawing.Color]::Transparent)
    $w = [Math]::Max(2, [int]($size * 0.16))
    $left  = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 31, 136, 61))
    $right = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 9, 105, 218))
    $g.FillRectangle($left,  [int]($size * 0.22), [int]($size * 0.15), $w, [int]($size * 0.70))
    $g.FillRectangle($right, [int]($size * 0.62), [int]($size * 0.15), $w, [int]($size * 0.70))
    $g.Dispose()
    if ($path) { $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png) }
    return $bmp
}
(New-Logo 50  (Join-Path $assets 'StoreLogo.png')).Dispose()
(New-Logo 44  (Join-Path $assets 'Square44x44Logo.png')).Dispose()
(New-Logo 150 (Join-Path $assets 'Square150x150Logo.png')).Dispose()
$icoBmp = New-Logo 32 $null
$icon = [System.Drawing.Icon]::FromHandle($icoBmp.GetHicon())
$fs = [System.IO.File]::Create((Join-Path $obj 'naran.ico')); $icon.Save($fs); $fs.Close()
$icoBmp.Dispose()

# --- Compile -----------------------------------------------------------------
$cflags = '/nologo /std:c++20 /EHsc /O2 /utf-8 /W4 /DUNICODE /D_UNICODE'
$cmds = @(
  "cl $cflags /LD `"$src\NaranShellSpike.cpp`" /Fo`"$obj\\`" /Fe`"$out\NaranShellSpike.dll`" /link /DEF:`"$src\NaranShellSpike.def`"",
  "rc /nologo /fo `"$obj\host.res`" `"$src\NaranSpikeHost.rc`"",
  "cl $cflags `"$src\NaranSpikeHost.cpp`" `"$obj\host.res`" /Fo`"$obj\\`" /Fe`"$out\NaranSpikeHost.exe`" /link /SUBSYSTEM:WINDOWS /MANIFEST:EMBED /MANIFESTINPUT:`"$src\NaranSpikeHost.manifest`""
)
$bat = Join-Path $obj 'build.cmd'
Set-Content -Path $bat -Encoding Ascii -Value (@("@echo off", "call `"$vcvars`" >nul || exit /b 1") + ($cmds | ForEach-Object { "$_ || exit /b 1" }))
Push-Location $src
try { cmd /c "`"$bat`""; if ($LASTEXITCODE) { throw "compile failed ($LASTEXITCODE)" } } finally { Pop-Location }

# --- Package -----------------------------------------------------------------
Copy-Item (Join-Path $root 'package\AppxManifest.xml') $pkg -Force
$msix = Join-Path $out 'NaranSpike.msix'
# /nv: a sparse package does not contain the files its manifest refers to.
& $makeappx pack /o /nv /d $pkg /p $msix
if ($LASTEXITCODE) { throw "makeappx failed ($LASTEXITCODE)" }

# --- Dev certificate (throwaway, spike only) ---------------------------------
$pfx = Join-Path $out 'naran-dev.pfx'
$cer = Join-Path $out 'naran-dev.cer'
$pwdText = 'naran-spike-dev'
$pwd = ConvertTo-SecureString $pwdText -AsPlainText -Force
if (-not (Test-Path $pfx)) {
    $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Naran' -FriendlyName 'Naran Spike Dev' `
        -KeyUsage DigitalSignature -KeyExportPolicy Exportable -CertStoreLocation Cert:\CurrentUser\My `
        -NotAfter (Get-Date).AddYears(1) `
        -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
    Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $pwd | Out-Null
    Export-Certificate    -Cert $cert -FilePath $cer | Out-Null
    Write-Host "Created dev certificate $($cert.Thumbprint)"
}

& $signtool sign /q /fd SHA256 /f $pfx /p $pwdText $msix
if ($LASTEXITCODE) { throw "signtool failed ($LASTEXITCODE)" }

Write-Host ""
Write-Host "Built: $msix"
Get-ChildItem $out -File | Select-Object Name, Length | Format-Table -AutoSize
