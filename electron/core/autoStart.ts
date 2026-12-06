import { app } from 'electron'
import path from 'node:path'
import { executeCommand } from './commandRunner'

export interface AutoStartSettings {
  enabled: boolean
  supported: boolean
  message: string
}

const TASK_NAME = 'JarvisAutoStart'

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function createTaskScript(enable: boolean): string {
  const taskName = quotePowerShell(TASK_NAME)
  const executable = quotePowerShell(process.execPath)
  const workingDirectory = quotePowerShell(path.dirname(process.execPath))
  const operation = enable ? 'enable' : 'disable'
  return `
$ErrorActionPreference = 'Stop'
$taskName = ${taskName}
$expectedExecutable = ${executable}
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
try {
  $task = Get-ScheduledTask -TaskName $taskName -TaskPath '\\' -ErrorAction SilentlyContinue
  if ($task) {
    if ($task.Principal.UserId -ine $currentUser) {
      throw "The scheduled task '$taskName' belongs to another Windows account or principal and was not changed."
    }
    if ($task.Description -notlike 'Jarvis managed startup task.*') {
      throw "A different scheduled task already uses the name '$taskName'; it was not changed."
    }
  }
  if ('${operation}' -eq 'disable') {
    if ($task) {
      Unregister-ScheduledTask -TaskName $taskName -TaskPath '\\' -Confirm:$false
    }
    [pscustomobject]@{ enabled = $false; supported = $true; message = 'Jarvis will not start automatically for this Windows account.' } | ConvertTo-Json -Compress
    exit 0
  }
  if (-not ${app.isPackaged ? '$true' : '$false'}) {
    throw 'Auto-start can be configured from an installed Jarvis app, not development mode.'
  }
  $action = New-ScheduledTaskAction -Execute $expectedExecutable -Argument '--startup' -WorkingDirectory ${workingDirectory}
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
  $principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $taskName -TaskPath '\\' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Jarvis managed startup task. Starts hidden in the system tray at this user logon.' -Force | Out-Null
  [pscustomobject]@{ enabled = $true; supported = $true; message = 'Jarvis will start hidden in the system tray at logon for this Windows account, with highest privileges.' } | ConvertTo-Json -Compress
} catch {
  [Console]::Error.WriteLine([string]$_.Exception.Message)
  exit 1
}
`
}

function createStatusScript(): string {
  const taskName = quotePowerShell(TASK_NAME)
  const executable = quotePowerShell(process.execPath)
  return `
$ErrorActionPreference = 'Stop'
$taskName = ${taskName}
$expectedExecutable = ${executable}
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$task = Get-ScheduledTask -TaskName $taskName -TaskPath '\\' -ErrorAction SilentlyContinue
if (-not $task) {
  [pscustomobject]@{ enabled = $false; supported = $true; message = 'Auto-start is off for this Windows account.' } | ConvertTo-Json -Compress
  exit 0
}
if ($task.Principal.UserId -ine $currentUser) {
  [pscustomobject]@{ enabled = $false; supported = $true; message = 'The JarvisAutoStart task belongs to another Windows account.' } | ConvertTo-Json -Compress
  exit 0
}
if ($task.Description -notlike 'Jarvis managed startup task.*') {
  [pscustomobject]@{ enabled = $false; supported = $true; message = 'A different scheduled task already uses the name JarvisAutoStart.' } | ConvertTo-Json -Compress
  exit 0
}
$action = @($task.Actions)[0]
$trigger = @($task.Triggers)[0]
$configured = $action.Execute -ieq $expectedExecutable -and $action.Arguments -match '(^|\\s)--startup(\\s|$)' -and $task.Principal.RunLevel -eq 'Highest' -and $trigger.CimClass.CimClassName -match 'Logon'
[pscustomobject]@{
  enabled = [bool]($configured -and $task.State -ne 'Disabled')
  supported = $true
  message = if ($configured -and $task.State -ne 'Disabled') { 'Jarvis auto-start is enabled for this Windows account.' } else { 'A JarvisAutoStart task exists but is disabled or has different settings.' }
} | ConvertTo-Json -Compress
`
}

function parseSettings(result: string): AutoStartSettings {
  const line = result.split(/\r?\n/).reverse().find((item) => item.trim().startsWith('{'))
  if (!line) throw new Error(`Windows Task Scheduler returned no status: ${result || '(empty)'}`)
  const parsed: unknown = JSON.parse(line)
  if (
    typeof parsed !== 'object'
    || parsed === null
    || !('enabled' in parsed)
    || typeof parsed.enabled !== 'boolean'
    || !('supported' in parsed)
    || typeof parsed.supported !== 'boolean'
    || !('message' in parsed)
    || typeof parsed.message !== 'string'
  ) {
    throw new Error('Windows Task Scheduler returned an invalid status.')
  }
  return { enabled: parsed.enabled, supported: parsed.supported, message: parsed.message }
}

async function runTaskScript(script: string, operation: string): Promise<AutoStartSettings> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const result = await executeCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { displayCommand: `Task Scheduler: ${operation} ${TASK_NAME}` },
  )
  if (result.code !== 0) {
    const detail = result.stderr.trim() || `Task Scheduler returned exit code ${result.code}.`
    throw new Error(detail)
  }
  return parseSettings(result.stdout)
}

export async function getAutoStartSettings(): Promise<AutoStartSettings> {
  if (process.platform !== 'win32') {
    return { enabled: false, supported: false, message: 'Windows Task Scheduler auto-start is only available on Windows.' }
  }
  if (!app.isPackaged) {
    return { enabled: false, supported: false, message: 'Auto-start can be configured from the installed app, not development mode.' }
  }
  try {
    return await runTaskScript(createStatusScript(), 'check')
  } catch (error) {
    return {
      enabled: false,
      supported: true,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function setAutoStartEnabled(enabled: boolean): Promise<AutoStartSettings> {
  if (process.platform !== 'win32') {
    return { enabled: false, supported: false, message: 'Windows Task Scheduler auto-start is only available on Windows.' }
  }
  if (!app.isPackaged) {
    return { enabled: false, supported: false, message: 'Auto-start can be configured from the installed app, not development mode.' }
  }
  return runTaskScript(createTaskScript(enabled), enabled ? 'register' : 'remove')
}
