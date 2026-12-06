import { spawn, type SpawnOptions } from 'node:child_process'
import { writeAiTerminal, type AiTerminalStream } from './aiTerminal'

export interface CommandResult {
  code: number
  stdout: string
  stderr: string
}

export interface ExecuteCommandOptions extends SpawnOptions {
  timeoutMs?: number
  displayCommand?: string
}

function quoteArgument(argument: string): string {
  return /\s/.test(argument) ? `"${argument.replace(/"/g, '\\"')}"` : argument
}

function appendOutput(current: string, chunk: Buffer): string {
  const combined = current + chunk.toString('utf8')
  return combined.length > 16_000 ? combined.slice(-16_000) : combined
}

function streamOutput(stream: AiTerminalStream, chunk: Buffer): void {
  writeAiTerminal(stream, chunk.toString('utf8'))
}

export function executeCommand(
  command: string,
  args: string[],
  options: ExecuteCommandOptions = {},
): Promise<CommandResult> {
  const { timeoutMs, displayCommand, ...spawnOptions } = options
  const shownCommand = displayCommand || [command, ...args].map(quoteArgument).join(' ')
  writeAiTerminal('system', `\r\n> Executing: ${shownCommand}\r\n`)

  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...spawnOptions,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      writeAiTerminal('stderr', `${message}\r\n`)
      reject(error)
      return
    }

    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timeout = timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          timedOut = true
          writeAiTerminal('stderr', `\r\n${command} timed out after ${Math.round(timeoutMs / 60_000)} minutes.\r\n`)
          child.kill()
        }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = appendOutput(stdout, chunk)
      streamOutput('stdout', chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = appendOutput(stderr, chunk)
      streamOutput('stderr', chunk)
    })
    child.once('error', (error) => {
      if (timeout) clearTimeout(timeout)
      writeAiTerminal('stderr', `${error.message}\r\n`)
      reject(error)
    })
    child.once('close', (code) => {
      if (timeout) clearTimeout(timeout)
      if (timedOut) {
        reject(new Error(`${command} timed out after ${Math.round((timeoutMs ?? 0) / 60_000)} minutes.`))
        return
      }
      const exitCode = code ?? -1
      writeAiTerminal(exitCode === 0 ? 'system' : 'stderr', `\r\n[exit code: ${exitCode}]\r\n`)
      resolve({ code: exitCode, stdout, stderr })
    })
  })
}
