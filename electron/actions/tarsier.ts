import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
type JsonRpcResponse = {
  id?: number
  result?: unknown
  error?: { message: string }
}

type PendingRequest = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}

const EMPTY_UI_TREE_PREFIX = 'UI tree is empty for window'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

class TarsierMcpClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private startPromise: Promise<void> | null = null
  private initialized = false
  private nextRequestId = 0
  private outputBuffer = ''
  private readonly pendingRequests = new Map<number, PendingRequest>()

  async callTool(name: string, args: Record<string, string>): Promise<string> {
    await this.ensureStarted()
    const response = await this.request('tools/call', { name, arguments: args })
    if (!isRecord(response)) throw new Error('Tarsier returned an invalid tool response.')
    if (response.isError === true) {
      throw new Error(this.readToolText(response) || `Tarsier tool ${name} failed.`)
    }

    const text = this.readToolText(response)
    if (name !== 'desktop_get_ui' && !text.trim()) {
      throw new Error(`Tarsier tool ${name} returned no result.`)
    }
    if (/^error(?:\b|:)/i.test(text.trim())) throw new Error(text.trim())
    return text
  }

  stop(): void {
    const child = this.child
    this.child = null
    this.initialized = false
    this.startPromise = null
    this.outputBuffer = ''
    this.rejectPendingRequests(new Error('Tarsier MCP process was stopped.'))
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
  }

  private async ensureStarted(): Promise<void> {
    if (this.initialized && this.child && this.child.exitCode === null && this.child.signalCode === null) {
      return
    }
    if (this.startPromise) return this.startPromise

    const python = process.env.TARSIER_PYTHON?.trim() || 'python'
    const child = spawn(python, ['-m', 'tarsier.mcp.server'], {
      stdio: 'pipe',
      windowsHide: true,
    })
    this.child = child
    this.outputBuffer = ''

    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child === child) this.handleOutput(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      const message = chunk.toString().trim()
      if (message) console.warn('[Tarsier MCP]', message.slice(0, 2000))
    })
    child.on('error', (error) => {
      if (this.child === child) this.handleProcessFailure(error)
    })
    child.on('close', (code, signal) => {
      if (this.child !== child) return
      this.child = null
      this.initialized = false
      this.handleProcessFailure(
        new Error(`Tarsier MCP exited (code ${code ?? 'unknown'}, signal ${signal ?? 'none'}).`),
      )
    })

    this.startPromise = (async () => {
      try {
        await this.request('initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'jarvice', version: '1.0.0' },
        })
        this.sendNotification('notifications/initialized')
        this.initialized = true
      } catch (error) {
        if (this.child === child) {
          this.child = null
          child.kill()
        }
        throw new Error(
          `Could not start Tarsier MCP. Install it with "python -m pip install -r requirements-tarsier.txt" ` +
          `or set TARSIER_PYTHON to the Python executable that has tarsier-ai installed. ` +
          `${error instanceof Error ? error.message : String(error)}`,
        )
      } finally {
        this.startPromise = null
      }
    })()
    return this.startPromise
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      return Promise.reject(new Error('Tarsier MCP process is not running.'))
    }

    const id = ++this.nextRequestId
    const message = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(new Error(`Tarsier MCP request "${method}" timed out.`))
      }, 30_000)
      this.pendingRequests.set(id, { resolve, reject, timeout })
      child.stdin.write(message, (error) => {
        if (!error) return
        const pending = this.pendingRequests.get(id)
        if (!pending) return
        clearTimeout(pending.timeout)
        this.pendingRequests.delete(id)
        reject(error)
      })
    })
  }

  private sendNotification(method: string): void {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      throw new Error('Tarsier MCP process is not running.')
    }
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n')
  }

  private handleOutput(chunk: Buffer): void {
    this.outputBuffer += chunk.toString('utf8')
    if (this.outputBuffer.length > 5_000_000) {
      this.handleProcessFailure(new Error('Tarsier MCP returned an oversized response.'))
      return
    }

    let newlineIndex = this.outputBuffer.indexOf('\n')
    while (newlineIndex >= 0) {
      const line = this.outputBuffer.slice(0, newlineIndex).trim()
      this.outputBuffer = this.outputBuffer.slice(newlineIndex + 1)
      if (line) this.handleResponseLine(line)
      newlineIndex = this.outputBuffer.indexOf('\n')
    }
  }

  private handleResponseLine(line: string): void {
    let response: JsonRpcResponse
    try {
      const parsed: unknown = JSON.parse(line)
      if (!isRecord(parsed)) throw new Error('Response must be an object.')
      const error = isRecord(parsed.error) && typeof parsed.error.message === 'string'
        ? { message: parsed.error.message }
        : undefined
      if (parsed.error !== undefined && !error) {
        throw new Error('Response error must contain a message.')
      }
      response = {
        id: typeof parsed.id === 'number' ? parsed.id : undefined,
        result: parsed.result,
        error,
      }
    } catch (error) {
      this.handleProcessFailure(new Error(`Tarsier MCP returned invalid JSON: ${String(error)}`))
      return
    }

    if (typeof response.id !== 'number') return
    const pending = this.pendingRequests.get(response.id)
    if (!pending) return
    clearTimeout(pending.timeout)
    this.pendingRequests.delete(response.id)
    if (response.error) {
      pending.reject(new Error(response.error.message || 'Tarsier MCP request failed.'))
    } else {
      pending.resolve(response.result)
    }
  }

  private handleProcessFailure(error: Error): void {
    const child = this.child
    this.child = null
    this.initialized = false
    if (child && child.exitCode === null && child.signalCode === null) child.kill()
    this.rejectPendingRequests(error)
  }

  private rejectPendingRequests(error: Error): void {
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timeout)
      pending.reject(error)
      this.pendingRequests.delete(id)
    }
  }

  private readToolText(response: Record<string, unknown>): string {
    if (!Array.isArray(response.content)) {
      throw new Error('Tarsier returned a tool response without content.')
    }
    return response.content
      .filter((item): item is Record<string, unknown> => isRecord(item) && item.type === 'text')
      .map((item) => typeof item.text === 'string' ? item.text : '')
      .join('\n')
  }
}

const tarsierMcp = new TarsierMcpClient()

function requiredArgument(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${key} must be a non-empty string.`)
  }
  return value.trim()
}

function rejectBrowserInteraction(windowName: string): void {
  if (/\b(?:chrome|msedge|edge)\b|google chrome|microsoft edge/i.test(windowName)) {
    throw new Error('Use chromux_automation for Chrome or Microsoft Edge interactions.')
  }
}

async function resolveWindowName(windowName: string): Promise<string> {
  if (process.platform !== 'win32') return windowName

  const encodedName = Buffer.from(windowName, 'utf8').toString('base64')
  const script = `
$ErrorActionPreference = 'Stop'
$needle = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedName}'))
$windows = @(Get-Process -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 })
$matches = @($windows | Where-Object { $_.MainWindowTitle -eq $needle })
if ($matches.Count -eq 0) {
  $matches = @($windows | Where-Object {
    $_.ProcessName.Equals($needle, [StringComparison]::OrdinalIgnoreCase) -or
    $_.MainWindowTitle.IndexOf($needle, [StringComparison]::OrdinalIgnoreCase) -ge 0
  } | Sort-Object @{ Expression = { if ($_.ProcessName.Equals($needle, [StringComparison]::OrdinalIgnoreCase)) { 0 } else { 1 } } }, @{ Expression = { $_.MainWindowTitle.Length } })
}
if ($matches.Count -gt 0) {
  [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($matches[0].MainWindowTitle))
}
  `.trim()
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedScript],
    { timeout: 5000, windowsHide: true, encoding: 'utf8' },
  )
  const encodedTitle = stdout.trim()
  return encodedTitle ? Buffer.from(encodedTitle, 'base64').toString('utf8') : windowName
}

export async function isWindowForeground(windowName: string): Promise<boolean> {
  if (process.platform !== 'win32') return true

  const encodedName = Buffer.from(windowName, 'utf8').toString('base64')
  const script = `
$ErrorActionPreference = 'Stop'
$needle = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedName}'))
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JarviceForegroundWindow {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
}
'@
$window = [JarviceForegroundWindow]::GetForegroundWindow()
[uint32]$processId = 0
[void][JarviceForegroundWindow]::GetWindowThreadProcessId($window, [ref]$processId)
$foreground = Get-Process -Id $processId -ErrorAction SilentlyContinue
if ($foreground -and (
  $foreground.ProcessName.Equals($needle, [StringComparison]::OrdinalIgnoreCase) -or
  $foreground.MainWindowTitle.IndexOf($needle, [StringComparison]::OrdinalIgnoreCase) -ge 0
)) {
  'true'
} else {
  'false'
}
  `.trim()
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedScript],
    { timeout: 5000, windowsHide: true, encoding: 'utf8' },
  )
  return stdout.trim().toLowerCase() === 'true'
}

export const GET_UI_TREE_TOOL = {
  name: 'get_ui_tree',
  description: 'Get a fresh semantic YAML UI tree for a desktop window through Tarsier accessibility. Does not take a screenshot.',
  parameters: {
    type: 'OBJECT',
    properties: {
      window_name: { type: 'STRING', description: 'The visible title or name of the target window, such as Notepad or Chrome.' },
    },
    required: ['window_name'],
  },
}

export const CLICK_ELEMENT_TOOL = {
  name: 'click_element',
  description: 'Click a non-browser desktop control by its exact accessibility role and name using Tarsier. Chrome and Edge interactions must use chromux_automation. No screen coordinates.',
  parameters: {
    type: 'OBJECT',
    properties: {
      window_name: { type: 'STRING', description: 'The visible title or name of the target window.' },
      role: { type: 'STRING', description: 'Exact accessibility role from the latest UI tree, such as button or menuitem.' },
      name: { type: 'STRING', description: 'Exact accessible name from the latest UI tree.' },
    },
    required: ['window_name', 'role', 'name'],
  },
}

export const TYPE_INTO_ELEMENT_TOOL = {
  name: 'type_into_element',
  description: 'Type into a non-browser desktop control found by its exact accessibility role and name using Tarsier. Chrome and Edge interactions must use chromux_automation.',
  parameters: {
    type: 'OBJECT',
    properties: {
      window_name: { type: 'STRING', description: 'The visible title or name of the target window.' },
      role: { type: 'STRING', description: 'Exact accessibility role from the latest UI tree, such as textbox, edit, or document.' },
      name: { type: 'STRING', description: 'Exact accessible name from the latest UI tree.' },
      text: { type: 'STRING', description: 'Text to enter into the matching control.' },
    },
    required: ['window_name', 'role', 'name', 'text'],
  },
}

export async function getUiTree(args: Record<string, unknown>): Promise<string> {
  const windowName = await resolveWindowName(requiredArgument(args, 'window_name'))
  const tree = await tarsierMcp.callTool('desktop_get_ui', { window_name: windowName })
  const hasInteractiveElement = /^\s*-\s+(?:button|textbox|edit|document|menuitem|menu|checkbox|radio|combobox|tab|tabitem|link|listitem|treeitem|slider|switch|hyperlink|spinbutton|togglebutton)\b/im
    .test(tree)
  return hasInteractiveElement
    ? tree
    : `${EMPTY_UI_TREE_PREFIX} "${windowName}". This window exposes no recognized interactive controls.`
}

export function isEmptyUiTreeResult(tree: string): boolean {
  return tree.startsWith(EMPTY_UI_TREE_PREFIX)
}

export async function clickElement(args: Record<string, unknown>): Promise<string> {
  const windowName = requiredArgument(args, 'window_name')
  rejectBrowserInteraction(windowName)
  return tarsierMcp.callTool('desktop_click', {
    window_name: await resolveWindowName(windowName),
    role: requiredArgument(args, 'role'),
    name: requiredArgument(args, 'name'),
  })
}

export async function typeIntoElement(args: Record<string, unknown>): Promise<string> {
  if (typeof args.text !== 'string') throw new Error('text must be a string.')
  const windowName = requiredArgument(args, 'window_name')
  rejectBrowserInteraction(windowName)
  return tarsierMcp.callTool('desktop_type', {
    window_name: await resolveWindowName(windowName),
    role: requiredArgument(args, 'role'),
    name: requiredArgument(args, 'name'),
    text: args.text,
  })
}

export function stopTarsierMcp(): void {
  tarsierMcp.stop()
}
