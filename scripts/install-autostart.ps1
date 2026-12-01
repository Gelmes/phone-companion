# Registers (or with -Remove, deletes) a per-user Task Scheduler task that starts the
# phone-companion supervisor at logon. No admin needed.
#   pwsh scripts/install-autostart.ps1          install / update
#   pwsh scripts/install-autostart.ps1 -Remove  remove
# Note: launching through `conhost --headless` is refused (0x80070005) on this machine, so node
# runs directly; a console may flash for ~1 s at logon while `supervise.mjs start` hands off.
param([switch]$Remove)
$name = 'phone-companion'
if ($Remove) { Unregister-ScheduledTask -TaskName $name -Confirm:$false; "Removed task $name."; return }

$repo = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute $node -Argument 'scripts\supervise.mjs start' -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
# No time limit: the supervisor lives inside the task's job; ending the task stops it.
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -Hidden
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description 'Starts the phone-companion supervisor at logon' -Force | Out-Null
"Installed task $name (runs at logon for $user)."
