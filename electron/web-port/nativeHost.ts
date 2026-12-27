import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, join, resolve } from 'node:path'
import { app } from 'electron'
import { Server, Socket, createServer } from 'node:net'
import type {
  WebAgentInputField,
  WebAgentInputValue,
  WebAgentInteraction,
  WebAgentBrowser,
  WebAgentBrowserAvailability,
  WebAgentBrowserSettings,
  WebAgentStatus
} from '../../src/types/webAgent'

const HOST_NAME = 'com.jarvis.web_agent'
const EXTENSION_ID = 'mfmnkdhpnaebfiobcoajincgknnepodl'
const BROWSER_SETTINGS_FILE = 'web-agent-browser.json'
const execFileAsync = promisify(execFile)
const BROWSER_ACTION_TIMEOUT_MS = 30_000
const SLOW_PAGE_ACTION_TIMEOUT_MS = 24 * 60 * 60_000
const BROWSER_CONTEXT_TIMEOUT_MS = 15_000
const BROWSER_PROMPT_TIMEOUT_MS = 10 * 60_000
const BROWSER_CONNECT_TIMEOUT_MS = 30_000
const WEB_AGENT_LOAD_ERROR = 'Failed to load Web Agent. Please restart Jarvis.'
const BROWSER_ACTIONS = new Set([
  'navigate',
  'snapshot',
  'click',
  'type',
  'scroll',
  'wait',
  'select-dropdown',
  'find',
  'read',
  'fill_form',
  'press',
  'handle_dialog',
  'hover',
  'tabs',
  'browser-context',
  'ask_user',
  'request-user-input',
  'request-manual-action',
  'request-user-choice',
  'select-verification-method',
  'human-input',
  'manual-done',
  'resume'
])

const BROWSER_REGISTRY_PATH: Record<WebAgentBrowser, string> = {
  edge: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST_NAME}`,
  chrome: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`
}

type NativeMessage = Record<string, unknown> & { type?: string; id?: string }
type PendingBrowserAction = {
  conversationId: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
}
type PendingBrowserPrompt = {
  actionId: string
  conversationId: string
  kind: 'confirm' | 'input' | 'takeover'
  canRemember: boolean
  socket: Socket
}

export class NativeHostBridge {
  #server: Server | null = null
  #host: Socket | null = null
  #pendingHostSockets = new Set<Socket>()
  #authenticatedHostSockets = new Set<Socket>()
  #buffers = new Map<Socket, string>()
  #pending = new Map<string, PendingBrowserAction>()
  #pendingInteractions = new Map<string, WebAgentInteraction>()
  #pendingPrompts = new Map<string, PendingBrowserPrompt>()
  #connectionWaiters = new Set<{
    resolve: (socket: Socket) => void
    reject: (error: Error) => void
  }>()
  #launchAttempt: Promise<void> | null = null
  #browserLaunched = false
  #browserProcess: ChildProcess | null = null
  #nativeMessagingConnected = false
  #authToken = ''
  #enabled = false
  #preferredBrowser: WebAgentBrowser = 'edge'
  #availableBrowsers: WebAgentBrowserAvailability = { edge: false, chrome: false }
  #status: WebAgentStatus = 'disconnected'

  constructor(
    private readonly extensionPath: string,
    private readonly onStatusChange: (status: WebAgentStatus) => void,
    private readonly onPrompt: (
      conversationId: string,
      interaction: WebAgentInteraction
    ) => void = () => {},
    private readonly onPromptClosed: (conversationId: string, promptId: string) => void = () => {}
  ) {}

  get status(): WebAgentStatus {
    return this.#status
  }

  getPendingInteraction(conversationId: string): WebAgentInteraction | null {
    return this.#pendingInteractions.get(conversationId) ?? null
  }

  getPendingInteractions(): Array<[string, WebAgentInteraction]> {
    return [...this.#pendingInteractions.entries()]
  }

  clearPendingInteraction(conversationId: string, expected: WebAgentInteraction | null): void {
    if (expected && this.#pendingInteractions.get(conversationId) === expected) {
      this.#pendingInteractions.delete(conversationId)
    }
  }

  async answerPrompt(promptId: string, answer: unknown): Promise<void> {
    const pending = this.#pendingPrompts.get(promptId)
    if (!pending || pending.socket !== this.#host || pending.socket.destroyed) {
      throw new Error('This browser prompt is no longer waiting for an answer.')
    }
    const isRecord = !!answer && typeof answer === 'object' && !Array.isArray(answer)
    const answerRecord = isRecord ? (answer as Record<string, unknown>) : null
    const valid =
      pending.kind === 'confirm'
        ? answer === 'approve' ||
          answer === 'decline' ||
          (answer === 'approve-remember' && pending.canRemember)
        : answerRecord?.outcome === 'cancel' ||
          (answerRecord?.outcome === 'continue' &&
            (answerRecord.data === undefined ||
              (typeof answerRecord.data === 'string' && answerRecord.data.length <= 2000)))
    if (!valid) throw new Error('The browser prompt answer is invalid.')

    await new Promise<void>((resolve, reject) => {
      try {
        pending.socket.write(
          `${JSON.stringify({
            type: 'native-message',
            message: { type: 'browser-prompt-answer', promptId, answer }
          })}\n`,
          (error) => {
            if (error) {
              reject(error)
              return
            }
            this.#closePrompt(promptId)
            resolve()
          }
        )
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async start(): Promise<void> {
    if (process.platform !== 'win32') {
      throw new Error(
        'The Jarvis Chrome Native Messaging host is currently supported on Windows only.'
      )
    }

    const helperDirectory = app.isPackaged
      ? join(process.resourcesPath, 'jarvis-native-host')
      : join(app.getAppPath(), 'build', 'jarvis-native-host')
    const currentBuild = JSON.parse(
      await readFile(join(helperDirectory, 'current.json'), 'utf8')
    ) as { file?: unknown }
    if (
      typeof currentBuild.file !== 'string' ||
      basename(currentBuild.file) !== currentBuild.file ||
      !/^jarvis-native-host-\d+-\d+\.exe$/.test(currentBuild.file)
    ) {
      throw new Error('The Jarvis Native Messaging helper build manifest is invalid.')
    }
    const hostExecutable = join(helperDirectory, currentBuild.file)
    if (!existsSync(hostExecutable)) {
      throw new Error(`Native Messaging host executable not found at ${hostExecutable}.`)
    }

    const authToken = randomBytes(32).toString('hex')
    await mkdir(app.getPath('userData'), { recursive: true })
    this.#availableBrowsers = this.#detectBrowsers()
    this.#preferredBrowser = await this.#loadPreferredBrowser()
    this.#enabled = await this.#loadEnabled()

    this.#server = createServer((socket) => this.#attachHost(socket))
    await new Promise<void>((resolve, reject) => {
      this.#server?.once('error', reject)
      this.#server?.listen({ host: '127.0.0.1', port: 0, exclusive: true }, resolve)
    })
    const address = this.#server.address()
    if (!address || typeof address === 'string') {
      this.#server.close()
      this.#server = null
      throw new Error('The Jarvis Web Agent could not open its local connection.')
    }

    const manifestPath = join(app.getPath('userData'), 'native-host-manifest.json')
    await writeFile(
      manifestPath,
      JSON.stringify({
        name: HOST_NAME,
        description: 'Jarvis Web Agent Native Messaging host',
        path: hostExecutable,
        type: 'stdio',
        allowed_origins: [`chrome-extension://${EXTENSION_ID}/`]
      }),
      'utf8'
    )
    this.#authToken = authToken
    try {
      for (const registryPath of Object.values(BROWSER_REGISTRY_PATH)) {
        await execFileAsync('reg.exe', [
          'add',
          registryPath,
          '/ve',
          '/t',
          'REG_SZ',
          '/d',
          manifestPath,
          '/f'
        ])
        await execFileAsync('reg.exe', [
          'add',
          registryPath,
          '/v',
          'JarvisToken',
          '/t',
          'REG_SZ',
          '/d',
          authToken,
          '/f'
        ])
        await execFileAsync('reg.exe', [
          'add',
          registryPath,
          '/v',
          'JarvisPort',
          '/t',
          'REG_DWORD',
          '/d',
          String(address.port),
          '/f'
        ])
      }
    } catch (error) {
      this.#server.close()
      this.#server = null
      throw error
    }
    console.info('[web-agent] Native Messaging host registered for Edge and Chrome.')
  }

  getBrowserSettings(): WebAgentBrowserSettings {
    return {
      available: { ...this.#availableBrowsers },
      preferred: this.#preferredBrowser
    }
  }

  isEnabled(): boolean {
    return this.#enabled
  }

  async setPreferredBrowser(browser: WebAgentBrowser): Promise<WebAgentBrowserSettings> {
    if (!this.#availableBrowsers[browser]) {
      throw new Error(`Microsoft ${browser === 'edge' ? 'Edge' : 'Chrome'} is not installed.`)
    }
    this.#preferredBrowser = browser
    await writeFile(
      join(app.getPath('userData'), BROWSER_SETTINGS_FILE),
      JSON.stringify({ preferred: browser, enabled: this.#enabled }),
      'utf8'
    )
    return this.getBrowserSettings()
  }

  async switchBrowser(browser: WebAgentBrowser): Promise<WebAgentBrowserSettings> {
    if (!this.#availableBrowsers[browser]) {
      throw new Error(`Microsoft ${browser === 'edge' ? 'Edge' : 'Chrome'} is not installed.`)
    }
    if (browser === this.#preferredBrowser) return this.getBrowserSettings()

    const wasEnabled = this.#enabled
    this.#host?.destroy()
    this.#host = null
    for (const socket of this.#pendingHostSockets) socket.destroy()
    this.#pendingHostSockets.clear()
    this.#buffers.clear()
    this.#nativeMessagingConnected = false
    this.#browserLaunched = false
    this.#preferredBrowser = browser
    await writeFile(
      join(app.getPath('userData'), BROWSER_SETTINGS_FILE),
      JSON.stringify({ preferred: browser, enabled: wasEnabled }),
      'utf8'
    )
    if (wasEnabled) {
      await this.#stopBrowserProcess()
      await this.#ensureBrowserLaunched(browser)
    }
    return this.getBrowserSettings()
  }

  async enable(browser: WebAgentBrowser): Promise<WebAgentStatus> {
    await this.setPreferredBrowser(browser)
    await this.#ensureBrowserLaunched(browser)
    this.#enabled = true
    await writeFile(
      join(app.getPath('userData'), BROWSER_SETTINGS_FILE),
      JSON.stringify({ preferred: browser, enabled: true }),
      'utf8'
    )
    try {
      await this.#waitForNativeMessagingConnection()
    } catch (error) {
      this.#setStatus('disconnected')
      throw error
    }
    return this.#status
  }

  async connectIfEnabled(): Promise<boolean> {
    if (!this.#enabled) return false
    await this.#connectToWebAgent(this.#preferredBrowser)
    return true
  }

  async openExtensionsPage(browser: WebAgentBrowser): Promise<void> {
    const executable = this.#browserExecutable(browser)
    if (!executable) {
      throw new Error(`Microsoft ${browser === 'edge' ? 'Edge' : 'Chrome'} is not installed.`)
    }
    const extensionUrl = browser === 'edge' ? 'edge://extensions' : 'chrome://extensions'
    const child = spawn(executable, ['--new-window', extensionUrl], {
      detached: true,
      stdio: 'ignore'
    })
    child.once('error', (error) => {
      console.error(`[web-agent] Could not open ${browser} extensions page.`, error)
    })
    child.unref()
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
  }

  async openBrowser(browser: WebAgentBrowser): Promise<void> {
    const executable = this.#browserExecutable(browser)
    if (!executable) {
      throw new Error(`Microsoft ${browser === 'edge' ? 'Edge' : 'Chrome'} is not installed.`)
    }
    const child = spawn(executable, ['--new-window'], {
      detached: true,
      stdio: 'ignore'
    })
    child.once('error', (error) => {
      console.error(`[web-agent] Could not open ${browser}.`, error)
    })
    child.unref()
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
  }

  async executeBrowserAction(
    conversationId: string,
    action: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    options?: { quiet?: boolean; retryOnTimeout?: boolean }
  ): Promise<unknown> {
    if (!/^[a-f0-9-]{36}$/i.test(conversationId)) {
      throw new Error('The browser conversation id is invalid.')
    }
    if (!BROWSER_ACTIONS.has(action)) throw new Error(`Unsupported browser action: ${action}`)
    if (signal?.aborted) throw new Error('Task stopped by user')
    const socket = await this.#connectToWebAgent(this.#preferredBrowser, signal)
    if (signal?.aborted) throw new Error('Task stopped by user')
    const id = randomUUID()
    const timeoutMs =
      action === 'ask_user'
        ? BROWSER_PROMPT_TIMEOUT_MS
        : action === 'browser-context'
          ? BROWSER_CONTEXT_TIMEOUT_MS
          : action === 'navigate' || action === 'tabs' || action === 'click'
            ? SLOW_PAGE_ACTION_TIMEOUT_MS
            : action === 'snapshot'
              ? 10_000
              : BROWSER_ACTION_TIMEOUT_MS

    return new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const pending = this.#pending.get(id)
        if (!pending) return
        this.#pending.delete(id)
        this.#closePromptsForAction(id)
        this.#updateTaskStatus()
        if (!socket.destroyed) {
          socket.write(
            `${JSON.stringify({
              type: 'native-message',
              message: { type: 'browser-stop', conversationId }
            })}\n`
          )
        }
        const timeoutError = new Error(
          `The browser ${action} action timed out after ${timeoutMs / 1000} seconds.`
        )
        if (options?.retryOnTimeout) {
          setTimeout(() => {
            void this.executeBrowserAction(conversationId, action, args, signal, {
              ...options,
              retryOnTimeout: false
            }).then(resolve, reject)
          }, 250)
          return
        }
        pending.reject(timeoutError)
      }, timeoutMs)
      this.#pending.set(id, { conversationId, resolve, reject, timeout })
      if (!options?.quiet) this.#setStatus('working')
      const payload = `${JSON.stringify({
        type: 'native-message',
        message: { type: 'browser-action', id, conversationId, action, args }
      })}\n`
      socket.write(payload, (error) => {
        if (!error) return
        const pending = this.#pending.get(id)
        if (!pending) return
        this.#pending.delete(id)
        clearTimeout(pending.timeout)
        this.#closePromptsForAction(id)
        this.#updateTaskStatus()
        pending.reject(error)
      })
    })
  }

  async continueHumanInteraction(
    conversationId: string,
    action: 'submit' | 'done',
    values: WebAgentInputValue[] = [],
    signal?: AbortSignal
  ): Promise<unknown> {
    if (signal?.aborted) throw new Error('Task stopped by user')
    const interaction = this.#pendingInteractions.get(conversationId)
    if (!interaction) throw new Error('There is no pending browser step to continue.')

    let result: unknown
    if (action === 'submit') {
      if (interaction.type !== 'user_input_required') {
        throw new Error('This browser step needs to be completed manually in the browser.')
      }
      const byRef = new Map(interaction.fields.map((field) => [field.target.ref, field] as const))
      const seen = new Set<string>()
      for (const value of values) {
        const ref = value.target.ref
        if (
          !ref ||
          !byRef.has(ref) ||
          seen.has(ref) ||
          typeof value.value !== 'string' ||
          value.value.length > 2000
        ) {
          throw new Error('The submitted fields do not match the pending browser request.')
        }
        seen.add(ref)
      }
      if (
        interaction.fields.some((field) => field.required !== false && !seen.has(field.target.ref))
      ) {
        throw new Error('Complete all required fields before submitting.')
      }
      result = await this.executeBrowserAction(
        conversationId,
        'human-input',
        {
          fields: values.map((value) => ({ target: value.target, value: value.value }))
        },
        signal
      )
    } else {
      result = await this.executeBrowserAction(conversationId, 'resume', {}, signal)
    }

    if (this.#pendingInteractions.get(conversationId) === result) return result
    if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true) {
      const message =
        result && typeof result === 'object' && 'text' in result && typeof result.text === 'string'
          ? result.text
          : 'The browser could not complete that step.'
      throw new Error(message)
    }
    return result
  }

  stopConversation(conversationId: string): void {
    if (!/^[a-f0-9-]{36}$/i.test(conversationId)) {
      throw new Error('The browser conversation id is invalid.')
    }

    const socket = this.#host
    if (socket && !socket.destroyed) {
      socket.write(
        `${JSON.stringify({
          type: 'native-message',
          message: { type: 'browser-stop', conversationId }
        })}\n`
      )
    }

    this.#pendingInteractions.delete(conversationId)
    for (const [promptId, prompt] of this.#pendingPrompts) {
      if (prompt.conversationId === conversationId) this.#closePrompt(promptId)
    }
    for (const [id, pending] of this.#pending) {
      if (pending.conversationId !== conversationId) continue
      this.#pending.delete(id)
      clearTimeout(pending.timeout)
      pending.reject(new Error('Task stopped by user'))
    }
    this.#updateTaskStatus()
  }

  stop(): void {
    for (const socket of this.#pendingHostSockets) socket.destroy()
    this.#pendingHostSockets.clear()
    this.#buffers.clear()
    void this.#stopBrowserProcess()
    this.#host?.destroy()
    this.#host = null
    this.#nativeMessagingConnected = false
    this.#server?.close()
    this.#server = null
    this.#setStatus('disconnected')
    this.#rejectConnectionWaiters(
      new Error('Jarvis is shutting down before the Web Agent connected.')
    )
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timeout)
      pending.reject(new Error('Jarvis is shutting down before the browser action completed.'))
      this.#pending.delete(id)
    }
    this.#pendingInteractions.clear()
    for (const promptId of this.#pendingPrompts.keys()) this.#closePrompt(promptId)
  }

  async #ensureBrowserLaunched(browser: WebAgentBrowser): Promise<void> {
    if (this.#nativeMessagingConnected && this.#host && !this.#host.destroyed) return
    if (this.#host && !this.#host.destroyed) return
    if (this.#browserLaunched) return
    if (this.#launchAttempt) return this.#launchAttempt

    const attempt = this.#launchBrowser(browser)
    this.#launchAttempt = attempt
    const clearAttempt = (): void => {
      if (this.#launchAttempt === attempt) this.#launchAttempt = null
    }
    void attempt.then(clearAttempt, clearAttempt)
    return attempt
  }

  async #connectToWebAgent(browser: WebAgentBrowser, signal?: AbortSignal): Promise<Socket> {
    try {
      await this.#ensureBrowserLaunched(browser)
      if (signal?.aborted) throw new Error('Task stopped by user')
      return await this.#waitForNativeMessagingConnection(signal)
    } catch (error) {
      if (signal?.aborted) throw new Error('Task stopped by user', { cause: error })
      console.error('[web-agent] Could not establish a Native Messaging connection.', error)
      throw new Error(WEB_AGENT_LOAD_ERROR, { cause: error })
    }
  }

  #waitForNativeMessagingConnection(signal?: AbortSignal): Promise<Socket> {
    if (signal?.aborted) return Promise.reject(new Error('Task stopped by user'))
    if (this.#nativeMessagingConnected && this.#host && !this.#host.destroyed) {
      return Promise.resolve(this.#host)
    }
    return new Promise<Socket>((resolve, reject) => {
      const waiterRef: {
        current?: {
          resolve: (socket: Socket) => void
          reject: (error: Error) => void
        }
      } = {}
      const abort = (): void => {
        const waiter = waiterRef.current
        if (waiter && this.#connectionWaiters.delete(waiter)) {
          clearTimeout(timeout)
          waiter.reject(new Error('Task stopped by user'))
        }
      }
      const waiter = {
        resolve: (socket: Socket): void => {
          signal?.removeEventListener('abort', abort)
          clearTimeout(timeout)
          resolve(socket)
        },
        reject: (error: Error): void => {
          signal?.removeEventListener('abort', abort)
          clearTimeout(timeout)
          reject(error)
        }
      }
      waiterRef.current = waiter
      this.#connectionWaiters.add(waiter)
      signal?.addEventListener('abort', abort, { once: true })
      const timeout = setTimeout(() => {
        if (this.#connectionWaiters.delete(waiter)) {
          waiter.reject(new Error('The browser extension did not connect to Jarvis in time.'))
        }
      }, BROWSER_CONNECT_TIMEOUT_MS)
    })
  }

  #detectBrowsers(): WebAgentBrowserAvailability {
    return {
      edge: Boolean(this.#browserExecutable('edge')),
      chrome: Boolean(this.#browserExecutable('chrome'))
    }
  }

  #browserExecutable(browser: WebAgentBrowser): string | null {
    const paths =
      browser === 'edge'
        ? [
            process.env['PROGRAMFILES(X86)'] &&
              join(
                process.env['PROGRAMFILES(X86)'],
                'Microsoft',
                'Edge',
                'Application',
                'msedge.exe'
              ),
            process.env['PROGRAMFILES'] &&
              join(process.env['PROGRAMFILES'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            process.env['LOCALAPPDATA'] &&
              join(process.env['LOCALAPPDATA'], 'Microsoft', 'Edge', 'Application', 'msedge.exe')
          ]
        : [
            process.env['PROGRAMFILES'] &&
              join(process.env['PROGRAMFILES'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
            process.env['PROGRAMFILES(X86)'] &&
              join(
                process.env['PROGRAMFILES(X86)'],
                'Google',
                'Chrome',
                'Application',
                'chrome.exe'
              ),
            process.env['LOCALAPPDATA'] &&
              join(process.env['LOCALAPPDATA'], 'Google', 'Chrome', 'Application', 'chrome.exe')
          ]
    return paths.find((path): path is string => !!path && existsSync(path)) ?? null
  }

  async #loadPreferredBrowser(): Promise<WebAgentBrowser> {
    try {
      const raw = await readFile(join(app.getPath('userData'), BROWSER_SETTINGS_FILE), 'utf8')
      const saved = (JSON.parse(raw) as { preferred?: unknown }).preferred
      if ((saved === 'edge' || saved === 'chrome') && this.#availableBrowsers[saved]) {
        return saved
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('[web-agent] Could not read the preferred browser setting.', error)
      }
    }
    return this.#availableBrowsers.edge ? 'edge' : 'chrome'
  }

  async #loadEnabled(): Promise<boolean> {
    try {
      const raw = await readFile(join(app.getPath('userData'), BROWSER_SETTINGS_FILE), 'utf8')
      const saved = JSON.parse(raw) as { enabled?: unknown; preferred?: unknown }
      return (
        saved.enabled === true ||
        (saved.enabled === undefined &&
          (saved.preferred === 'edge' || saved.preferred === 'chrome'))
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('[web-agent] Could not read the enabled browser setting.', error)
      }
      return false
    }
  }

  async #launchBrowser(browser: WebAgentBrowser): Promise<void> {
    const extensionPath = resolve(this.extensionPath)
    if (!existsSync(join(extensionPath, 'manifest.json'))) {
      throw new Error(
        `Jarvis Web Agent extension build not found at ${extensionPath}. Build the extension first.`
      )
    }
    const executable = this.#browserExecutable(browser)
    if (!executable) {
      throw new Error(`Microsoft ${browser === 'edge' ? 'Edge' : 'Chrome'} is not installed.`)
    }

    this.#setStatus('connecting')
    const args = ['--new-window']
    try {
      const child = spawn(executable, args, { detached: true, stdio: 'ignore' })
      this.#browserProcess = child
      this.#browserLaunched = true
      child.once('close', () => {
        if (this.#browserProcess === child) this.#browserProcess = null
        this.#browserLaunched = false
        if (this.#nativeMessagingConnected || this.#host) return
        this.#setStatus('disconnected')
      })
      child.unref()
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
    } catch (error) {
      this.#browserLaunched = false
      if (!this.#nativeMessagingConnected && !this.#host) this.#setStatus('disconnected')
      throw error
    }
  }

  async #stopBrowserProcess(): Promise<void> {
    const child = this.#browserProcess
    if (!child || child.killed) return
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 5_000)
      child.once('close', () => {
        clearTimeout(timeout)
        resolve()
      })
      child.kill()
    })
    if (this.#browserProcess === child) this.#browserProcess = null
    this.#browserLaunched = false
  }

  #attachHost(socket: Socket): void {
    this.#pendingHostSockets.add(socket)
    this.#buffers.set(socket, '')

    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      let buffer = (this.#buffers.get(socket) ?? '') + chunk
      for (;;) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (line) void this.#handleLine(socket, line)
      }
      this.#buffers.set(socket, buffer)
    })
    socket.on('close', () => {
      this.#pendingHostSockets.delete(socket)
      this.#authenticatedHostSockets.delete(socket)
      this.#buffers.delete(socket)
      if (this.#host !== socket) return
      this.#host = null
      this.#nativeMessagingConnected = false
      this.#setStatus('disconnected')
      const error = new Error(
        'The Jarvis Web Agent disconnected. Enable or load the extension in Chrome and retry.'
      )
      this.#rejectConnectionWaiters(error)
      this.#rejectPendingActions(error)
    })
    socket.on('error', (error) => console.error('Jarvis native host connection failed.', error))
  }

  async #handleLine(socket: Socket, line: string): Promise<void> {
    let envelope: { type?: string; token?: string; message?: NativeMessage }
    try {
      envelope = JSON.parse(line) as typeof envelope
    } catch (error) {
      console.error('Jarvis native host sent invalid JSON.', error)
      return
    }
    if (envelope.type === 'host-auth') {
      const providedToken = envelope.token
      const expected = Buffer.from(this.#authToken, 'hex')
      const provided = typeof providedToken === 'string' && /^[a-f0-9]{64}$/i.test(providedToken)
        ? Buffer.from(providedToken, 'hex')
        : Buffer.alloc(0)
      if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        console.error('[web-agent] Rejected a native host with an invalid connection token.')
        socket.destroy()
        return
      }
      this.#authenticatedHostSockets.add(socket)
      return
    }
    if (!this.#authenticatedHostSockets.has(socket)) {
      console.error('[web-agent] Rejected a native host before connection authentication.')
      socket.destroy()
      return
    }
    if (envelope.type === 'host-connected') {
      console.info('[web-agent] Native Messaging host process connected.')
      console.info('[web-agent] Requesting extension handshake.')
      socket.write(
        `${JSON.stringify({
          type: 'native-message',
          message: { type: 'request-extension-connected' }
        })}\n`
      )
      return
    }
    const message = envelope.message
    if (envelope.type !== 'extension-message' || !message) return

    if (message.type === 'extension-connected') {
      console.info(`[web-agent] Extension handshake received from ${String(message.browser)}.`)
      if (message.browser !== undefined && message.browser !== this.#preferredBrowser) {
        this.#pendingHostSockets.delete(socket)
        socket.destroy()
        return
      }
      if (this.#host && this.#host !== socket) {
        this.#host.destroy()
        this.#rejectPendingActions(new Error('The native messaging connection was replaced.'))
      }
      this.#pendingHostSockets.delete(socket)
      this.#host = socket
      this.#nativeMessagingConnected = false
      this.#setStatus('connecting')
      if (!this.#nativeMessagingConnected) {
        this.#nativeMessagingConnected = true
        console.info('[web-agent] Extension handshake received.')
        this.#updateTaskStatus()
        for (const waiter of this.#connectionWaiters) waiter.resolve(socket)
        this.#connectionWaiters.clear()
      }
      return
    }
    if (socket !== this.#host) return

    if (message.type === 'status') {
      if (message.status === 'reconnecting' && !this.#nativeMessagingConnected) {
        this.#setStatus('reconnecting')
      } else if (message.status === 'connected' && this.#nativeMessagingConnected) {
        this.#updateTaskStatus()
      }
      return
    }

    if (message.type === 'ping') {
      socket.write(
        `${JSON.stringify({
          type: 'native-message',
          message: { type: 'pong' }
        })}\n`
      )
      return
    }

    if (
      message.type === 'user_prompt_required' &&
      typeof message.id === 'string' &&
      typeof message.promptId === 'string' &&
      /^[a-f0-9-]{36}$/i.test(message.promptId)
    ) {
      const pending = this.#pending.get(message.id)
      if (!pending || message.conversationId !== pending.conversationId) return
      const interaction = this.#readPrompt(message)
      if (!interaction) {
        this.#pending.delete(message.id)
        clearTimeout(pending.timeout)
        pending.reject(new Error('The extension returned an invalid browser prompt.'))
        this.#updateTaskStatus()
        return
      }
      if (interaction.type !== 'approval_required' && interaction.type !== 'ask_user_required') {
        this.#pending.delete(message.id)
        clearTimeout(pending.timeout)
        pending.reject(new Error('The extension returned an unsupported browser prompt.'))
        this.#updateTaskStatus()
        return
      }
      const kind = interaction.type === 'approval_required' ? 'confirm' : interaction.kind
      this.#pendingPrompts.set(interaction.promptId, {
        actionId: message.id,
        conversationId: pending.conversationId,
        kind,
        canRemember: interaction.type === 'approval_required' && interaction.canRemember === true,
        socket
      })
      this.onPrompt(pending.conversationId, interaction)
      return
    }

    if (message.type === 'choice_required' && typeof message.id === 'string') {
      const pending = this.#pending.get(message.id)
      if (!pending) return
      if (
        !Array.isArray(message.options) ||
        message.options.length === 0 ||
        message.options.length > 12 ||
        !message.options.every(
          (option) => typeof option === 'string' && option.trim().length > 0 && option.length <= 120
        ) ||
        typeof message.message !== 'string'
      ) {
        this.#pending.delete(message.id)
        clearTimeout(pending.timeout)
        pending.reject(new Error('The extension returned an invalid choice request.'))
        this.#updateTaskStatus()
        return
      }
      this.#pending.delete(message.id)
      clearTimeout(pending.timeout)
      this.#pendingInteractions.set(pending.conversationId, {
        type: 'choice_required',
        options: message.options.map((option) => option.trim()),
        message: message.message.trim().slice(0, 2000),
        url: typeof message.url === 'string' ? message.url : ''
      })
      pending.resolve(this.#pendingInteractions.get(pending.conversationId))
      this.#updateTaskStatus()
      return
    }

    if (
      (message.type === 'user_input_required' || message.type === 'manual_action_required') &&
      typeof message.id === 'string'
    ) {
      const pending = this.#pending.get(message.id)
      if (!pending) return
      let interaction: WebAgentInteraction
      try {
        interaction =
          message.type === 'user_input_required'
            ? {
                type: 'user_input_required',
                fields: this.#readInputFields(message.fields),
                url: typeof message.url === 'string' ? message.url : '',
                ...(typeof message.message === 'string' && message.message.trim()
                  ? { message: message.message.trim().slice(0, 240) }
                  : {})
              }
            : {
                type: 'manual_action_required',
                reason:
                  typeof message.reason === 'string' && message.reason.trim()
                    ? message.reason.trim().slice(0, 240)
                    : 'A manual browser step is required.',
                url: typeof message.url === 'string' ? message.url : ''
              }
      } catch (error) {
        this.#pending.delete(message.id)
        clearTimeout(pending.timeout)
        pending.reject(error instanceof Error ? error : new Error(String(error)))
        this.#updateTaskStatus()
        return
      }

      this.#pending.delete(message.id)
      clearTimeout(pending.timeout)
      this.#pendingInteractions.set(pending.conversationId, interaction)
      pending.resolve(interaction)
      this.#updateTaskStatus()
      return
    }

    if (message.type === 'page_snapshot') {
      console.info('[web-agent] Extension reported a fresh page snapshot.')
      return
    }

    if (
      (message.type === 'action_result' || message.type === 'browser-action-result') &&
      typeof message.id === 'string'
    ) {
      this.#closePromptsForAction(message.id)
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      clearTimeout(pending.timeout)
      if (typeof message.error === 'string') pending.reject(new Error(message.error))
      else if (message.result && typeof message.result === 'object') pending.resolve(message.result)
      else pending.reject(new Error('The extension returned an invalid browser action result.'))
      this.#updateTaskStatus()
    }
  }

  #readPrompt(message: NativeMessage): WebAgentInteraction | null {
    if (typeof message.promptId !== 'string') return null
    const url = typeof message.url === 'string' ? message.url.slice(0, 2048) : ''
    if (message.kind === 'confirm') {
      if (
        typeof message.category !== 'string' ||
        typeof message.action !== 'string' ||
        typeof message.target !== 'string' ||
        typeof message.reason !== 'string' ||
        ('canRemember' in message && typeof message.canRemember !== 'boolean')
      ) {
        return null
      }
      const category = message.category.slice(0, 40)
      const site = typeof message.site === 'string' ? message.site.slice(0, 200) : ''
      // Older extension builds omit canRemember; submit cards on a named site were rememberable by default.
      const canRemember =
        message.canRemember === true ||
        (!('canRemember' in message) && category === 'submit' && site.length > 0)
      return {
        type: 'approval_required',
        promptId: message.promptId,
        category,
        action: message.action.slice(0, 80),
        target: message.target.slice(0, 240),
        reason: message.reason.slice(0, 240),
        site,
        url,
        canRemember
      }
    }
    if (
      (message.kind === 'input' || message.kind === 'takeover') &&
      typeof message.message === 'string' &&
      message.message.trim()
    ) {
      return {
        type: 'ask_user_required',
        promptId: message.promptId,
        kind: message.kind,
        message: message.message.trim().slice(0, 2000),
        url
      }
    }
    return null
  }

  #closePrompt(promptId: string): void {
    const prompt = this.#pendingPrompts.get(promptId)
    if (!prompt) return
    this.#pendingPrompts.delete(promptId)
    this.onPromptClosed(prompt.conversationId, promptId)
  }

  #closePromptsForAction(actionId: string): void {
    for (const [promptId, prompt] of this.#pendingPrompts) {
      if (prompt.actionId === actionId) this.#closePrompt(promptId)
    }
  }

  #readInputFields(value: unknown): WebAgentInputField[] {
    if (!Array.isArray(value) || value.length === 0 || value.length > 12) {
      throw new Error('The extension returned an invalid user-input request.')
    }
    return value.map((field) => {
      if (
        !field ||
        typeof field !== 'object' ||
        !('key' in field) ||
        !('label' in field) ||
        !('type' in field) ||
        !('target' in field) ||
        typeof field.key !== 'string' ||
        typeof field.label !== 'string' ||
        (field.type !== 'text' &&
          field.type !== 'email' &&
          field.type !== 'tel' &&
          field.type !== 'password' &&
          field.type !== 'otp') ||
        !field.target ||
        typeof field.target !== 'object' ||
        Array.isArray(field.target)
      ) {
        throw new Error('The extension returned an invalid user-input field.')
      }
      const target = field.target as WebAgentInputField['target']
      if (typeof target.ref !== 'string' || !target.ref || target.ref.length > 64) {
        throw new Error('The extension returned a field without a current browser ref.')
      }
      return {
        key: field.key.slice(0, 80),
        label: field.label.slice(0, 120),
        type: field.type,
        target,
        required: !('required' in field) || field.required !== false
      }
    })
  }

  #updateTaskStatus(): void {
    this.#setStatus(
      this.#pending.size > 0
        ? 'working'
        : this.#nativeMessagingConnected
          ? 'connected'
          : this.#host
            ? 'connecting'
            : 'disconnected'
    )
  }

  #rejectConnectionWaiters(error: Error): void {
    for (const waiter of this.#connectionWaiters) waiter.reject(error)
    this.#connectionWaiters.clear()
  }

  #rejectPendingActions(error: Error): void {
    for (const [id, pending] of this.#pending) {
      this.#closePromptsForAction(id)
      clearTimeout(pending.timeout)
      pending.reject(error)
      this.#pending.delete(id)
    }
  }

  #setStatus(status: WebAgentStatus): void {
    if (this.#status === status) return
    this.#status = status
    this.onStatusChange(status)
    console.info(`[web-agent] Status: ${status}`)
  }
}
