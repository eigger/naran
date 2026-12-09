# Publishes one built version as "the latest update" and serves it at
# http://localhost:8765/latest.json (the endpoint compiled into the spike app).
param([Parameter(Mandatory)][string]$Version, [int]$Port = 8765)
$ErrorActionPreference = 'Stop'
$root  = Split-Path $PSScriptRoot -Parent
$rel   = Join-Path $root "out\releases\$Version"
$serve = Join-Path $root 'out\serve'
New-Item -ItemType Directory -Force $serve | Out-Null
Get-ChildItem $serve -File | Remove-Item
$setup = "NaranSpike3_${Version}_x64-setup.exe"
Copy-Item (Join-Path $rel $setup) $serve
$latest = [ordered]@{
    version   = $Version
    notes     = "Spike 3 test update $Version"
    pub_date  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    platforms = @{ 'windows-x86_64' = [ordered]@{
        signature = (Get-Content (Join-Path $rel "$setup.sig") -Raw).Trim()
        url       = "http://localhost:$Port/$setup" } }
}
# No BOM: the updater's JSON parser rejects it.
[IO.File]::WriteAllText((Join-Path $serve 'latest.json'), ($latest | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false))
Write-Host "Serving $Version at http://localhost:$Port/latest.json"
python -m http.server $Port --bind 127.0.0.1 --directory $serve
