# Registers the sparse package; the DLL and host exe stay in out\ (external location).
$ErrorActionPreference = 'Stop'
$out  = Join-Path (Split-Path $PSScriptRoot -Parent) 'out'
$msix = Join-Path $out 'NaranSpike.msix'
Get-AppxPackage -Name 'Naran.Spike.ShellMenu' | Remove-AppxPackage
Add-AppxPackage -Path $msix -ExternalLocation $out
Get-AppxPackage -Name 'Naran.Spike.ShellMenu' | Select-Object Name, Version, PackageFullName, Status, IsDevelopmentMode
