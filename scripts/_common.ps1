# Shared helpers for the build scripts. Dot-source it: . "$PSScriptRoot\_common.ps1"
# Windows PowerShell 5 compatible. Files with Korean text must be read with -Encoding UTF8.

$script:RepoRoot = Split-Path $PSScriptRoot -Parent
$script:OutRoot   = Join-Path $script:RepoRoot 'out'   # gitignored; every build artifact goes here

function Write-Utf8NoBom([string]$Path, [string]$Text) {
    # Set-Content -Encoding UTF8 adds a BOM in Windows PowerShell 5; use this for BOM-less files.
    [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding $false))
}

function Get-RepoVersion {
    # Single source of truth: [workspace.package] version in the root Cargo.toml.
    $toml = Join-Path $script:RepoRoot 'Cargo.toml'
    if (Test-Path $toml) {
        $m = Select-String -Path $toml -Pattern '^\s*version\s*=\s*"(\d+\.\d+\.\d+)"' | Select-Object -First 1
        if ($m) { return $m.Matches[0].Groups[1].Value }
    }
    return '0.1.0'
}

function Find-VcVars {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    if (-not (Test-Path $vswhere)) { throw 'vswhere.exe not found. Install Visual Studio with the C++ tools.' }
    $vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if (-not $vs) { throw 'Visual Studio C++ tools (x64) not found.' }
    $vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
    if (-not (Test-Path $vcvars)) { throw "vcvars64.bat not found: $vcvars" }
    return $vcvars
}

function Find-SdkTool([string]$Name) {
    # Newest Windows SDK that contains the tool (makeappx.exe, signtool.exe, ...). Honors $env:NARAN_SDK_BIN.
    if ($env:NARAN_SDK_BIN -and (Test-Path (Join-Path $env:NARAN_SDK_BIN $Name))) { return (Join-Path $env:NARAN_SDK_BIN $Name) }
    $root = "${env:ProgramFiles(x86)}\Windows Kits\10\bin"
    $dir = Get-ChildItem "$root\10.*" -Directory -ErrorAction SilentlyContinue |
        Sort-Object { [version]$_.Name } -Descending |
        Where-Object { Test-Path (Join-Path $_.FullName "x64\$Name") } | Select-Object -First 1
    if (-not $dir) { throw "$Name not found in the Windows SDK ($root)." }
    return (Join-Path $dir.FullName "x64\$Name")
}

function ConvertTo-PlainText([Security.SecureString]$Secure) {
    $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

function Invoke-SignTool([string]$PfxPath, [string]$PfxPassword, [string[]]$Files, [string]$TimestampUrl) {
    $signtool = Find-SdkTool 'signtool.exe'
    $signArgs = @('sign', '/fd', 'SHA256', '/f', $PfxPath, '/p', $PfxPassword)
    if ($TimestampUrl) { $signArgs += @('/tr', $TimestampUrl, '/td', 'SHA256') }
    & $signtool @signArgs @Files
    if ($LASTEXITCODE) { throw "signtool failed ($LASTEXITCODE)" }
}
