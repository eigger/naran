# Adds the spike's dev certificate to LocalMachine\TrustedPeople so the sparse
# package can be registered. Requires an elevated (administrator) PowerShell.
# Undo with unregister.ps1.
$ErrorActionPreference = 'Stop'
$cer = Join-Path (Split-Path $PSScriptRoot -Parent) 'out\naran-dev.cer'
if (-not (Test-Path $cer)) { throw "Run build.ps1 first ($cer not found)" }
Import-Certificate -FilePath $cer -CertStoreLocation Cert:\LocalMachine\TrustedPeople |
    Select-Object Subject, Thumbprint, NotAfter
