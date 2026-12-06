import fs, { type FileHandle } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { executeCommand } from '../core/commandRunner'
import { writeAiTerminal } from '../core/aiTerminal'

export const ELEVATION_FAILURE_MESSAGE = 'The administrator operation could not be completed.'

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

async function streamFileOutput(filePath: string, stream: 'stdout' | 'stderr', isRunning: () => boolean): Promise<void> {
  let offset = 0
  let handle: FileHandle | undefined
  try {
    handle = await fs.open(filePath, 'r')
    const buffer = Buffer.alloc(64 * 1024)
    while (isRunning()) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
      if (bytesRead > 0) {
        writeAiTerminal(stream, buffer.subarray(0, bytesRead).toString('utf8'))
        offset += bytesRead
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }

    let bytesRead: number
    do {
      const readResult = await handle.read(buffer, 0, buffer.length, offset)
      bytesRead = readResult.bytesRead
      if (bytesRead > 0) {
        writeAiTerminal(stream, buffer.subarray(0, bytesRead).toString('utf8'))
        offset += bytesRead
      }
    } while (bytesRead > 0)
  } catch (error) {
    console.warn(`[elevatedPowerShell] Could not read final elevated ${stream} output:`, error)
  } finally {
    await handle?.close().catch((error: unknown) => {
      console.warn(`[elevatedPowerShell] Could not close elevated ${stream} output:`, error)
    })
  }
}

async function runElevatedLauncher(
  operation: string,
  createLauncher: (stdoutPath: string, stderrPath: string, tempDir: string) => Promise<string> | string,
  displayCommand: string,
): Promise<{ stdout: string; stderr: string }> {
  if (process.platform !== 'win32') {
    throw new Error(`Elevated ${operation} is supported on Windows only.`)
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvice-elevation-'))
  const stdoutPath = path.join(tempDir, 'stdout.txt')
  const stderrPath = path.join(tempDir, 'stderr.txt')
  try {
    await Promise.all([
      fs.writeFile(stdoutPath, ''),
      fs.writeFile(stderrPath, ''),
    ])
    const launcher = await createLauncher(stdoutPath, stderrPath, tempDir)
    const encoded = Buffer.from(launcher, 'utf16le').toString('base64')
    let running = true
    const outputReaders = [
      streamFileOutput(stdoutPath, 'stdout', () => running),
      streamFileOutput(stderrPath, 'stderr', () => running),
    ]
    const commandResultPromise = executeCommand(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { displayCommand },
    )
    let result
    try {
      result = await commandResultPromise
    } finally {
      running = false
      await Promise.all(outputReaders)
    }
    const [elevatedStdout, elevatedStderr] = await Promise.all([
      fs.readFile(stdoutPath, 'utf8'),
      fs.readFile(stderrPath, 'utf8'),
    ])
    const stdout = elevatedStdout || result.stdout
    const stderr = elevatedStderr || result.stderr
    if (result.code !== 0) {
      const detail = stderr.trim() || `Elevated ${operation} exited with code ${result.code}.`
      throw new Error(detail)
    }
    return { stdout, stderr }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[elevatedPowerShell] ${operation} failed: ${message}`)
    writeAiTerminal('stderr', `${message}\r\n`)
    throw error
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch((error: unknown) => {
      console.warn('[elevatedPowerShell] Could not clean temporary elevation files:', error)
    })
  }
}

export function runElevatedPowerShellScript(
  script: string,
  operation: string,
): Promise<{ stdout: string; stderr: string }> {
  return runElevatedLauncher(operation, async (stdoutPath, stderrPath, tempDir) => {
    const scriptPath = path.join(tempDir, 'elevated-operation.ps1')
    await fs.writeFile(scriptPath, script, 'utf8')
    const argumentLine = `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${scriptPath}"`
    return `
$ErrorActionPreference = 'Stop'
try {
  $started = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList ${quotePowerShell(argumentLine)} -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput ${quotePowerShell(stdoutPath)} -RedirectStandardError ${quotePowerShell(stderrPath)}
  if (-not $started) { throw 'Windows did not start the elevated PowerShell process.' }
  if ($started.ExitCode -ne 0) { exit [int]$started.ExitCode }
} catch {
  [Console]::Error.WriteLine([string]$_.Exception.Message)
  exit 1
}
`
  }, `Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -File elevated-operation.ps1 (${operation})`)
}

export function runElevatedPowerShellCommand(
  command: string,
  operation: string,
): Promise<{ stdout: string; stderr: string }> {
  return runElevatedLauncher(operation, (stdoutPath, stderrPath) => `
$ErrorActionPreference = 'Stop'
try {
  $started = Start-Process powershell -Verb RunAs -ArgumentList '-Command', ${quotePowerShell(command)} -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput ${quotePowerShell(stdoutPath)} -RedirectStandardError ${quotePowerShell(stderrPath)}
  if (-not $started) { throw 'Windows did not start the elevated PowerShell process.' }
  if ($started.ExitCode -ne 0) { exit [int]$started.ExitCode }
} catch {
  [Console]::Error.WriteLine([string]$_.Exception.Message)
  exit 1
}
`, `Start-Process powershell -Verb RunAs -ArgumentList '-Command', '${command.replace(/'/g, "''")}' -WindowStyle Hidden -Wait`)
}
