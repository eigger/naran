# Builds shell\NaranShell\NaranShell.dll (Windows 11 context menu extension) with MSVC.
# Output:  out\shell\NaranShell.dll   Log: out\shell\build.log
#
# vcvars64.bat is run by a child cmd process and everything goes to a log file, because
# redirecting cmd's stderr with 2>&1 inside PowerShell turns warnings into errors (CLAUDE.md).
param(
    [string]$Version = '',
    [ValidateSet('Release', 'Debug')][string]$Configuration = 'Release',
    [string]$OutDir = ''
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\_common.ps1"

if (-not $Version) { $Version = Get-RepoVersion }
if (-not $OutDir) { $OutDir = Join-Path $script:OutRoot 'shell' }
$src = Join-Path $script:RepoRoot 'shell\NaranShell'
$obj = Join-Path $OutDir 'obj'
$log = Join-Path $OutDir 'build.log'
$dll = Join-Path $OutDir 'NaranShell.dll'
New-Item -ItemType Directory -Force $OutDir, $obj | Out-Null
if (Test-Path $log) { Remove-Item $log -Force }
if (Test-Path $dll) { Remove-Item $dll -Force }

$vcvars = Find-VcVars
$opt = if ($Configuration -eq 'Release') { '/O2 /MT /DNDEBUG' } else { '/Od /Zi /MTd /D_DEBUG' }
$cflags = "/nologo /std:c++20 /EHsc /utf-8 /W4 /wd4324 /DUNICODE /D_UNICODE /DWIN32_LEAN_AND_MEAN $opt /DNARAN_VERSION=L\`"$Version\`""

$bat = Join-Path $obj 'build.cmd'
Write-Utf8NoBom $bat (@(
    '@echo off',
    'set VSLANG=1033',   # English compiler messages: no OEM-codepage mojibake in the log
    "call `"$vcvars`" >nul || exit /b 1",
    "cl $cflags /LD `"$src\NaranShell.cpp`" /Fo`"$obj\\`" /Fd`"$obj\\`" /Fe`"$dll`" /link /nologo /DEF:`"$src\NaranShell.def`" /INCREMENTAL:NO || exit /b 1"
) -join "`r`n")

Write-Host "Building NaranShell.dll $Version ($Configuration) ..."
# cmd waits for cl.exe. Wait for cmd itself so background MSVC helpers cannot hold up the build.
$processInfo = New-Object System.Diagnostics.ProcessStartInfo
$processInfo.FileName = 'cmd.exe'
$processInfo.Arguments = "/d /c `"`"$bat`" > `"$log`" 2>&1`""
$processInfo.UseShellExecute = $false
$processInfo.CreateNoWindow = $true
$p = [System.Diagnostics.Process]::Start($processInfo)
try {
    if (-not $p.WaitForExit(180000)) {
        $p.Kill()
        throw "NaranShell build timed out. See $log"
    }
    $exitCode = $p.ExitCode
} finally {
    $p.Dispose()
}
Get-Content $log -Encoding Default | Select-Object -Last 15   # ANSI code page = what cl.exe/link.exe write (VSLANG=1033 above makes cl messages English)
if ($exitCode -ne 0 -or -not (Test-Path $dll)) { throw "NaranShell build failed (exit $exitCode). See $log" }

$sz = [int]((Get-Item $dll).Length / 1KB)
Write-Host "OK: $dll ($sz KB)"
