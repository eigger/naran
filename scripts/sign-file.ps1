# Signs one or more files with the code signing certificate from the environment.
# Used as Tauri's bundle.windows.signCommand (build-release.ps1 injects it) and by build-release.ps1.
#   NARAN_PFX_PATH, NARAN_PFX_PASSWORD  (required to sign)
#   NARAN_TIMESTAMP_URL                 (optional RFC 3161 server)
# Without NARAN_PFX_PATH it does nothing (exit 0) so unsigned dev builds keep working.
param([Parameter(Mandatory, ValueFromRemainingArguments)][string[]]$Files)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\_common.ps1"
if (-not $env:NARAN_PFX_PATH) { Write-Host "sign-file: NARAN_PFX_PATH not set, skipping: $($Files -join ', ')"; exit 0 }
if (-not (Test-Path $env:NARAN_PFX_PATH)) { throw "NARAN_PFX_PATH not found: $env:NARAN_PFX_PATH" }
Invoke-SignTool $env:NARAN_PFX_PATH $env:NARAN_PFX_PASSWORD $Files $env:NARAN_TIMESTAMP_URL
