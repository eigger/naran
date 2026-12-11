# Installed next to naran.exe; called by the NSIS hooks (hooks.nsh). ASCII only on purpose.
#   cert-check  exit 0 if naran.cer is trusted (LocalMachine\TrustedPeople), else 1
#   cert-thumb  print the thumbprint of naran.cer (used to remove the certificate on request)
#   register    register (or upgrade) the sparse package with this folder as external location
#   unregister  remove the sparse package (also removes the Explorer context menu entry)
#   classic-register    register the classic menu ("Show more options") under HKCU (D-012). Needs neither the
#                       package nor the certificate nor administrator rights; runs NaranShell.dll in explorer.exe
#   classic-unregister  remove those HKCU keys (only the ones that still point at Naran)
# Exit codes: 0 ok, 1 cert not trusted (cert-check), 2 error. Log: %LOCALAPPDATA%\Naran\logs\setup.log
param([Parameter(Mandatory)][ValidateSet('cert-check', 'cert-thumb', 'register', 'unregister', 'classic-register', 'classic-unregister')][string]$Action)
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

# Classic menu (D-012). These CLSIDs are fixed forever and must match kClassicCompare / kClassicMenu in
# shell\NaranShell\NaranShell.cpp. They are NOT the packaged CLSIDs of AppxManifest.xml.
$classicVerbs = @(
    @{ Verb = 'NaranCompare'; Clsid = '{8FD5F688-9278-4FEB-93BC-952B72F6EC22}' },
    @{ Verb = 'NaranMenu';    Clsid = '{F455B408-D37E-42EA-83B8-5287EFD266AD}' }
)
$classicTypes = @('*', 'Directory')   # '*' is a literal key name here (Registry API, not a PowerShell path)
function Open-Classes([bool]$writable) {
    # Always the 64-bit view: the NSIS installer is 32-bit, so its powershell.exe is the 32-bit one and
    # would otherwise write to Wow6432Node, which the 64-bit explorer.exe never reads.
    $hkcu = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Registry64)
    $hkcu.CreateSubKey('Software\Classes', $writable)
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
        'classic-register' {
            $dll = Join-Path $dir 'NaranShell.dll'
            if (-not (Test-Path -LiteralPath $dll)) { throw "NaranShell.dll not found: $dll" }
            $classes = Open-Classes $true
            foreach ($v in $classicVerbs) {
                $k = $classes.CreateSubKey("CLSID\$($v.Clsid)")
                $k.SetValue('', "Naran Shell Extension ($($v.Verb))")
                $k.Close()
                $k = $classes.CreateSubKey("CLSID\$($v.Clsid)\InprocServer32")
                $k.SetValue('', $dll)
                $k.SetValue('ThreadingModel', 'Apartment')
                $k.Close()
                foreach ($t in $classicTypes) {
                    $k = $classes.CreateSubKey("$t\shell\$($v.Verb)")
                    $k.SetValue('ExplorerCommandHandler', $v.Clsid)
                    $k.SetValue('MultiSelectModel', 'Player')
                    $k.Close()
                }
            }
            $classes.Close()
            Log "registered classic menu dll=$dll"
        }
        'classic-unregister' {
            $classes = Open-Classes $true
            $myDll = Join-Path $dir 'NaranShell.dll'
            $classicClsids = @($classicVerbs | ForEach-Object { $_.Clsid })
            foreach ($v in $classicVerbs) {
                foreach ($t in $classicTypes) {
                    # Remove a verb only if it still points at a Naran classic CLSID.
                    $k = $classes.OpenSubKey("$t\shell\$($v.Verb)")
                    if ($k) {
                        $h = $k.GetValue('ExplorerCommandHandler')
                        $k.Close()
                        if ($classicClsids -contains $h) { $classes.DeleteSubKeyTree("$t\shell\$($v.Verb)", $false) }
                        else { Log "skip verb $t\shell\$($v.Verb): handler is '$h'" }
                    }
                }
                # Remove the CLSID only if its InprocServer32 is this install's DLL (case-insensitive).
                $k = $classes.OpenSubKey("CLSID\$($v.Clsid)\InprocServer32")
                if ($k) {
                    $p = [string]$k.GetValue('')
                    $k.Close()
                    if ($p -ieq $myDll) { $classes.DeleteSubKeyTree("CLSID\$($v.Clsid)", $false) }
                    else { Log "skip CLSID $($v.Clsid): InprocServer32 is '$p', not '$myDll'" }
                } else {
                    $classes.DeleteSubKeyTree("CLSID\$($v.Clsid)", $false)   # no server key: nothing of another install to protect
                }
            }
            $classes.Close()
            Log 'removed classic menu keys'
        }
    }
} catch {
    Log "ERROR $($_.Exception.Message)"
    $code = 2
}
Log ("exit={0} took={1}ms" -f $code, $sw.ElapsedMilliseconds)
exit $code
