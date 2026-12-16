# Copies the Studio program + a private copy of Node.js into src-tauri\resources, so the installed app needs nothing else.
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$studio = Split-Path $here -Parent
$res = Join-Path $here 'src-tauri\resources'
if (Test-Path $res) { Remove-Item $res -Recurse -Force }
New-Item -ItemType Directory $res | Out-Null
$node = (Get-Command node).Source
Copy-Item $node (Join-Path $res 'node.exe')
foreach ($d in 'app', 'kit', 'tools') { Copy-Item (Join-Path $studio $d) (Join-Path $res $d) -Recurse }
Write-Host ("Prepared resources: {0:N0} MB" -f ((Get-ChildItem $res -Recurse -File | Measure-Object Length -Sum).Sum / 1MB))
