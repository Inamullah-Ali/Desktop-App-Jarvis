import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { app } from 'electron'
import { detectWebsitePageError } from './webAutomationData'

const execFileAsync = promisify(execFile)
const DEFAULT_PROFILE = 'jarvice'
const MAX_OUTPUT_BYTES = 2_000_000
const REF_NOT_FOUND_PATTERN =
  /(?:(?:@ref|ref|element|node).{0,80}(?:not found|no longer exists|does not exist)|(?:not found|no longer exists).{0,80}(?:@ref|ref|element|node)|no (?:element|node) found)/i

type BrowserEngine = 'chrome' | 'edge'
type CommandResult = { stdout: string; stderr: string }

const snapshots = new Map<string, string>()
let nodeVersionCheck: Promise<void> | null = null
let commandQueue: Promise<void> = Promise.resolve()

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getErrorOutput(error: unknown): string {
  if (!isRecord(error)) return error instanceof Error ? error.message : String(error)
  const stdout = typeof error.stdout === 'string' ? error.stdout.trim() : ''
  const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : ''
  const message = error instanceof Error ? error.message : ''
  return [stdout, stderr, message].filter(Boolean).join('\n')
}

function validateName(value: unknown, key: string, fallback?: string): string {
  const name = typeof value === 'string' && value.trim() ? value.trim() : fallback
  if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name)) {
    throw new Error(`${key} must start with a letter or number and contain only letters, numbers, underscores, or hyphens.`)
  }
  return name
}

function validateUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('url must be a non-empty HTTP(S) URL.')
  }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('url must be a valid absolute HTTP(S) URL.')
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    throw new Error('Only HTTP(S) URLs without embedded credentials can be opened.')
  }
  return url.toString()
}

function validateBrowser(value: unknown): BrowserEngine {
  if (value === undefined || value === 'chrome') return 'chrome'
  if (value === 'edge') return 'edge'
  throw new Error('browser must be chrome or edge.')
}

function chromuxEntrypoint(): string {
  const packagePath = path.join('node_modules', '@team-attention', 'chromux', 'chromux.mjs')
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', packagePath)
    : path.join(app.getAppPath(), packagePath)
}

function findEdgePath(): string {
  const candidates = [
    process.env.CHROMUX_EDGE_PATH?.trim() || '',
    process.env.PROGRAMFILES
      ? path.join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      : '',
    process.env['PROGRAMFILES(X86)']
      ? path.join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      : '',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      : '',
  ]
  const edgePath = candidates.find((candidate) => candidate && existsSync(candidate))
  if (!edgePath) throw new Error('Microsoft Edge was not found in its standard Windows installation folders.')
  return edgePath
}

function findChromePath(configuredPath?: unknown): string {
  const candidates = [
    process.env.CHROMUX_CHROME_PATH?.trim() || '',
    process.env.PROGRAMFILES
      ? path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe')
      : '',
    process.env['PROGRAMFILES(X86)']
      ? path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe')
      : '',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
      : '',
    typeof configuredPath === 'string' ? configuredPath : '',
  ]
  const chromePath = candidates.find((candidate) => candidate && existsSync(candidate))
  if (!chromePath) throw new Error('Google Chrome was not found in its standard Windows installation folders.')
  return chromePath
}

function profileForBrowser(profile: string, browser: BrowserEngine): string {
  return browser === 'edge' ? `edge-${profile}` : profile
}

function profileEnvironment(profile: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    CHROMUX_PROFILE: profile,
    CHROMUX_LAUNCH_MODE: 'headed',
  }
}

async function ensureNode22(): Promise<void> {
  if (!nodeVersionCheck) {
    nodeVersionCheck = (async () => {
      const executable = process.env.CHROMUX_NODE_PATH?.trim() || 'node'
      let output: string
      try {
        const result = await execFileAsync(executable, ['--version'], {
          timeout: 5_000,
          windowsHide: true,
          encoding: 'utf8',
        })
        output = result.stdout.trim()
      } catch (error) {
        throw new Error(
          `Chromux requires Node.js 22 or newer on PATH (or set CHROMUX_NODE_PATH). ${getErrorOutput(error)}`,
        )
      }

      const match = output.match(/^v?(\d+)\./)
      if (!match || Number(match[1]) < 22) {
        throw new Error(`Chromux requires Node.js 22 or newer; found "${output || 'unknown version'}".`)
      }
    })()
  }
  return nodeVersionCheck
}

async function runChromux(
  profile: string,
  browser: BrowserEngine,
  args: string[],
): Promise<CommandResult> {
  await ensureNode22()
  const previousCommand = commandQueue
  let releaseCommand: (() => void) | undefined
  commandQueue = new Promise<void>((resolve) => { releaseCommand = resolve })
  await previousCommand

  const configPath = path.join(os.homedir(), '.chromux', 'config.json')
  const configDirectory = path.dirname(configPath)
  let previousConfig: Buffer | null = null
  let writtenConfig: string | null = null
  try {
    let config: Record<string, unknown> = {}
    if (existsSync(configPath)) {
      previousConfig = readFileSync(configPath)
      let parsed: unknown
      try {
        parsed = JSON.parse(previousConfig.toString('utf8'))
      } catch {
        throw new Error(`Chromux config is not valid JSON: ${configPath}`)
      }
      if (!isRecord(parsed)) throw new Error(`Chromux config must contain a JSON object: ${configPath}`)
      config = parsed
    }

    const browserPath = browser === 'edge'
      ? findEdgePath()
      : findChromePath(config.chromePath)
    if (config.chromePath !== browserPath) {
      config = { ...config, chromePath: browserPath }
      writtenConfig = JSON.stringify(config, null, 2) + '\n'
      mkdirSync(configDirectory, { recursive: true })
      writeFileSync(configPath, writtenConfig, 'utf8')
    }

    const result = await execFileAsync(
      process.env.CHROMUX_NODE_PATH?.trim() || 'node',
      [chromuxEntrypoint(), ...args],
      {
        env: profileEnvironment(profileForBrowser(profile, browser)),
        timeout: 90_000,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        encoding: 'utf8',
      },
    )
    return { stdout: result.stdout.trim(), stderr: result.stderr.trim() }
  } catch (error) {
    throw new Error(getErrorOutput(error) || 'Chromux command failed without diagnostic output.')
  } finally {
    if (writtenConfig !== null) {
      const currentConfig = existsSync(configPath) ? readFileSync(configPath, 'utf8') : null
      if (currentConfig === writtenConfig) {
        if (previousConfig) writeFileSync(configPath, previousConfig)
        else unlinkSync(configPath)
      } else {
        console.warn('[Chromux] Config changed during a browser command; leaving the newer config untouched.')
      }
    }
    releaseCommand?.()
  }
}

function sessionKey(profile: string, session: string): string {
  return `${profile}:${session}`
}

function refLine(snapshot: string, ref: string): string | null {
  const number = ref.slice(1)
  return snapshot.split(/\r?\n/).find((line) => new RegExp(`^\\s*@${number}\\b`).test(line))?.trim() ?? null
}

function saveSnapshot(profile: string, session: string, snapshot: string): void {
  const key = sessionKey(profile, session)
  snapshots.delete(key)
  snapshots.set(key, snapshot)
  while (snapshots.size > 100) {
    const oldestKey = snapshots.keys().next().value
    if (typeof oldestKey !== 'string') break
    snapshots.delete(oldestKey)
  }
}

function formatSnapshot(snapshot: string): string {
  const pageError = detectWebsitePageError('Chromux snapshot', snapshot)
  if (pageError) {
    return JSON.stringify({
      status: 'page_error',
      error: pageError,
      message: 'The page is showing an error or security block. Stop and report it; do not retry or bypass it.',
      snapshot,
    })
  }
  return snapshot
}

async function readSnapshot(profile: string, browser: BrowserEngine, session: string): Promise<string> {
  const { stdout, stderr } = await runChromux(profile, browser, ['snapshot', session])
  const snapshot = stdout || stderr
  if (!snapshot) throw new Error('Chromux snapshot returned no accessibility tree.')
  saveSnapshot(profile, session, snapshot)
  return formatSnapshot(snapshot)
}

function isPageErrorResult(result: string): boolean {
  try {
    const parsed: unknown = JSON.parse(result)
    return isRecord(parsed) && parsed.status === 'page_error'
  } catch {
    return false
  }
}

function validateRef(value: unknown): string {
  if (typeof value !== 'string' || !/^@[1-9]\d{0,5}$/.test(value.trim())) {
    throw new Error('ref must be an @ref number from the latest Chromux snapshot, such as @3.')
  }
  return value.trim()
}

function validateText(value: unknown): string {
  if (typeof value !== 'string' || value.length > 10_000) {
    throw new Error('text must be a string no longer than 10,000 characters.')
  }
  return value
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function performRefAction(
  profile: string,
  browser: BrowserEngine,
  session: string,
  ref: string,
  command: (ref: string) => string[],
): Promise<string> {
  const key = sessionKey(profile, session)
  const originalSnapshot = snapshots.get(key)
  if (!originalSnapshot) {
    throw new Error('Take a fresh Chromux snapshot before using an @ref.')
  }
  if (isPageErrorResult(formatSnapshot(originalSnapshot))) {
    return JSON.stringify({
      status: 'page_error',
      message: 'A page error or security block is visible. Stop and report it.',
      snapshot: formatSnapshot(originalSnapshot),
    })
  }
  let expectedLine = refLine(originalSnapshot, ref)
  const maxResnapshots = 3
  if (!expectedLine) {
    let latestSnapshot = originalSnapshot
    for (let retry = 0; retry < maxResnapshots && !expectedLine; retry++) {
      await wait(2_000)
      latestSnapshot = await readSnapshot(profile, browser, session)
      if (isPageErrorResult(latestSnapshot)) {
        return JSON.stringify({
          status: 'page_error',
          message: 'A page error or security block appeared. Stop and report it.',
          snapshot: latestSnapshot,
        })
      }
      expectedLine = refLine(latestSnapshot, ref)
    }
    if (!expectedLine) {
      return JSON.stringify({
        status: 'target_not_found',
        message: `${ref} was not present after ${maxResnapshots} snapshots. Use the latest snapshot to choose a current ref.`,
        snapshot: latestSnapshot,
      })
    }
  }

  for (let retry = 0; ; retry++) {
    let result: CommandResult
    try {
      result = await runChromux(profile, browser, command(ref))
    } catch (error) {
      const message = getErrorOutput(error)
      if (!REF_NOT_FOUND_PATTERN.test(message)) throw error

      if (retry >= maxResnapshots) {
        const snapshot = await readSnapshot(profile, browser, session)
        return JSON.stringify({
          status: isPageErrorResult(snapshot) ? 'page_error' : 'target_not_found',
          message: isPageErrorResult(snapshot)
            ? 'A page error or security block appeared. Stop and report it.'
            : `Chromux could not find ${ref} after ${maxResnapshots} retries. Use the latest snapshot to choose a current ref.`,
          snapshot,
        })
      }

      await wait(2_000)
      const freshSnapshot = await readSnapshot(profile, browser, session)
      if (isPageErrorResult(freshSnapshot)) {
        return JSON.stringify({
          status: 'page_error',
          message: 'A page error or security block appeared. Stop and report it.',
          snapshot: freshSnapshot,
        })
      }
      const freshLine = refLine(freshSnapshot, ref)
      if (!expectedLine || !freshLine || freshLine !== expectedLine) {
        return JSON.stringify({
          status: isPageErrorResult(freshSnapshot) ? 'page_error' : 'target_not_found',
          message: isPageErrorResult(freshSnapshot)
            ? 'A page error or security block appeared. Stop and report it.'
            : `The page changed and ${ref} no longer points to the same control. Use the fresh snapshot to choose a current ref.`,
          snapshot: freshSnapshot,
        })
      }
      continue
    }

    const snapshot = await readSnapshot(profile, browser, session)
    return JSON.stringify({
      status: isPageErrorResult(snapshot) ? 'page_error' : 'action_completed',
      result: result.stdout || result.stderr,
      snapshot,
    })
  }
}

export const CHROMUX_AUTOMATION_TOOL = {
  name: 'chromux_automation',
  description:
    'Automates Chrome or Edge in an isolated, persistent Chromux profile. Supports background tab open, accessibility snapshots, @ref clicks/fills, typing, closing, and listing sessions. Reuse a profile to retain its login state; each session is an isolated tab.',
  parameters: {
    type: 'OBJECT',
    properties: {
      action: {
        type: 'STRING',
        enum: ['open', 'snapshot', 'click', 'fill', 'type', 'close', 'list'],
        description: 'Chromux operation to perform.',
      },
      profile: {
        type: 'STRING',
        description: 'Persistent Chromux profile name; defaults to jarvice. Use the same profile to reuse its saved login state.',
      },
      browser: {
        type: 'STRING',
        enum: ['chrome', 'edge'],
        description: 'Browser engine to launch. Defaults to Chrome.',
      },
      session: {
        type: 'STRING',
        description: 'Isolated browser tab name, for example agent-daraz.',
      },
      url: { type: 'STRING', description: 'HTTP(S) URL required for open.' },
      ref: { type: 'STRING', description: 'Exact @ref from the latest snapshot, required for click or fill.' },
      text: { type: 'STRING', description: 'Text required for fill or type.' },
    },
    required: ['action'],
  },
}

export async function chromuxAutomation(args: Record<string, unknown>): Promise<string> {
  const action = args.action
  if (
    action !== 'open'
    && action !== 'snapshot'
    && action !== 'click'
    && action !== 'fill'
    && action !== 'type'
    && action !== 'close'
    && action !== 'list'
  ) {
    throw new Error('action must be open, snapshot, click, fill, type, close, or list.')
  }
  const profile = validateName(args.profile, 'profile', DEFAULT_PROFILE)
  const browser = validateBrowser(args.browser)

  if (action === 'list') {
    const { stdout, stderr } = await runChromux(profile, browser, ['list'])
    return stdout || stderr || 'Chromux has no open sessions for this profile.'
  }

  const session = validateName(args.session, 'session')
  if (action === 'open') {
    const url = validateUrl(args.url)
    const { stdout, stderr } = await runChromux(profile, browser, ['open', '--background', session, url])
    const snapshot = await readSnapshot(profile, browser, session)
    return JSON.stringify({
      status: isPageErrorResult(snapshot) ? 'page_error' : 'opened_in_background',
      message: 'Opened an isolated Chromux tab in the background.',
      result: stdout || stderr,
      snapshot,
    })
  }
  if (action === 'snapshot') return readSnapshot(profile, browser, session)
  if (action === 'close') {
    const { stdout, stderr } = await runChromux(profile, browser, ['close', session])
    snapshots.delete(sessionKey(profile, session))
    return stdout || stderr || `Closed Chromux session ${session}.`
  }
  if (action === 'click') {
    const ref = validateRef(args.ref)
    return performRefAction(profile, browser, session, ref, (targetRef) => ['click', session, targetRef])
  }
  if (action === 'fill') {
    const ref = validateRef(args.ref)
    const text = validateText(args.text)
    return performRefAction(profile, browser, session, ref, (targetRef) => ['fill', session, targetRef, text])
  }

  const text = validateText(args.text)
  const { stdout, stderr } = await runChromux(profile, browser, ['type', session, text])
  const snapshot = await readSnapshot(profile, browser, session)
  return JSON.stringify({
    status: isPageErrorResult(snapshot) ? 'page_error' : 'action_completed',
    result: stdout || stderr,
    snapshot,
  })
}

export async function openChromuxPage(url: string, session: string, profile = DEFAULT_PROFILE): Promise<string> {
  return chromuxAutomation({ action: 'open', url, session, profile })
}
