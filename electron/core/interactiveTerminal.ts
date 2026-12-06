import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import * as pty from 'node-pty'
import { TerminalInputTracker } from './terminalInputState'

interface PendingCommand {
  id: string
  output: string
  timeout: NodeJS.Timeout
  responseTimeout: NodeJS.Timeout
  resolve: (result: InteractiveTerminalCommandResult) => void
  reject: (error: Error) => void
  reported: boolean
  receivedData: boolean
  startedAt: number
}

export interface InteractiveTerminalCommandResult {
  output: string
  succeeded: boolean
  completed: boolean
  started: boolean
  running: boolean
}

export interface InteractiveTerminalStatus {
  processState: 'not-started' | 'starting' | 'ready'
  shellAtPrompt: boolean
  aiCommand: {
    running: boolean
    reportedRunning: boolean
    elapsedMs: number
  } | null
  manualCommandRunning: boolean
  unsubmittedInput: {
    state: 'none' | 'tracked' | 'unknown'
    characterCount: number
  }
}

let ptyProcess: pty.IPty | null = null
let pendingCommand: PendingCommand | null = null
let terminalReady = false
let shellAtPrompt = false
let manualCommandRunning = false
const manualInputTracker = new TerminalInputTracker()
let promptBuffer = ''
let readyPromise: Promise<void> = Promise.resolve()
let resolveReady: (() => void) | null = null
const promptWaiters = new Set<(ready: boolean) => void>()

const promptMarkerId = randomUUID().replace(/-/g, '')
const PROMPT_MARKER_PREFIX = `\u001b]777;__JARVIS_PROMPT_${promptMarkerId}_`
const SUCCESS_MARKER = `${PROMPT_MARKER_PREFIX}0__\u0007`
const FAILURE_MARKER = `${PROMPT_MARKER_PREFIX}1__\u0007`
const MAX_COMMAND_OUTPUT = 16_000
const COMMAND_RESPONSE_TIMEOUT_MS = 15_000
const COMMAND_RUNTIME_TIMEOUT_MS = 120_000
let rendererDataBuffer = ''

function sendToRenderers(channel: string, ...args: unknown[]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(channel, ...args)
    }
  }
}

function finishPendingCommand(succeeded: boolean, markerIndex: number): void {
  const command = pendingCommand
  if (!command) return

  pendingCommand = null
  clearTimeout(command.timeout)
  clearTimeout(command.responseTimeout)
  sendToRenderers('terminal.commandState', false)
  const output = command.output.slice(0, markerIndex).trim()
  console.info(
    `[Terminal] PTY command completed: succeeded=${succeeded}, outputChars=${output.length}, durationMs=${Date.now() - command.startedAt}.`,
  )
  if (!command.reported) {
    command.resolve({ output, succeeded, completed: true, started: true, running: false })
  } else {
    console.info('[Terminal] Final PTY output arrived after the running status was returned to the AI.')
  }
}

function markShellAtPrompt(): void {
  shellAtPrompt = true
  manualCommandRunning = false
  manualInputTracker.reset()
  for (const resolve of promptWaiters) resolve(true)
  promptWaiters.clear()
}

function waitForShellPrompt(timeoutMs: number): Promise<boolean> {
  if (shellAtPrompt) return Promise.resolve(true)
  return new Promise((resolve) => {
    const finish = (ready: boolean) => {
      clearTimeout(timeout)
      promptWaiters.delete(finish)
      resolve(ready)
    }
    const timeout = setTimeout(() => finish(false), timeoutMs)
    promptWaiters.add(finish)
  })
}

export function getInteractiveTerminalStatus(): InteractiveTerminalStatus {
  return {
    processState: !ptyProcess ? 'not-started' : terminalReady ? 'ready' : 'starting',
    shellAtPrompt,
    aiCommand: pendingCommand
      ? {
          running: true,
          reportedRunning: pendingCommand.reported,
          elapsedMs: Date.now() - pendingCommand.startedAt,
        }
      : null,
    manualCommandRunning,
    unsubmittedInput: manualInputTracker.status,
  }
}

function getVisibleTerminalData(data: string): string {
  rendererDataBuffer += data
  let visible = ''

  while (rendererDataBuffer.length > 0) {
    const successIndex = rendererDataBuffer.indexOf(SUCCESS_MARKER)
    const failureIndex = rendererDataBuffer.indexOf(FAILURE_MARKER)
    const markerIndex = successIndex < 0
      ? failureIndex
      : failureIndex < 0 ? successIndex : Math.min(successIndex, failureIndex)
    if (markerIndex < 0) break

    visible += rendererDataBuffer.slice(0, markerIndex)
    const markerLength = markerIndex === successIndex ? SUCCESS_MARKER.length : FAILURE_MARKER.length
    rendererDataBuffer = rendererDataBuffer.slice(markerIndex + markerLength)
  }

  let partialMarkerLength = 0
  for (const marker of [SUCCESS_MARKER, FAILURE_MARKER]) {
    const maxLength = Math.min(rendererDataBuffer.length, marker.length - 1)
    for (let length = maxLength; length > partialMarkerLength; length--) {
      if (rendererDataBuffer.endsWith(marker.slice(0, length))) {
        partialMarkerLength = length
        break
      }
    }
  }

  if (partialMarkerLength === 0) {
    visible += rendererDataBuffer
    rendererDataBuffer = ''
  } else {
    visible += rendererDataBuffer.slice(0, -partialMarkerLength)
    rendererDataBuffer = rendererDataBuffer.slice(-partialMarkerLength)
  }
  return visible
}

async function waitForTerminalReady(): Promise<void> {
  let readinessTimeout: NodeJS.Timeout | undefined
  await Promise.race([
    readyPromise,
    new Promise<void>((resolve) => {
      readinessTimeout = setTimeout(resolve, 15_000)
    }),
  ])
  if (readinessTimeout) clearTimeout(readinessTimeout)
  if (!ptyProcess || !terminalReady) throw new Error('PowerShell did not become ready within 15 seconds.')
}

function handleTerminalData(data: string): void {
  const visibleData = getVisibleTerminalData(data)
  if (visibleData) sendToRenderers('terminal.incomingData', visibleData)
  promptBuffer = `${promptBuffer}${data}`.slice(-(Math.max(SUCCESS_MARKER.length, FAILURE_MARKER.length) * 2))
  const foundPrompt = promptBuffer.includes(SUCCESS_MARKER) || promptBuffer.includes(FAILURE_MARKER)
  if (foundPrompt) {
    markShellAtPrompt()
    promptBuffer = ''
  }
  if (!terminalReady) {
    if (foundPrompt) {
      terminalReady = true
      resolveReady?.()
      resolveReady = null
    }
  }
  if (!terminalReady) return
  if (!pendingCommand) return

  if (!pendingCommand.receivedData) {
    pendingCommand.receivedData = true
    console.info(`[Terminal] First PTY output received for the active AI command (${data.length} chars).`)
  }
  pendingCommand.output = `${pendingCommand.output}${data}`.slice(-MAX_COMMAND_OUTPUT)
  const successIndex = pendingCommand.output.indexOf(SUCCESS_MARKER)
  const failureIndex = pendingCommand.output.indexOf(FAILURE_MARKER)
  if (successIndex >= 0 && (failureIndex < 0 || successIndex < failureIndex)) {
    finishPendingCommand(true, successIndex)
  } else if (failureIndex >= 0) {
    finishPendingCommand(false, failureIndex)
  }
}

export async function startInteractiveTerminal(cols: number, rows: number): Promise<void> {
  if (process.platform !== 'win32') {
    throw new Error('The interactive PowerShell terminal is available on Windows only.')
  }
  if (!Number.isInteger(cols) || cols < 2 || cols > 500 || !Number.isInteger(rows) || rows < 2 || rows > 200) {
    throw new Error('Invalid terminal dimensions.')
  }

  if (ptyProcess) {
    await waitForTerminalReady()
    return
  }

  terminalReady = false
  shellAtPrompt = false
  manualCommandRunning = false
  manualInputTracker.reset()
  promptBuffer = ''
  readyPromise = new Promise((resolve) => {
    resolveReady = resolve
  })
  const promptSetup = [
    'function global:prompt { $jarvisCommandSucceeded = $?',
    "  $jarvisStatus = if ($jarvisCommandSucceeded) { '0' } else { '1' }",
    `  Write-Host -NoNewline (([char]27).ToString() + ']777;__JARVIS_PROMPT_${promptMarkerId}_' + $jarvisStatus + '__' + [char]7)`,
    '  return "PS $($executionContext.SessionState.Path.CurrentLocation)> " }',
  ].join('; ')

  const shell = pty.spawn('powershell.exe', ['-NoLogo', '-NoExit', '-Command', promptSetup], {
    name: 'xterm-color',
    cols,
    rows,
    cwd: process.env.USERPROFILE || process.cwd(),
    env: process.env,
  })
  console.info(`[Terminal] Started shared PowerShell PTY (${cols} columns x ${rows} rows).`)
  ptyProcess = shell
  shell.onData(handleTerminalData)
  shell.onExit(({ exitCode, signal }) => {
    if (ptyProcess === shell) ptyProcess = null
    terminalReady = false
    shellAtPrompt = false
    manualCommandRunning = false
    manualInputTracker.reset()
    resolveReady?.()
    resolveReady = null
    for (const resolve of promptWaiters) resolve(false)
    promptWaiters.clear()
    sendToRenderers('terminal.exited', { exitCode, signal })
    if (pendingCommand) {
      const command = pendingCommand
      pendingCommand = null
      clearTimeout(command.timeout)
      clearTimeout(command.responseTimeout)
      sendToRenderers('terminal.commandState', false)
      const error = `PowerShell exited before the command completed (exit code ${exitCode}).`
      console.error(`[Terminal] ${error}`)
      if (!command.reported) {
        command.resolve({
          output: command.output.trim() || error,
          succeeded: false,
          completed: true,
          started: true,
          running: false,
        })
      }
    }
  })

  await waitForTerminalReady()
}

export function writeInteractiveTerminal(data: unknown): void {
  if (typeof data !== 'string' || data.length === 0 || data.length > 64_000) {
    throw new Error('Terminal input must be a non-empty string no longer than 64 KB.')
  }
  if (!ptyProcess) throw new Error('The interactive terminal has not been started.')
  if (!terminalReady) throw new Error('PowerShell is still starting.')
  if (pendingCommand && data !== '\u0003') {
    throw new Error('Terminal input is paused while an AI command is running; Ctrl+C remains available.')
  }
  if (!pendingCommand) {
    const inputState = manualInputTracker.update(data)
    if (inputState === 'submit') {
      manualCommandRunning = true
      shellAtPrompt = false
    } else if (inputState === 'clear' && !manualCommandRunning) {
      shellAtPrompt = true
    }
  }
  ptyProcess.write(data)
}

export function resizeInteractiveTerminal(cols: number, rows: number): void {
  if (!ptyProcess) return
  if (!Number.isInteger(cols) || cols < 2 || cols > 500 || !Number.isInteger(rows) || rows < 2 || rows > 200) {
    throw new Error('Invalid terminal dimensions.')
  }
  ptyProcess.resize(cols, rows)
}

export async function runInteractiveTerminalCommand(
  commandText: string,
  responseTimeoutMs = COMMAND_RESPONSE_TIMEOUT_MS,
): Promise<InteractiveTerminalCommandResult> {
  if (!commandText.trim() || /[\r\n]/.test(commandText)) {
    throw new Error('The PowerShell request must be a single non-empty line.')
  }
  if (!ptyProcess || !terminalReady) await startInteractiveTerminal(80, 24)
  if (!ptyProcess || !terminalReady) {
    throw new Error('The active PowerShell PTY is unavailable.')
  }
  const shell = ptyProcess
  console.info(
    `[Terminal] AI request received: ptyActive=${Boolean(ptyProcess)}, ready=${terminalReady}, atPrompt=${shellAtPrompt}, aiCommandActive=${Boolean(pendingCommand)}, manualCommandRunning=${manualCommandRunning}, unsubmittedInput=${manualInputTracker.status.state}, inputChars=${manualInputTracker.status.characterCount}.`,
  )

  if (pendingCommand) {
    const output = pendingCommand.output.trim()
    console.warn('[Terminal] Another AI command is still running; this request was not written to the PTY.')
    return {
      output: `A previous command is still running; this request was not sent.${output ? `\nPartial output:\n${output}` : ''}`,
      succeeded: false,
      completed: false,
      started: false,
      running: true,
    }
  }

  if (manualInputTracker.hasUnsubmittedInput) {
    console.warn('[Terminal] Manual terminal input is unfinished; the AI request was not written.')
    return {
      output: 'The terminal has unsubmitted input. Submit it or clear the line before retrying; this request was not sent.',
      succeeded: false,
      completed: false,
      started: false,
      running: false,
    }
  }

  if (!shellAtPrompt && manualCommandRunning) {
    console.info(`[Terminal] Waiting up to ${responseTimeoutMs}ms for the manual command to return to a prompt.`)
    if (!await waitForShellPrompt(responseTimeoutMs)) {
      console.warn('[Terminal] Manual command has not returned to a prompt; the AI request was not written.')
      return {
        output: 'A manual PowerShell command is still running; this request was not sent.',
        succeeded: false,
        completed: false,
        started: false,
        running: true,
      }
    }
  } else if (!shellAtPrompt) {
    console.warn('[Terminal] Prompt state was stale; sending an empty line to the existing PTY to resynchronize.')
    shellAtPrompt = false
    ptyProcess?.write('\r')
    if (!await waitForShellPrompt(Math.min(responseTimeoutMs, 2_000))) {
      console.error('[Terminal] Prompt resynchronization failed; the AI request was not written.')
      return {
        output: 'PowerShell did not return a prompt after a synchronization check; this request was not sent.',
        succeeded: false,
        completed: false,
        started: false,
        running: false,
      }
    }
  }

  return new Promise((resolve, reject) => {
    const commandId = randomUUID()
    const startedAt = Date.now()
    const timeout = setTimeout(() => {
      const command = pendingCommand
      if (!command || command.id !== commandId) return
      pendingCommand = null
      clearTimeout(command.responseTimeout)
      sendToRenderers('terminal.commandState', false)
      manualCommandRunning = true
      shellAtPrompt = false
      ptyProcess?.write('\u0003')
      const message = `PowerShell command exceeded ${Math.round(COMMAND_RUNTIME_TIMEOUT_MS / 1000)} seconds and was interrupted.`
      console.error(`[Terminal] ${message}`)
      if (!command.reported) {
        command.resolve({
          output: `${command.output.trim()}\n${message}`.trim(),
          succeeded: false,
          completed: false,
          started: true,
          running: false,
        })
      }
    }, COMMAND_RUNTIME_TIMEOUT_MS)
    const responseTimeout = setTimeout(() => {
      const command = pendingCommand
      if (!command || command.id !== commandId || command.reported) return
      command.reported = true
      console.warn(
        `[Terminal] Command exceeded ${responseTimeoutMs}ms; returning running status with ${command.output.length} output chars while the PTY continues.`,
      )
      command.resolve({
        output: command.output.trim(),
        succeeded: false,
        completed: false,
        started: true,
        running: true,
      })
    }, responseTimeoutMs)

    const command: PendingCommand = {
      id: commandId,
      output: '',
      timeout,
      responseTimeout,
      resolve,
      reject,
      reported: false,
      receivedData: false,
      startedAt,
    }
    pendingCommand = command
    sendToRenderers('terminal.commandState', true)
    try {
      shellAtPrompt = false
      manualCommandRunning = false
      console.info(`[Terminal] Writing AI request (${commandText.length} chars) to the existing PowerShell PTY.`)
      shell.write(`${commandText}\r`)
    } catch (error) {
      pendingCommand = null
      shellAtPrompt = true
      clearTimeout(timeout)
      clearTimeout(responseTimeout)
      sendToRenderers('terminal.commandState', false)
      console.error('[Terminal] PTY write failed:', error)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

export function stopInteractiveTerminal(): void {
  const shell = ptyProcess
  ptyProcess = null
  terminalReady = false
  shellAtPrompt = false
  manualCommandRunning = false
  manualInputTracker.reset()
  resolveReady?.()
  resolveReady = null
  for (const resolve of promptWaiters) resolve(false)
  promptWaiters.clear()
  if (pendingCommand) {
    const command = pendingCommand
    pendingCommand = null
    clearTimeout(command.timeout)
    clearTimeout(command.responseTimeout)
    sendToRenderers('terminal.commandState', false)
    command.reject(new Error('The interactive terminal was stopped.'))
  }
  if (shell) {
    try {
      shell.write('exit\r')
    } catch (error) {
      console.error('[Terminal] Could not close the PowerShell session cleanly:', error)
    }
  }
}
