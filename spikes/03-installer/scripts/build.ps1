# Builds one version of the spike installer:
#   shell DLL (version in its menu text) -> sparse package (.msix, signed) -> Tauri NSIS setup.exe
# Output: out\releases\<version>\  (setup.exe + updater .sig)
# Throwaway spike keys live in out\ (never commit out\).
param([Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
$root   = Split-Path $PSScriptRoot -Parent
$out    = Join-Path $root 'out'
$stage  = Join-Path $out 'stage'
$obj    = Join-Path $out 'obj'
$pkg    = Join-Path $out 'pkg'
$assets = Join-Path $pkg 'Assets'
$appDir = Join-Path $root 'app'
New-Item -ItemType Directory -Force $out, $stage, $obj, $pkg, $assets | Out-Null

# --- Toolchain ---------------------------------------------------------------
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
$sdkBin = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*" -Directory |
          Sort-Object { [version]$_.Name } -Descending |
          Where-Object { Test-Path (Join-Path $_.FullName 'x64\makeappx.exe') } | Select-Object -First 1
$makeappx = Join-Path $sdkBin.FullName 'x64\makeappx.exe'
$signtool = Join-Path $sdkBin.FullName 'x64\signtool.exe'

# --- Dev certificate (CN=Naran, spike 3 only; NOT trusted yet on purpose) ----
$pfx = Join-Path $out 'naran-spike3.pfx'
$pwdText = 'naran-spike3-dev'
$pwd = ConvertTo-SecureString $pwdText -AsPlainText -Force
if (-not (Test-Path $pfx)) {
    $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Naran' -FriendlyName 'Naran Spike3 Dev' `
        -KeyUsage DigitalSignature -KeyExportPolicy Exportable -CertStoreLocation Cert:\CurrentUser\My `
        -NotAfter (Get-Date).AddYears(1) `
        -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
    Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $pwd | Out-Null
    Export-Certificate    -Cert $cert -FilePath (Join-Path $out 'naran-spike3.cer') | Out-Null
    Remove-Item "Cert:\CurrentUser\My\$($cert.Thumbprint)"   # keep only the .pfx file
    Write-Host "Created dev certificate $($cert.Thumbprint)"
}
Copy-Item (Join-Path $out 'naran-spike3.cer') (Join-Path $stage 'naran.cer') -Force
$thumb = (New-Object Security.Cryptography.X509Certificates.X509Certificate2 (Join-Path $stage 'naran.cer')).Thumbprint

# --- Updater key (Tauri) ------------------------------------------------------
$key = Join-Path $out 'updater.key'
$keyPwd = 'spike3'
if (-not (Test-Path $key)) {
    Push-Location $appDir
    try { npx tauri signer generate --ci -w $key -p $keyPwd | Out-Null } finally { Pop-Location }
}
$pubkey = (Get-Content "$key.pub" -Raw).Trim()

# --- Assets ------------------------------------------------------------------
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
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}
New-Logo 50  (Join-Path $assets 'StoreLogo.png')
New-Logo 44  (Join-Path $assets 'Square44x44Logo.png')
New-Logo 150 (Join-Path $assets 'Square150x150Logo.png')

# --- Shell DLL (version shown in its menu text) ------------------------------
$src = Join-Path $root 'shell'
$cflags = "/nologo /std:c++20 /EHsc /O2 /utf-8 /W4 /DUNICODE /D_UNICODE /DNARAN_VERSION=L\`"$Version\`""
$bat = Join-Path $obj 'build.cmd'
Set-Content -Path $bat -Encoding Ascii -Value @(
    '@echo off',
    "call `"$vcvars`" >nul || exit /b 1",
    "cl $cflags /LD `"$src\NaranShell3.cpp`" /Fo`"$obj\\`" /Fe`"$stage\NaranShell3.dll`" /link /DEF:`"$src\NaranShell3.def`" || exit /b 1"
)
cmd /c "`"$bat`""
if ($LASTEXITCODE) { throw "compile failed ($LASTEXITCODE)" }

# --- Sparse package ----------------------------------------------------------
$pkgVersion = "$Version.0"
(Get-Content (Join-Path $root 'package\AppxManifest.xml') -Raw -Encoding UTF8).Replace('__VERSION__', $pkgVersion) |
    Set-Content (Join-Path $pkg 'AppxManifest.xml') -Encoding UTF8
$msix = Join-Path $stage 'NaranIdentity.msix'
& $makeappx pack /o /nv /d $pkg /p $msix | Out-Null
if ($LASTEXITCODE) { throw "makeappx failed ($LASTEXITCODE)" }
& $signtool sign /q /fd SHA256 /f $pfx /p $pwdText $msix
if ($LASTEXITCODE) { throw "signtool failed ($LASTEXITCODE)" }

# --- NSIS hooks with the certificate thumbprint ------------------------------
(Get-Content (Join-Path $root 'nsis\hooks.nsh') -Raw -Encoding UTF8).Replace('__CERT_THUMB__', $thumb) |
    Set-Content (Join-Path $stage 'hooks.nsh') -Encoding UTF8

# --- Tauri build ---------------------------------------------------------------
$override = Join-Path $out 'tauri.override.json'
@{ version = $Version; plugins = @{ updater = @{ pubkey = $pubkey } } } | ConvertTo-Json -Depth 5 |
    Set-Content $override -Encoding UTF8
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content $key -Raw).Trim()
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $keyPwd
Push-Location $appDir
try {
    npx tauri build --config $override
    if ($LASTEXITCODE) { throw "tauri build failed ($LASTEXITCODE)" }
} finally { Pop-Location }

$bundle = Join-Path $appDir "src-tauri\target\release\bundle\nsis"
$rel = Join-Path $out "releases\$Version"
New-Item -ItemType Directory -Force $rel | Out-Null
Copy-Item "$bundle\NaranSpike3_${Version}_x64-setup.exe*" $rel -Force
Write-Host ""
Write-Host "cert thumbprint: $thumb"
Get-ChildItem $rel | Select-Object Name, @{n='KB';e={[int]($_.Length/1KB)}} | Format-Table -AutoSize
