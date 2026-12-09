# Installed next to naran.exe; called by the NSIS hooks (hooks.nsh). ASCII only on purpose.
#   cert-check  exit 0 if naran.cer is trusted (LocalMachine\TrustedPeople), else 1
#   cert-thumb  print the thumbprint of naran.cer (used to remove the certificate on request)
#   register    register (or upgrade) the sparse package with this folder as external location
#   unregister  remove the sparse package (also removes the Explorer context menu entry)
# Exit codes: 0 ok, 1 cert not trusted (cert-check), 2 error. Log: %LOCALAPPDATA%\Naran\logs\setup.log
param([Parameter(Mandatory)][ValidateSet('cert-check', 'cert-thumb', 'register', 'unregister')][string]$Action)
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$pkgName = 'Naran'   # must match Identity Name in packaging\msix\AppxManifest.xml
$logDir = Join-Path $env:LOCALAPPDATA 'Naran\logs'
$logFile = Join-Path $logDir 'setup.log'
$sw = [Diagnostics.Stopwatch]::StartNew()
function Log([string]$m) {
    try {
        New-Item -ItemType Directory -Force $logDir | Out-Null
        Add-Content -Path $logFile -Encoding UTF8 -Value ("{0:yyyy-MM-dd HH:mm:ss} {1,-10} {2}" -f (Get-Date), $Action, $m)
    } catch { }
}

$code = 0
try {
    $cerPath = Join-Path $dir 'naran.cer'
    switch ($Action) {
        'cert-check' {
            $thumb = (New-Object Security.Cryptography.X509Certificates.X509Certificate2 $cerPath).Thumbprint
            $trusted = Test-Path "Cert:\LocalMachine\TrustedPeople\$thumb"
            Log "thumbprint=$thumb trusted=$trusted"
            if (-not $trusted) { $code = 1 }
        }
        'cert-thumb' {
            Write-Output (New-Object Security.Cryptography.X509Certificates.X509Certificate2 $cerPath).Thumbprint
        }
        'register' {
            $before = (Get-AppxPackage -Name $pkgName).Version
            Add-AppxPackage -Path (Join-Path $dir 'NaranIdentity.msix') -ExternalLocation $dir -ForceUpdateFromAnyVersion
            $after = (Get-AppxPackage -Name $pkgName).Version
            Log "before=$before after=$after location=$dir"
            if (-not $after) { throw 'package is not registered after Add-AppxPackage' }
        }
        'unregister' {
            $p = Get-AppxPackage -Name $pkgName
            if ($p) { Remove-AppxPackage -Package $p.PackageFullName; Log "removed $($p.PackageFullName)" } else { Log 'not registered' }
        }
    }
} catch {
    Log "ERROR $($_.Exception.Message)"
    $code = 2
}
Log ("exit={0} took={1}ms" -f $code, $sw.ElapsedMilliseconds)
exit $code
