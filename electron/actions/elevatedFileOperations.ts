import fs from 'node:fs'
import { runElevatedPowerShellCommand, runElevatedPowerShellScript } from './elevatedPowerShell'

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function parseResult(output: string, operation: string): { success: boolean; message: string } {
  const jsonLine = output.split(/\r?\n/).reverse().find((line) => line.trim().startsWith('{'))
  if (!jsonLine) throw new Error(`Elevated ${operation} returned no result: ${output || '(empty)'}`)
  const parsed: unknown = JSON.parse(jsonLine)
  if (
    typeof parsed !== 'object'
    || parsed === null
    || !('success' in parsed)
    || typeof parsed.success !== 'boolean'
    || !('message' in parsed)
    || typeof parsed.message !== 'string'
  ) {
    throw new Error(`Elevated ${operation} returned an invalid result.`)
  }
  return { success: parsed.success, message: parsed.message }
}

function runElevated(
  operation: 'move' | 'copy',
  source: string,
  destination: string,
): Promise<void> {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error(`Elevated ${operation} is supported on Windows only.`))
  }
  if (fs.existsSync(destination)) {
    return Promise.reject(new Error(`Destination already exists: ${destination}`))
  }

  const command = operation === 'move'
    ? `Move-Item -LiteralPath $source -Destination $destination -ErrorAction Stop
  if (-not (Test-Path -LiteralPath $destination) -or (Test-Path -LiteralPath $source)) {
    throw 'Windows did not complete the move.'
  }`
    : `Copy-Item -LiteralPath $source -Destination $destination -Recurse -NoClobber -ErrorAction Stop
  if (-not (Test-Path -LiteralPath $destination)) { throw 'Windows did not complete the copy.' }`
  const script = `
$ErrorActionPreference = 'Stop'
$source = ${quotePowerShell(source)}
$destination = ${quotePowerShell(destination)}
try {
  if (-not (Test-Path -LiteralPath $source)) { throw 'The source no longer exists.' }
  if (Test-Path -LiteralPath $destination) { throw 'Destination already exists.' }
  $parent = Split-Path -LiteralPath $destination -Parent
  if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  ${command}
  [pscustomobject]@{ success = $true; message = '${operation} completed.' } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ success = $false; message = [string]$_.Exception.Message } | ConvertTo-Json -Compress
}
`
  console.log(`[elevatedFileOperations] Starting elevated ${operation} "${source}" to "${destination}".`)

  return runElevatedPowerShellScript(script, `${operation} "${source}" to "${destination}"`)
    .then(({ stdout, stderr }) => {
      const output = stdout.trim()
      if (!output && stderr.trim()) throw new Error(stderr.trim())
      const result = parseResult(output, operation)
      if (!result.success) throw new Error(`Elevated ${operation} failed: ${result.message}`)
      console.log(`[elevatedFileOperations] Elevated ${operation} completed: "${destination}".`)
    })
}

export function movePathElevated(
  source: string,
  destination: string,
): Promise<void> {
  return runElevated('move', source, destination)
}

function escapePowerShellDoubleQuotedPath(value: string): string {
  return value.replace(/`/g, '``').replace(/\$/g, '`$')
}

export async function movePathToDriveRootElevated(
  source: string,
  driveRoot: string,
  expectedDestination: string,
): Promise<void> {
  if (process.platform !== 'win32') {
    throw new Error('Elevated move is supported on Windows only.')
  }
  if (fs.existsSync(expectedDestination)) {
    throw new Error(`Destination already exists: ${expectedDestination}`)
  }

  const command =
    `Move-Item -Path "${escapePowerShellDoubleQuotedPath(source)}" -Destination "${escapePowerShellDoubleQuotedPath(driveRoot)}" -Force`
  console.log(`[elevatedFileOperations] Starting drive-root move "${source}" to "${driveRoot}".`)
  const { stderr } = await runElevatedPowerShellCommand(command, `move "${source}" to "${driveRoot}"`)
  if (!fs.existsSync(expectedDestination)) {
    throw new Error(stderr.trim() || `Elevated move finished, but the destination was not found: ${expectedDestination}`)
  }
  console.log(`[elevatedFileOperations] Drive-root move completed: "${expectedDestination}".`)
}

export function copyPathElevated(
  source: string,
  destination: string,
): Promise<void> {
  return runElevated('copy', source, destination)
}
