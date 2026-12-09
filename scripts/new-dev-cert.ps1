# Creates a THROWAWAY self-signed code signing certificate (CN=Naran) for local development.
# Output (gitignored): out\dev-cert\naran-dev.pfx  naran-dev.cer
#
# This script does NOT trust the certificate and does not touch any machine setting. To test the
# context menu locally the .cer must be trusted (LocalMachine\TrustedPeople); the installer does
# that, or run it yourself after reading CLAUDE.md. Never use this certificate for releases.
param(
    [string]$OutDir = '',
    [string]$Password = 'naran-dev',
    [int]$Years = 1,
    [switch]$Force
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\_common.ps1"
if (-not $OutDir) { $OutDir = Join-Path $script:OutRoot 'dev-cert' }
New-Item -ItemType Directory -Force $OutDir | Out-Null
$pfx = Join-Path $OutDir 'naran-dev.pfx'
$cer = Join-Path $OutDir 'naran-dev.cer'
if ((Test-Path $pfx) -and -not $Force) { Write-Host "Already exists: $pfx (use -Force to recreate)"; return }

# The cert is created in CurrentUser\My only long enough to export it, then removed again.
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Naran' -FriendlyName 'Naran DEV (throwaway)' `
    -KeyUsage DigitalSignature -KeyExportPolicy Exportable -CertStoreLocation Cert:\CurrentUser\My `
    -NotAfter (Get-Date).AddYears($Years) `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
try {
    $sec = ConvertTo-SecureString $Password -AsPlainText -Force
    Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $sec | Out-Null
    Export-Certificate -Cert $cert -FilePath $cer | Out-Null
} finally {
    Remove-Item "Cert:\CurrentUser\My\$($cert.Thumbprint)" -ErrorAction SilentlyContinue
}
Write-Host "Created dev certificate $($cert.Thumbprint)"
Write-Host "  pfx: $pfx  (password: $Password)"
Write-Host "  cer: $cer"
