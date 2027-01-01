// PowerShell that lets a scheduled task run for as long as it likes. Prints 'fixed' only when it changed something.
module.exports = (task) => `$ErrorActionPreference='Stop'; $t=Get-ScheduledTask -TaskName '${task}'; $s=$t.Settings; ` +
  "if ($s.ExecutionTimeLimit -ne 'PT0S' -or $s.StopIfGoingOnBatteries -or $s.DisallowStartIfOnBatteries) { " +
  "$s.ExecutionTimeLimit='PT0S'; $s.StopIfGoingOnBatteries=$false; $s.DisallowStartIfOnBatteries=$false; Set-ScheduledTask -InputObject $t | Out-Null; 'fixed' }";
