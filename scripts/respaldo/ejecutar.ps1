# Lo llama el Programador de tareas (programar.ps1). Si la copia o la verificación falla, avisa con una ventana.
param([Parameter(Mandatory)][ValidateSet('respaldar', 'verificar')][string]$Tarea, [Parameter(Mandatory)][string]$Node, [string]$Config, [int]$AvisoSegundos = 3600)
$lista = @((Join-Path $PSScriptRoot "$Tarea.mjs"))
if ($Config) { $lista += @('--config', $Config) }
& $Node @lista
$codigo = $LASTEXITCODE
if ($codigo -ne 0) {
  $texto = "La tarea «$Tarea» de la copia de seguridad de Vitrinaya falló.`n`nAbre registro.txt en la carpeta de las copias y mira docs\respaldo.md, «Si algo falla»."
  [void](New-Object -ComObject WScript.Shell).Popup($texto, $AvisoSegundos, 'Copia de seguridad de Vitrinaya', 48)
}
exit $codigo
