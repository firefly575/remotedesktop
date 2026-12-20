# FIREFLY CloudPlay server - install autostart scheduled task (run as administrator)
# Registers task "FIREFLY-CloudPlay-Server":
#   trigger : at current user logon (+5s delay)
#   account : current user, interactive session, highest privileges (no UAC prompt)
#   action  : wscript.exe autostart_server.vbs  ->  node.exe server.js, hidden, log -> logs\server.log
$ErrorActionPreference = 'Stop'
$taskName = 'FIREFLY-CloudPlay-Server'
$hostDir  = 'G:\lock\cloudplay\host'
$vbs      = Join-Path $hostDir 'autostart_server.vbs'

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$pr = New-Object Security.Principal.WindowsPrincipal($id)
if (-not $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '[ERROR] Administrator privileges are required.'
  exit 1
}
if (-not (Test-Path $vbs)) {
  Write-Host ('[ERROR] Missing launcher: ' + $vbs)
  exit 1
}

$user = $id.Name

$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + $vbs + '"') -WorkingDirectory $hostDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$trigger.Delay = 'PT5S'
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -Hidden

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal `
  -Settings $settings -Description 'FIREFLY CloudPlay server - hidden background service, starts at logon with administrator rights' -Force | Out-Null
Write-Host ('[OK] Scheduled task registered: ' + $taskName)

# Stop the old foreground server (if any) and start the hidden background task instead
$conns = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
foreach ($c in @($conns)) {
  if ($null -eq $c) { continue }
  $p = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $c.OwningProcess) -ErrorAction SilentlyContinue
  if ($p -and ($p.Name -ieq 'node.exe')) {
    Write-Host ('Stopping old foreground server (pid ' + $p.ProcessId + ') ...')
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
}
Start-Sleep -Seconds 1
Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 5

$ok = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
if ($ok) {
  Write-Host '[OK] Server is now running hidden in background on port 8765.'
} else {
  Write-Host '[WARN] Task installed, but port 8765 is not listening yet. Check G:\lock\cloudplay\host\logs\server.log'
}
Write-Host 'Log file: G:\lock\cloudplay\host\logs\server.log'
