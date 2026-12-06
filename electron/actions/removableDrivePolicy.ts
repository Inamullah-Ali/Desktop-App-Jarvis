import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runElevatedPowerShellScript } from './elevatedPowerShell'

const execFileAsync = promisify(execFile)
const POLICY_REG_KEY = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\RemovableStorageDevices'
const POLICY_PS_KEY = 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\RemovableStorageDevices'

interface PolicySnapshot {
  denyWrite: number | null
  denyWriteExists: boolean
  denyAllExists: boolean
}

interface PolicyFixOutcome {
  ok: boolean
  fixed: boolean
  message: string
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

async function runPowerShell(script: string): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout, stderr } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
  )
  const output = stdout.trim()
  if (!output && stderr.trim()) throw new Error(stderr.trim())
  return output
}

function parseJsonResult<T>(output: string, label: string): T {
  const jsonLine = output.split(/\r?\n/).reverse().find((line) => line.trim().startsWith('{'))
  if (!jsonLine) throw new Error(`${label} returned no result: ${output || '(empty)'}`)
  return JSON.parse(jsonLine) as T
}

async function readPolicySnapshot(): Promise<PolicySnapshot> {
  const output = await runPowerShell(`
$ErrorActionPreference = 'Stop'
$regKey = ${quotePowerShell(POLICY_REG_KEY)}
$policyKey = ${quotePowerShell(POLICY_PS_KEY)}
$writeQuery = & cmd.exe /d /s /c "reg.exe query $regKey /v Deny_Write 2>nul"
$writeExit = $LASTEXITCODE
$allQuery = & cmd.exe /d /s /c "reg.exe query $regKey /v Deny_All 2>nul"
$allExit = $LASTEXITCODE
$denyWrite = $null
$denyWriteExists = $false
$denyAllExists = $false
if (Test-Path -LiteralPath $policyKey) {
  $properties = Get-ItemProperty -LiteralPath $policyKey
  $denyWriteExists = $properties.PSObject.Properties.Name -contains 'Deny_Write'
  $denyAllExists = $properties.PSObject.Properties.Name -contains 'Deny_All'
  if ($denyWriteExists) { $denyWrite = [long]$properties.Deny_Write }
}
if ($denyWriteExists -and $writeExit -ne 0) { throw "reg query could not read Deny_Write: $($writeQuery -join ' ')" }
if ($denyAllExists -and $allExit -ne 0) { throw "reg query could not read Deny_All: $($allQuery -join ' ')" }
[pscustomobject]@{
  denyWrite = $denyWrite
  denyWriteExists = $denyWriteExists
  denyAllExists = $denyAllExists
} | ConvertTo-Json -Compress
`)
  const parsed = parseJsonResult<unknown>(output, 'Removable-drive policy check')
  if (
    typeof parsed !== 'object'
    || parsed === null
    || !('denyWrite' in parsed)
    || !(typeof parsed.denyWrite === 'number' || parsed.denyWrite === null)
    || !('denyWriteExists' in parsed)
    || typeof parsed.denyWriteExists !== 'boolean'
    || !('denyAllExists' in parsed)
    || typeof parsed.denyAllExists !== 'boolean'
  ) {
    throw new Error('Removable-drive policy check returned an invalid result.')
  }
  return {
    denyWrite: parsed.denyWrite,
    denyWriteExists: parsed.denyWriteExists,
    denyAllExists: parsed.denyAllExists,
  }
}

function buildPolicyRepairScript(): string {
  return `
$ErrorActionPreference = 'Stop'
$regKey = ${quotePowerShell(POLICY_REG_KEY)}
$policyKey = ${quotePowerShell(POLICY_PS_KEY)}
$fixed = $false
try {
    $writeQuery = & cmd.exe /d /s /c "reg.exe query $regKey /v Deny_Write 2>nul"
  $writeExit = $LASTEXITCODE
    $allQuery = & cmd.exe /d /s /c "reg.exe query $regKey /v Deny_All 2>nul"
  $allExit = $LASTEXITCODE
  $denyWrite = $null
  $denyWriteExists = $false
  $denyAllExists = $false
  if (Test-Path -LiteralPath $policyKey) {
    $properties = Get-ItemProperty -LiteralPath $policyKey
    $denyWriteExists = $properties.PSObject.Properties.Name -contains 'Deny_Write'
    $denyAllExists = $properties.PSObject.Properties.Name -contains 'Deny_All'
    if ($denyWriteExists) { $denyWrite = [long]$properties.Deny_Write }
  }
  if ($denyWriteExists -and $writeExit -ne 0) { throw "reg query could not read Deny_Write: $($writeQuery -join ' ')" }
  if ($denyAllExists -and $allExit -ne 0) { throw "reg query could not read Deny_All: $($allQuery -join ' ')" }
  if ($denyWriteExists -and $denyWrite -eq 1) {
    $null = & cmd.exe /d /s /c "reg.exe delete $regKey /v Deny_Write /f 2>nul"
    $deleteExit = $LASTEXITCODE
    if ($deleteExit -ne 0) { throw "reg.exe could not delete Deny_Write (exit code $deleteExit)." }
    $fixed = $true
  }
  if ($denyAllExists) {
    $null = & cmd.exe /d /s /c "reg.exe delete $regKey /v Deny_All /f 2>nul"
    $deleteExit = $LASTEXITCODE
    if ($deleteExit -ne 0) { throw "reg.exe could not delete Deny_All (exit code $deleteExit)." }
    $fixed = $true
  }
  if (Test-Path -LiteralPath $policyKey) {
    $after = Get-ItemProperty -LiteralPath $policyKey
    $writeStillDenied = ($after.PSObject.Properties.Name -contains 'Deny_Write') -and ([long]$after.Deny_Write -eq 1)
    $allStillSet = $after.PSObject.Properties.Name -contains 'Deny_All'
    if ($writeStillDenied -or $allStillSet) { throw 'A removable-drive deny policy is still present after the repair.' }
  }
  [pscustomobject]@{
    success = $true
    fixed = $fixed
    message = if ($fixed) { 'Deny_Write/Deny_All policy values were removed. Windows Group Policy may reapply centrally managed settings.' } else { 'No blocking removable-drive policy values were present.' }
  } | ConvertTo-Json -Compress
} catch {
  [pscustomobject]@{ success = $false; fixed = $fixed; message = [string]$_.Exception.Message } | ConvertTo-Json -Compress
}
`
}

async function runElevatedPolicyRepair(): Promise<{ success: boolean; fixed: boolean; message: string }> {
  console.log('[removableDrivePolicy] Starting elevated removable-drive write-policy repair.')
  const { stdout, stderr } = await runElevatedPowerShellScript(
    buildPolicyRepairScript(),
    'repair the removable-drive write policy',
  )
  const output = stdout.trim()
  if (!output && stderr.trim()) throw new Error(stderr.trim())
  const parsed = parseJsonResult<unknown>(output, 'Elevated removable-drive policy repair')
  if (
    typeof parsed !== 'object'
    || parsed === null
    || !('success' in parsed)
    || typeof parsed.success !== 'boolean'
    || !('fixed' in parsed)
    || typeof parsed.fixed !== 'boolean'
    || !('message' in parsed)
    || typeof parsed.message !== 'string'
  ) {
    throw new Error('Elevated removable-drive policy repair returned an invalid result.')
  }
  return { success: parsed.success, fixed: parsed.fixed, message: parsed.message }
}

async function fixPolicy(): Promise<PolicyFixOutcome> {
  if (process.platform !== 'win32') {
    return { ok: false, fixed: false, message: 'Removable-drive policy repair is supported on Windows only.' }
  }
  try {
    const snapshot = await readPolicySnapshot()
    const denyWriteBlocks = snapshot.denyWrite === 1
    const hasDenyAll = snapshot.denyAllExists
    if (!denyWriteBlocks && !hasDenyAll) {
      return {
        ok: true,
        fixed: false,
        message: snapshot.denyWriteExists
          ? 'Deny_Write is not set to 1 and Deny_All is absent; no policy change was needed.'
          : 'No blocking removable-drive policy values were present.',
      }
    }

    console.log(`[removableDrivePolicy] Blocking policy found: Deny_Write=${snapshot.denyWrite ?? 'absent'}, Deny_All=${hasDenyAll}.`)
    const result = await runElevatedPolicyRepair()
    console.log(`[removableDrivePolicy] Repair success=${result.success}, fixed=${result.fixed}.`)
    return {
      ok: result.success,
      fixed: result.fixed,
      message: result.message,
    }
  } catch (error) {
    const message = getErrorMessage(error)
    console.error(`[removableDrivePolicy] Policy check/repair failed: ${message}`)
    return { ok: false, fixed: false, message }
  }
}

export async function ensureRemovableDrivePolicyForWrite(): Promise<void> {
  const result = await fixPolicy()
  if (!result.ok) throw new Error(result.message)
}

export async function fixRemovableDrivePolicy(): Promise<string> {
  const result = await fixPolicy()
  return JSON.stringify({ fixed: result.ok && result.fixed, message: result.message })
}

export const FIX_REMOVABLE_DRIVE_POLICY_TOOL = {
  name: 'fix_removable_drive_policy',
  description:
    'Checks the Windows removable-storage Deny_Write and Deny_All policies. If a blocking value exists, uses Windows administrator elevation before removing it; UAC settings determine whether a prompt appears. This changes a machine-wide policy and Group Policy may restore centrally managed values.',
  parameters: {
    type: 'OBJECT',
    properties: {},
    required: [],
  },
}
