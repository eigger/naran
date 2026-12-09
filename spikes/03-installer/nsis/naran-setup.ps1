# Installed next to the app; called by the NSIS hooks (nsis/hooks.nsh).
#   cert-check  exit 0 if naran.cer is trusted (LocalMachine\TrustedPeople), else 1
#   register    register (or upgrade) the sparse package with this folder as external location
#   unregister  remove the sparse package
# Every call appends to %TEMP%\naran-spike3-setup.log with its duration.
param([Parameter(Mandatory)][ValidateSet('cert-check', 'register', 'unregister')][string]$Action)
$ErrorActionPreference = 'Stop'
$dir = $PSScriptRoot
$pkgName = 'Naran.Spike.Installer'
$logFile = Join-Path $env:TEMP 'naran-spike3-setup.log'
$sw = [Diagnostics.Stopwatch]::StartNew()
function Log([string]$m) { Add-Content -Path $logFile -Encoding UTF8 -Value ("{0:yyyy-MM-dd HH:mm:ss} {1,-10} {2}" -f (Get-Date), $Action, $m) }

$code = 0
try {
    switch ($Action) {
        'cert-check' {
            $thumb = (New-Object Security.Cryptography.X509Certificates.X509Certificate2 (Join-Path $dir 'naran.cer')).Thumbprint
            $trusted = Test-Path "Cert:\LocalMachine\TrustedPeople\$thumb"
            Log "thumbprint=$thumb trusted=$trusted"
            if (-not $trusted) { $code = 1 }
        }
        'register' {
            $before = (Get-AppxPackage $pkgName).Version
            Add-AppxPackage -Path (Join-Path $dir 'NaranIdentity.msix') -ExternalLocation $dir -ForceUpdateFromAnyVersion
            $after = (Get-AppxPackage $pkgName).Version
            Log "before=$before after=$after"
        }
        'unregister' {
            $p = Get-AppxPackage $pkgName
            if ($p) { Remove-AppxPackage -Package $p.PackageFullName; Log "removed $($p.PackageFullName)" } else { Log 'not registered' }
        }
    }
} catch {
    Log "ERROR $($_.Exception.Message)"
    $code = 2
}
Log ("exit={0} took={1}ms" -f $code, $sw.ElapsedMilliseconds)
exit $code
