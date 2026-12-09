# Removes everything the spike added: the package registration, the pending-left
# registry key, and the dev certificate from TrustedPeople (needs admin) and CurrentUser\My.
$ErrorActionPreference = 'Continue'
Get-AppxPackage -Name 'Naran.Spike.ShellMenu' | Remove-AppxPackage
Remove-Item 'HKCU:\Software\Naran\Spike' -Recurse -ErrorAction SilentlyContinue
foreach ($store in 'Cert:\LocalMachine\TrustedPeople', 'Cert:\CurrentUser\My') {
    Get-ChildItem $store | Where-Object { $_.Subject -eq 'CN=Naran' -and $_.FriendlyName -eq 'Naran Spike Dev' -or
                                          ($store -like '*TrustedPeople' -and $_.Subject -eq 'CN=Naran') } |
        ForEach-Object { Write-Host "Removing $($_.Thumbprint) from $store"; Remove-Item $_.PSPath }
}
Write-Host 'Done. Restart Explorer if the menu item is still cached.'
