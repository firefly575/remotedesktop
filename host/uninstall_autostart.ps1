# FIREFLY CloudPlay server - remove autostart scheduled task (run as administrator)
$ErrorActionPreference = 'Continue'
$taskName = 'FIREFLY-CloudPlay-Server'

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$pr = New-Object Security.Principal.WindowsPrincipal($id)
if (-not $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '[ERROR] Administrator privileges are required.'
  exit 1
}

$conns = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
foreach ($c in @($conns)) {
  if ($null -eq $c) { continue }
  $p = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $c.OwningProcess) -ErrorAction SilentlyContinue
  if ($p -and ($p.Name -ieq 'node.exe')) {
    Write-Host ('Stopping background server (pid ' + $p.ProcessId + ') ...')
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

& schtasks.exe /Delete /TN $taskName /F | Out-Host
Write-Host '[OK] Autostart removed.'
