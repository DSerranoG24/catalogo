<#
Programa las copias en el Programador de tareas de Windows, con tu usuario y sin guardar contraseñas (docs/respaldo.md, paso 5).
  powershell -ExecutionPolicy Bypass -File scripts\respaldo\programar.ps1 -HoraRespaldo 21:00 -DiaVerificar Domingo -HoraVerificar 21:30
  powershell -ExecutionPolicy Bypass -File scripts\respaldo\programar.ps1 -Quitar
Copia los scripts a %LOCALAPPDATA%\vitrinaya\respaldo: las tareas no dependen de la rama que tenga el repositorio.
Si los scripts cambian, vuelve a ejecutarlo.
#>
param(
  [ValidatePattern('^([01]\d|2[0-3]):[0-5]\d$')][string]$HoraRespaldo = '21:00',
  [ValidateSet('Lunes', 'Martes', 'Miercoles', 'Jueves', 'Viernes', 'Sabado', 'Domingo')][string]$DiaVerificar = 'Domingo',
  [ValidatePattern('^([01]\d|2[0-3]):[0-5]\d$')][string]$HoraVerificar = '21:30',
  [string]$Config, [string]$Nombre = 'Vitrinaya', [string]$Destino = (Join-Path $env:LOCALAPPDATA 'vitrinaya\respaldo'), [switch]$Quitar
)
$ErrorActionPreference = 'Stop'
$tareas = @("$Nombre - copia diaria", "$Nombre - verificar copia")
if ($Quitar) {
  foreach ($t in $tareas) { if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $t -Confirm:$false; "Quitada: $t" } }
  'Las copias que ya tienes no se borraron.'
  exit 0
}
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'No encontré Node.js. Instálalo desde https://nodejs.org (versión 24) y vuelve a intentarlo.' }
$archivoConfig = if ($Config) { $Config } else { Join-Path $env:APPDATA 'vitrinaya\respaldo.json' }
if (-not (Test-Path $archivoConfig)) { throw "Falta $archivoConfig. Ejecuta primero configurar.mjs (docs\respaldo.md, paso 2)." }
New-Item -ItemType Directory -Force $Destino | Out-Null
Copy-Item -Force -Path (Join-Path $PSScriptRoot '*') -Include 'comun.mjs', 'respaldar.mjs', 'verificar.mjs', 'ejecutar.ps1' -Destination $Destino
$dias = @{ Lunes = 'Monday'; Martes = 'Tuesday'; Miercoles = 'Wednesday'; Jueves = 'Thursday'; Viernes = 'Friday'; Sabado = 'Saturday'; Domingo = 'Sunday' }
# Si el equipo estaba apagado a esa hora, la tarea corre después de encenderlo e iniciar sesión.
$ajustes = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 3) -MultipleInstances IgnoreNew
$quien = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
function New-Accion([string]$que) {
  $argumentos = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $Destino 'ejecutar.ps1')`" -Tarea $que -Node `"$node`""
  if ($Config) { $argumentos += " -Config `"$Config`"" }
  New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argumentos -WorkingDirectory $Destino
}
Register-ScheduledTask -Force -TaskName $tareas[0] -Action (New-Accion 'respaldar') -Trigger (New-ScheduledTaskTrigger -Daily -At $HoraRespaldo) -Settings $ajustes -Principal $quien -Description 'Copia diaria de la base de Vitrinaya (docs/respaldo.md)' | Out-Null
Register-ScheduledTask -Force -TaskName $tareas[1] -Action (New-Accion 'verificar') -Trigger (New-ScheduledTaskTrigger -Weekly -DaysOfWeek $dias[$DiaVerificar] -At $HoraVerificar) -Settings $ajustes -Principal $quien -Description 'Restaura la última copia de Vitrinaya en una base local y la compara (docs/respaldo.md)' | Out-Null
"Listo: copia todos los días a las $HoraRespaldo y verificación cada $DiaVerificar a las $HoraVerificar (hora de este equipo)."
"Para probarlo ahora: Start-ScheduledTask -TaskName '$($tareas[0])'"
