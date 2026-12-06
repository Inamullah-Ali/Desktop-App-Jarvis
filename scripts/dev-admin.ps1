$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$quotedRoot = $projectRoot.Replace("'", "''")
$command = "Set-Location -LiteralPath '$quotedRoot'; npm.cmd run dev"

Start-Process `
  -FilePath 'powershell.exe' `
  -Verb RunAs `
  -WorkingDirectory $projectRoot `
  -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $command)
