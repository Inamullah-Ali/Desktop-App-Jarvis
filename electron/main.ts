import { firestoreServerTimestamp, formatDateTime, nowDate, nowMillis } from '../lib/date'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  desktopCapturer,
  screen,
  shell,
  Menu,
  Tray,
  nativeImage,
  type WebContents,
} from 'electron'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { chatSession, executeToolWithProgress, type DesktopTaskProgress } from './core/chatSession'
import {
  agentManager,
  type AgentState,
  type AgentTaskCompletion,
} from './core/agentManager'
import { geminiAudioToTextStream } from './core/geminiAudio'
import {
  sendGeminiLiveMicrophoneAudio,
  sendGeminiLiveVisionFrame,
  resolveGeminiLiveVisionRequest,
  notifyGeminiLiveOfAgentCompletion,
  setGeminiLiveVisionPermission,
  startGeminiLiveVoiceChat,
  stopGeminiLiveVoiceChat,
} from './core/geminiLive'
import type { VoiceChatEvent } from './core/geminiLive'
import {
  sendOpenAILiveMicrophoneAudio,
  sendOpenAILiveVisionFrame,
  resolveOpenAILiveVisionRequest,
  setOpenAILiveVisionPermission,
  startOpenAILiveVoiceChat,
  stopOpenAILiveVoiceChat,
} from './core/openaiLive'
import { geminiTextToSpeech } from './core/tts'
import { startSystemMonitor } from './actions/systemMonitor'
import {
  getTtsInTextChat, saveTtsInTextChat,
  getCommandPrefix, saveCommandPrefix,
  getVoiceProfile, saveVoiceProfile,
  setConfigAccount,
  getConfigAccountUserId,
  addGeminiApiConfiguration,
  activateGeminiApiConfiguration,
  classifyGeminiApiError,
  getGeminiApiConfigurationKey,
  hasOpenAIApiKey,
  listGeminiApiConfigurations,
  removeGeminiApiConfiguration,
  sanitizeApiKeyText,
  updateGeminiApiConfiguration,
  updateGeminiApiConfigurationTest,
} from './core/configManager'
import { setRemoteControlUser, startRemoteServer } from './core/remoteServer'
import { saveDownloadHistory, loadDownloadHistory, setDownloadHistoryAccount } from './core/downloadHistory'
import {
  notifyDesktopDeviceStatus,
  sendTestPushNotification,
  setActiveNotificationUser,
} from './core/pushNotifications'
import dotenv from 'dotenv'
dotenv.config({ path: path.resolve(process.cwd(), '.env') })

// ── Core modules ──────────────────────────────────────────────────────────
import { geminiText, geminiJson, testGeminiApiKey, resetGeminiModelCooldowns, FAST } from './core/gemini'
import { callLlm, callLlmText, getLlmProvider } from './core/llmClient'
import {
  saveApiKeys, getOpenAIKey, saveOpenAIKey, getChatProvider, isConfigured,
  getAssistantName, getUserName, saveAssistantConfig,
  getVoice, saveVoice, AVAILABLE_VOICES,
} from './core/configManager'

// ── Memory module ─────────────────────────────────────────────────────────
import {
  loadMemory, updateMemory, remember, forget,
  searchMemory, allEntriesForUI,
  saveSessionSummary, popLastSession,
  formatMemoryForPrompt,
  exportMemoryBackup, importMemoryBackup, loadMemoryForSync,
  setMemoryAccount,
  mergeMemory,
} from './memory/memoryManager'
import { setReminderAccount } from './actions/reminder'
import { getSoxExecutablePath } from './core/pathManager'
import { stopTarsierMcp } from './actions/tarsier'
import { clearAiTerminal, getAiTerminalState, setAiTerminalVisible } from './core/aiTerminal'
import { executeCommand } from './core/commandRunner'
import { getAutoStartSettings, setAutoStartEnabled } from './core/autoStart'
import {
  resizeInteractiveTerminal,
  startInteractiveTerminal,
  stopInteractiveTerminal,
  writeInteractiveTerminal,
} from './core/interactiveTerminal'

import { arrayUnion, doc, setDoc, getDoc } from 'firebase/firestore'
import { db } from './core/firebase'
import { networkInterfaces } from 'node:os'

let heartbeatInterval: NodeJS.Timeout | null = null
let activeDesktopUserId: string | null = null
let accountRestoreVersion = 0
const remoteControlToken = randomBytes(32).toString('hex')
const pendingChatAcknowledgments = new Map<string, {
  senderId: number
  resolve: () => void
  timeout: NodeJS.Timeout
}>()
const selectedScreenSources = new Map<number, string>()
async function syncAccountMemoryToFirestore(userId: string): Promise<void> {
  const memory = loadMemoryForSync()
  await setDoc(doc(db, 'brains', userId), {
    memory,
    updatedAt: nowMillis(),
  }, { mergeFields: ['memory', 'updatedAt'] })
}

interface DesktopTaskLifecycle {
  reportProgress: (progress: DesktopTaskProgress) => Promise<void>
  finish: () => Promise<void>
}

function createDesktopTaskLifecycle(sender: WebContents): DesktopTaskLifecycle {
  let taskId = ''
  let taskStarted = false

  const reportProgress = async (progress: DesktopTaskProgress) => {
    if (!taskStarted) {
      taskId = randomUUID()
      taskStarted = true
      if (!sender.isDestroyed()) {
        sender.send('desktop-task:progress', {
          taskId,
          status: 'started',
          message: 'Desktop task shuru ho raha hai.',
        })
      }
    }

    if (!sender.isDestroyed()) sender.send('desktop-task:progress', { taskId, ...progress })
  }

  const finish = async () => {
    if (!taskStarted) return
    if (!sender.isDestroyed()) {
      sender.send('desktop-task:progress', {
        taskId,
        status: 'step',
        message: 'Desktop task mukammal.',
      })
    }
    taskStarted = false
    taskId = ''
  }

  return { reportProgress, finish }
}

async function withDesktopTaskLifecycle<T>(
  sender: WebContents,
  run: (reportProgress: (progress: DesktopTaskProgress) => void | Promise<void>) => Promise<T>,
): Promise<T> {
  const lifecycle = createDesktopTaskLifecycle(sender)
  try {
    return await run(lifecycle.reportProgress)
  } finally {
    await lifecycle.finish()
  }
}

function emitChatAcknowledgment(
  sender: WebContents,
  text: string,
  requiresPlayback: boolean,
): Promise<void> {
  const id = randomUUID()
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      pendingChatAcknowledgments.delete(id)
      console.warn('[Chat] Acknowledgment was not confirmed; continuing with the command')
      resolve()
    }, 15_000)
    pendingChatAcknowledgments.set(id, { senderId: sender.id, resolve, timeout })
    sender.send('chat:acknowledgment', { id, text, requiresPlayback })
  })
}
let setCurrentDeviceOffline: (() => Promise<void>) | null = null
let allowQuitAfterOfflineSync = false

app.on('before-quit', (event) => {
  stopGeminiLiveVoiceChat()
  stopTarsierMcp()
  stopInteractiveTerminal()
  if (allowQuitAfterOfflineSync || !setCurrentDeviceOffline) return

  event.preventDefault()
  const setOffline = setCurrentDeviceOffline
  void setOffline()
    .catch((error: unknown) => console.error('[Main] Could not sync offline status before quit:', error))
    .finally(() => {
      allowQuitAfterOfflineSync = true
      app.quit()
    })
})

function getLocalIPv4Addresses() {
  return [...new Set(
    Object.values(networkInterfaces())
      .flatMap((addresses) => addresses ?? [])
      .filter((address) => {
        if (address.internal || address.family !== 'IPv4') return false
        const octets = address.address.split('.').map(Number)
        if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return false
        return octets[0] === 10
          || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
          || (octets[0] === 192 && octets[1] === 168)
      })
      .map((address) => address.address),
  )]
}

function setOnlineStatus(userId: string, controlToken: string) {
  if (!userId) return

  if (activeDesktopUserId === userId && heartbeatInterval) return

  if (heartbeatInterval) clearInterval(heartbeatInterval)
  activeDesktopUserId = userId
  let onlineNotificationSent = false
  let offlinePromise: Promise<void> | null = null
  const deviceRef = doc(db, 'devices', userId)

  const setOffline = (): Promise<void> => {
    if (offlinePromise) return offlinePromise
    if (activeDesktopUserId !== userId) return Promise.resolve()

    if (heartbeatInterval) {
      clearInterval(heartbeatInterval)
      heartbeatInterval = null
    }
    offlinePromise = (async () => {
      await setDoc(deviceRef, {
        status: 'offline',
        localIps: [],
        localControlToken: null,
        lastSeen: firestoreServerTimestamp(),
        platform: 'desktop',
        platforms: arrayUnion('desktop'),
        desktop: {
          status: 'offline',
          lastSeen: firestoreServerTimestamp(),
        },
      }, { merge: true })
      activeDesktopUserId = null
      setCurrentDeviceOffline = null
      console.log('[Main] 📴 Status set to offline')
      if (onlineNotificationSent) {
        try {
          await notifyDesktopDeviceStatus(userId, 'offline')
        } catch (error) {
          console.error('[Main] Could not send laptop-offline notification:', error)
        }
      }
    })().finally(() => {
      offlinePromise = null
    })
    return offlinePromise
  }

  const updateOnlineStatus = () => setDoc(deviceRef, {
    status: 'online',
    localIps: getLocalIPv4Addresses(),
    localControlToken: controlToken,
    lastSeen: firestoreServerTimestamp(),
    platform: 'desktop',
    platforms: arrayUnion('desktop'),
    desktop: {
      status: 'online',
      localIps: getLocalIPv4Addresses(),
      localControlToken: controlToken,
      lastSeen: firestoreServerTimestamp(),
    },
  }, { merge: true })

  setCurrentDeviceOffline = setOffline

  updateOnlineStatus()
  .then(async () => {
    console.log(`[Main] ✅ Status set to online for: ${userId}`)
    if (activeDesktopUserId !== userId || onlineNotificationSent) return
    onlineNotificationSent = true
    try {
      await notifyDesktopDeviceStatus(userId, 'online')
    } catch (error) {
      console.error('[Main] Could not send laptop-online notification:', error)
    }
  })
  .catch((e) => console.error('[Main] Failed to set online:', e))

  heartbeatInterval = setInterval(() => {
    updateOnlineStatus().catch((error) => console.error('[Main] Failed to refresh online status:', error))
  }, 5000)

  win?.once('closed', () => {
    void setOffline().catch((error: unknown) => console.error('[Main] Could not sync offline status:', error))
  })
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
process.env.APP_ROOT = path.join(__dirname, '..')

export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST

let win: BrowserWindow | null
let tray: Tray | null = null
const isStartup = process.argv.includes('--startup')

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  console.warn('[Main] Another Jarvice instance is already running; closing this instance.')
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })
}

agentManager.on('state-update', (state: AgentState) => {
  const accountId = agentManager.getAgentAccountId(state.id)
  if (accountId && accountId !== getConfigAccountUserId()) return
  if (win && !win.isDestroyed()) win.webContents.send('agent:state-update', state)
})

agentManager.on('task-completed', (completion: AgentTaskCompletion) => {
  if (
    completion.accountId
    && completion.accountId !== getConfigAccountUserId()
  ) return
  if (!win || win.isDestroyed()) return
  const { accountId, ...publicCompletion } = completion
  win.webContents.send('agent:task-completed', publicCompletion)
  win.webContents.send('system:agent-completed', {
    agentId: completion.state.id,
    name: completion.state.name,
    status: completion.state.status,
    message: completion.state.status === 'cancelled'
      ? `${completion.state.name} background task was cancelled.`
      : completion.error ?? `${completion.state.name} finished its background task.`,
  })
  if (
    completion.state.id === 'ecc'
    && accountId
    && accountId === getConfigAccountUserId()
  ) {
    notifyGeminiLiveOfAgentCompletion(
      `${completion.state.name} background coding task ${completion.state.status}. Call get_ecc_task_status and accurately tell the user the current result. Do not start or restart the task.`,
    )
  }
})

async function openGoogleSignInUrl(url: string): Promise<void> {
  if (process.platform === 'win32') {
    const chromePath = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.ProgramW6432,
      process.env.LOCALAPPDATA,
    ]
      .filter((directory): directory is string => Boolean(directory))
      .map((directory) => path.join(directory, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      .find(existsSync)

    if (chromePath) {
      try {
        const chrome = spawn(chromePath, [`--app=${url}`, '--window-size=440,600'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
        await new Promise<void>((resolve, reject) => {
          chrome.once('spawn', resolve)
          chrome.once('error', reject)
        })
        chrome.unref()
        return
      } catch (error) {
        console.warn('[Auth] Could not launch Chrome; opening the default browser instead:', error)
      }
    }
  }

  await shell.openExternal(url)
}

async function signInWithGoogleInSystemBrowser(clientId: string): Promise<{ accessToken: string }> {
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  const state = randomBytes(32).toString('base64url')
  const server = createServer()
  let callbackUri = ''

  const authorizationCodePromise = new Promise<string>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      settle(new Error('Google sign-in timed out. Please try again.'))
    }, 5 * 60 * 1000)

    const settle = (error?: Error, code?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (error) reject(error)
      else if (code) resolve(code)
      else reject(new Error('Google did not return an authorization code.'))
    }

    server.on('request', (request, callbackResponse) => {
      if (!callbackUri || request.headers.host !== new URL(callbackUri).host) {
        callbackResponse.writeHead(400, { 'Cache-Control': 'no-store' }).end('Invalid callback.')
        return
      }

      const callbackUrl = new URL(request.url ?? '/', callbackUri)
      if (request.method !== 'GET' || callbackUrl.pathname !== '/') {
        callbackResponse.writeHead(404, { 'Cache-Control': 'no-store' }).end('Not found.')
        return
      }

      if (callbackUrl.searchParams.get('state') !== state) {
        callbackResponse.writeHead(400, { 'Cache-Control': 'no-store' }).end('Invalid sign-in state.')
        return
      }

      const oauthError = callbackUrl.searchParams.get('error')
      if (oauthError) {
        callbackResponse.writeHead(400, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'",
        }).end('<!doctype html><title>Google sign-in</title><p>Sign-in was cancelled or could not be completed. Return to Jarvice.</p>')
        settle(new Error(oauthError === 'access_denied'
          ? 'Google sign-in was cancelled.'
          : `Google sign-in failed: ${oauthError}`))
        return
      }

      const code = callbackUrl.searchParams.get('code')
      if (!code) {
        callbackResponse.writeHead(400, { 'Cache-Control': 'no-store' }).end('Authorization code is missing.')
        settle(new Error('Google did not return an authorization code.'))
        return
      }

      callbackResponse.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'",
      }).end('<!doctype html><title>Google sign-in complete</title><p id="status">Google sign-in is complete. Returning to Jarvice...</p><script>window.close();setTimeout(()=>{document.getElementById("status").textContent="Sign-in is complete. Return to Jarvice and close this window if it remains open."},500)</script>')
      settle(undefined, code)
    })

    server.once('error', (error: Error) => settle(error))
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        settle(new Error('Could not start the local Google sign-in callback.'))
        return
      }

      callbackUri = `http://127.0.0.1:${address.port}`
      const authorizationUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth')
      authorizationUrl.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: callbackUri,
        response_type: 'code',
        scope: 'openid email profile',
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state,
        prompt: 'select_account',
      }).toString()

      void openGoogleSignInUrl(authorizationUrl.toString()).catch((error: unknown) => {
        settle(error instanceof Error ? error : new Error('Could not open the system browser.'))
      })
    })
  })

  try {
    const code = await authorizationCodePromise
    const tokenBody = new URLSearchParams({
      client_id: clientId,
      code,
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: callbackUri,
    })
    const clientSecret = process.env.GOOGLE_DESKTOP_CLIENT_SECRET?.trim()
    if (clientSecret) tokenBody.set('client_secret', clientSecret)

    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody,
    })
    const tokens = await tokenResponse.json() as {
      access_token?: string
      error?: string
      error_description?: string
    }

    if (!tokenResponse.ok || !tokens.access_token) {
      const errorMessage = tokens.error_description || tokens.error || 'Google token exchange failed.'
      if (errorMessage.toLowerCase().includes('client_secret')) {
        throw new Error(clientSecret
          ? 'Google rejected the OAuth client secret. Verify it belongs to this Desktop app client.'
          : 'Google is requiring a client secret for this Desktop OAuth client. Add its generated secret to the local .env as GOOGLE_DESKTOP_CLIENT_SECRET (do not use a VITE_ prefix).')
      }
      throw new Error(errorMessage)
    }

    return { accessToken: tokens.access_token }
  } finally {
    if (server.listening) server.close()
  }
}

function showMainWindow() {
  if (!win || win.isDestroyed()) {
    createWindow(true)
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createTray(): boolean {
  if (tray) return true
  try {
    const iconPath = path.join(RENDERER_DIST, 'electron-vite.svg')
    let icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="8" fill="#287c65"/><text x="16" y="23" text-anchor="middle" font-family="Arial" font-size="21" font-weight="bold" fill="#fff">J</text></svg>'
      icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
    }
    if (icon.isEmpty()) throw new Error('No usable system-tray icon is available.')
    tray = new Tray(icon.resize({ width: 16, height: 16 }))
    tray.setToolTip('Jarvis')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show Jarvis', click: showMainWindow },
      { type: 'separator' },
      { label: 'Quit Jarvis', click: () => app.quit() },
    ]))
    tray.on('double-click', showMainWindow)
    return true
  } catch (error) {
    console.error('[Main] Could not create the startup tray icon:', error)
    tray = null
    return false
  }
}

function createWindow(showWindow = true) {
  win = new BrowserWindow({
    icon: path.join(process.env.VITE_PUBLIC || '', 'electron-vite.svg'),
    show: showWindow,
    webPreferences: {
      preload: path.join(process.env.APP_ROOT, 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  win.webContents.on('did-finish-load', () => {
    win?.webContents.send('main-process-message', formatDateTime(nowDate(), 'Pp'))
  })

  const initialRoute = '/'
  if (VITE_DEV_SERVER_URL) {
    win.loadURL(`${VITE_DEV_SERVER_URL}#${initialRoute}`)
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'), { hash: initialRoute })
  }
}

function isTrustedAppMediaRequest(webContents: WebContents, requestingUrl: string): boolean {
  if (webContents !== win?.webContents) return false

  try {
    const requestUrl = new URL(requestingUrl)
    if (VITE_DEV_SERVER_URL) {
      return requestUrl.origin === new URL(VITE_DEV_SERVER_URL).origin
    }

    return requestUrl.protocol === 'file:'
      && path.resolve(fileURLToPath(requestUrl)) === path.resolve(path.join(RENDERER_DIST, 'index.html'))
  } catch {
    return false
  }
}

function parseVisionFrame(source: unknown, data: unknown): { source: 'screen' | 'camera'; data: string } {
  if (source !== 'screen' && source !== 'camera') throw new Error('Unsupported vision source.')
  if (
    typeof data !== 'string'
    || data.length === 0
    || data.length > 1_000_000
    || data.length % 4 !== 0
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  ) {
    throw new Error('Invalid or oversized vision frame.')
  }

  return { source, data }
}

async function chooseScreenSource(contents: WebContents, autoSelectPrimary = false): Promise<string | null> {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1, height: 1 },
    fetchWindowIcons: false,
  })
  if (sources.length === 0) throw new Error('No screens are available to share.')

  if (autoSelectPrimary) {
    const primaryDisplayId = screen.getPrimaryDisplay().id.toString()
    const primarySource = sources.find((source) => source.display_id === primaryDisplayId)
      ?? (sources.length === 1 ? sources[0] : undefined)
    if (!primarySource) throw new Error('The primary screen source is not available.')
    return primarySource.id
  }

  const parent = BrowserWindow.fromWebContents(contents)
  if (!parent || parent.isDestroyed()) throw new Error('The Jarvis window is not available.')

  const cancelId = sources.length
  const selection = await dialog.showMessageBox(parent, {
    type: 'question',
    title: 'Share your screen with Jarvis',
    message: 'Choose the screen. A frame is sent to Gemini only when you request a capture or enable Gemini screen access in Live Chat.',
    buttons: [...sources.map((source, index) => source.name || `Screen ${index + 1}`), 'Cancel'],
    cancelId,
    defaultId: cancelId,
    noLink: true,
  })
  if (selection.response === cancelId) return null
  const source = sources[selection.response]
  if (!source) throw new Error('The selected screen is no longer available.')
  return source.id
}

async function captureSelectedScreen(contents: WebContents): Promise<string> {
  const sourceId = selectedScreenSources.get(contents.id)
  if (!sourceId) throw new Error('Choose a screen before capturing it.')

  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 1280, height: 720 },
    fetchWindowIcons: false,
  })
  const source = sources.find((candidate) => candidate.id === sourceId)
  if (!source || source.thumbnail.isEmpty()) {
    selectedScreenSources.delete(contents.id)
    throw new Error('The selected screen is no longer available.')
  }

  for (const [width, height, quality] of [[1280, 720, 55], [960, 540, 45], [640, 360, 35]]) {
    const image = source.thumbnail
      .resize({ width, height, quality: 'good' })
      .toJPEG(quality)
      .toString('base64')
    if (image && image.length <= 1_000_000) return image
  }
  throw new Error('The selected screen could not be compressed to a safe frame size.')
}

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function restartAsAdministrator(): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: 'Restarting with administrator rights is supported on Windows only.' })
  }

  const executable = quotePowerShell(process.execPath)
  const args = (app.isPackaged ? [] : process.argv.slice(1)).map(quotePowerShell).join(', ')
  const script = `
$ErrorActionPreference = 'Stop'
try {
  $executable = ${executable}
  $arguments = @(${args})
  $argumentLine = ($arguments | ForEach-Object { '"' + $_.Replace('"', '\\"') + '"' }) -join ' '
  $started = Start-Process -FilePath $executable -ArgumentList $argumentLine -Verb RunAs -PassThru
  if (-not $started) { throw 'Windows did not start the elevated application.' }
  [Console]::Out.WriteLine($started.Id)
} catch {
  [Console]::Error.WriteLine([string]$_.Exception.Message)
  exit 1
}
`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return executeCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    {
      timeoutMs: 30_000,
      displayCommand: 'Start-Process powershell.exe -Verb RunAs (restart Jarvice as administrator)',
    },
  ).then((result) => {
    if (result.code === 0 && result.stdout.trim()) return { ok: true }
    return {
      ok: false,
      error: result.stderr.trim() || `Windows could not restart Jarvice as administrator (exit code ${result.code}).`,
    }
  }).catch((error: unknown) => ({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  }))
}

function registerIpcHandlers() {
  ipcMain.handle('toggle-ai-terminal', (event, visible: unknown) => {
    if (event.sender !== win?.webContents || typeof visible !== 'boolean') {
      throw new Error('Unauthorized AI terminal toggle request.')
    }
    return setAiTerminalVisible(visible)
  })

  ipcMain.handle('start-terminal', (event, cols: unknown, rows: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized terminal start request.')
    if (typeof cols !== 'number' || typeof rows !== 'number') throw new Error('Terminal dimensions are required.')
    return startInteractiveTerminal(cols, rows)
  })

  ipcMain.on('terminal.keystroke', (event, data: unknown) => {
    if (event.sender !== win?.webContents) {
      console.error('[Terminal] Rejected keystroke from an untrusted renderer.')
      return
    }
    try {
      writeInteractiveTerminal(data)
    } catch (error) {
      console.error('[Terminal] Could not write terminal input:', error)
    }
  })

  ipcMain.handle('terminal.resize', (event, cols: unknown, rows: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized terminal resize request.')
    if (typeof cols !== 'number' || typeof rows !== 'number') throw new Error('Terminal dimensions are required.')
    resizeInteractiveTerminal(cols, rows)
  })

  ipcMain.handle('autostart:get', (event) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized auto-start status request.')
    return getAutoStartSettings()
  })

  ipcMain.handle('autostart:set', (event, enabled: unknown) => {
    if (event.sender !== win?.webContents || typeof enabled !== 'boolean') {
      throw new Error('Unauthorized or invalid auto-start setting request.')
    }
    return setAutoStartEnabled(enabled)
  })

  ipcMain.handle('ai-terminal:get-state', (event) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized AI terminal state request.')
    return getAiTerminalState()
  })

  ipcMain.handle('ai-terminal:clear', (event) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized AI terminal clear request.')
    clearAiTerminal()
  })

  ipcMain.handle('app:restart-as-administrator', async (event) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized administrator restart request.')
    const result = await restartAsAdministrator()
    if (result.ok) {
      setTimeout(() => app.quit(), 250)
    }
    return result
  })

  ipcMain.handle('agent:get-states', (event) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized agent-state request.')
    return agentManager.getAgentStates(getConfigAccountUserId())
  })

  ipcMain.handle('setup:check', (event) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized setup request.')
    return true
  })

  ipcMain.on('chat:acknowledgment-played', (event, id: unknown) => {
    if (typeof id !== 'string') return
    const pending = pendingChatAcknowledgments.get(id)
    if (!pending || pending.senderId !== event.sender.id) return

    clearTimeout(pending.timeout)
    pendingChatAcknowledgments.delete(id)
    pending.resolve()
  })

  ipcMain.handle('push:test', () => sendTestPushNotification())

  ipcMain.handle('auth:google-system-browser', async (event, value: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized Google sign-in request.')
    if (typeof value !== 'string' || !value.trim().endsWith('.apps.googleusercontent.com')) {
      throw new Error('Set VITE_GOOGLE_DESKTOP_CLIENT_ID in the project .env file.')
    }
    return signInWithGoogleInSystemBrowser(value.trim())
  })

  ipcMain.handle('config:is-configured', () => isConfigured())
  ipcMain.handle('config:save-key', (_e, key: string) => {
    saveApiKeys(key)
    resetGeminiModelCooldowns()
    stopGeminiLiveVoiceChat()
    stopOpenAILiveVoiceChat()
    return true
  })
  ipcMain.handle('config:save-openai-key', (_e, key: string) => {
    saveOpenAIKey(key)
    stopGeminiLiveVoiceChat()
    stopOpenAILiveVoiceChat()
    return true
  })
  ipcMain.handle('config:openai-configured', () => hasOpenAIApiKey())
  ipcMain.handle('config:gemini-list', () => listGeminiApiConfigurations())
  ipcMain.handle('config:gemini-add', (_event, input: {
    apiKey: string
    label: string
    accountLabel?: string
    projectLabel?: string
  }) => addGeminiApiConfiguration(input))
  ipcMain.handle('config:gemini-update', (_event, input: {
    id: string
    apiKey?: string
    label: string
    accountLabel?: string
    projectLabel?: string
  }) => {
    const updated = updateGeminiApiConfiguration(input)
    if (updated.active) {
      resetGeminiModelCooldowns()
      stopGeminiLiveVoiceChat()
      stopOpenAILiveVoiceChat()
    }
    return updated
  })
  ipcMain.handle('config:gemini-test', async (_event, id: string) => {
    const exists = listGeminiApiConfigurations().some((configuration) => configuration.id === id)
    if (!exists) return { ok: false, status: 'error' as const, error: 'Gemini API configuration was not found.' }
    let apiKey: string | null = null
    try {
      apiKey = getGeminiApiConfigurationKey(id)
      if (!apiKey) throw new Error('Gemini API configuration was not found.')
      const reply = await testGeminiApiKey(apiKey)
      updateGeminiApiConfigurationTest(id, 'connected')
      return { ok: true, status: 'connected' as const, reply }
    } catch (error) {
      const result = classifyGeminiApiError(error, apiKey ?? undefined)
      updateGeminiApiConfigurationTest(id, result.status, result.message, apiKey ?? undefined)
      return { ok: false, status: result.status, error: result.message }
    }
  })
  ipcMain.handle('config:gemini-activate', (_event, id: string) => {
    const activated = activateGeminiApiConfiguration(id)
    resetGeminiModelCooldowns()
    stopGeminiLiveVoiceChat()
    stopOpenAILiveVoiceChat()
    return activated
  })
  ipcMain.handle('config:gemini-remove', (_event, id: string) => {
    const wasActive = listGeminiApiConfigurations().some((configuration) => configuration.id === id && configuration.active)
    removeGeminiApiConfiguration(id)
    if (wasActive) {
      resetGeminiModelCooldowns()
      stopGeminiLiveVoiceChat()
      stopOpenAILiveVoiceChat()
    }
    return true
  })
  ipcMain.handle('config:get-chat-provider', () => getChatProvider())
  ipcMain.handle('config:get-assistant-name', () => getAssistantName())
  ipcMain.handle('config:get-user-name', () => getUserName())
  ipcMain.handle('config:save-assistant', (_e, a: string, u: string) => { saveAssistantConfig(a, u); return true })
  ipcMain.handle('config:get-voice', () => getVoice())
  ipcMain.handle('config:get-voices', () => AVAILABLE_VOICES)
  ipcMain.handle('config:save-voice', (_e, v: string) => { saveVoice(v); return true })

  ipcMain.handle('download:get-history', () => loadDownloadHistory())
  ipcMain.handle('download:save-history', (_e, history) => { saveDownloadHistory(history); return true })

  ipcMain.on('download:progress', (_event, data) => {
    BrowserWindow.getAllWindows().forEach(w => { w.webContents.send('download:progress', data) })
  })

  ipcMain.handle('config:get-tts-text-chat', () => getTtsInTextChat())
  ipcMain.handle('config:save-tts-text-chat', (_e, enabled: boolean) => { saveTtsInTextChat(enabled); return true })

  ipcMain.handle('config:get-command-prefix', () => getCommandPrefix())
  ipcMain.handle('config:save-command-prefix', (_e, prefix: string) => {
    saveCommandPrefix(prefix)
    const cleanPrefix = String(prefix || '').trim() || 'Jarvis'
    BrowserWindow.getAllWindows().forEach((w) => { w.webContents.send('command-prefix:changed', cleanPrefix) })
    return true
  })

  ipcMain.handle('config:get-voice-profile', () => getVoiceProfile())
  ipcMain.handle('config:save-voice-profile', (_e, profile: any) => {
    saveVoiceProfile(profile)
    BrowserWindow.getAllWindows().forEach((w) => { w.webContents.send('voice-profile:changed', profile) })
    return true
  })
  ipcMain.handle('config:delete-voice-profile', () => {
    saveVoiceProfile(null)
    BrowserWindow.getAllWindows().forEach((w) => { w.webContents.send('voice-profile:changed', null) })
    return true
  })

  ipcMain.handle('chat:send', async (event, message: string) => {
    return await withDesktopTaskLifecycle(event.sender, (reportProgress) =>
      chatSession.send(
        message,
        (ackText) => emitChatAcknowledgment(event.sender, ackText, false),
        undefined,
        reportProgress,
      ))
  })
  ipcMain.handle('chat:send-vision', async (event, message: unknown, source: unknown, data: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized vision chat request.')
    if (typeof message !== 'string' || !message.trim()) throw new Error('A text prompt is required with a vision image.')
    const frame = parseVisionFrame(source, data)
    return await withDesktopTaskLifecycle(event.sender, (reportProgress) =>
      chatSession.send(
        message,
        (ackText) => emitChatAcknowledgment(event.sender, ackText, false),
        frame,
        reportProgress,
      ))
  })
  ipcMain.handle('chat:history', () => chatSession.getHistory())
  ipcMain.handle('chat:clear', () => { chatSession.clearHistory(); return true })

  ipcMain.handle('chat:send-stream', async (event, message: string) => {
    return await withDesktopTaskLifecycle(event.sender, (reportProgress) =>
      chatSession.sendStream(
        message,
        (chunk, done) => { event.sender.send('chat:chunk', { chunk, done }) },
        reportProgress,
      ))
  })

  ipcMain.handle('chat:send-voice', async (event) => {
    const desktopTaskLifecycle = createDesktopTaskLifecycle(event.sender)
    try {
      await chatSession.waitForAccountRestore()
      if (!chatSession.hasActiveAccount()) throw new Error('Log in before starting Live Chat.')
      const emit = (voiceEvent: VoiceChatEvent) => {
        if (!event.sender.isDestroyed()) event.sender.send('chat:voice-event', voiceEvent)
      }
      const executeLiveTool = (toolName: string, args: Record<string, unknown>, userMessage: string) =>
        executeToolWithProgress(
          toolName,
          args,
          userMessage,
          desktopTaskLifecycle.reportProgress,
        )
      const provider = getChatProvider()
      if (provider === 'openai') {
        const key = getOpenAIKey()
        if (!key) throw new Error('No OpenAI API key configured.')
        await startOpenAILiveVoiceChat(key, emit, executeLiveTool, desktopTaskLifecycle.finish)
      } else if (provider === 'gemini') {
        await startGeminiLiveVoiceChat(emit, executeLiveTool, desktopTaskLifecycle.finish)
      } else {
        throw new Error('Save a Gemini or OpenAI API key before starting Live Chat.')
      }
      return { ok: true }
    } catch (error) {
      await desktopTaskLifecycle.finish()
      const message = sanitizeApiKeyText(error)
      return { ok: false, error: message }
    }
  })
  ipcMain.handle('chat:stop-voice', () => {
    stopGeminiLiveVoiceChat()
    stopOpenAILiveVoiceChat()
    return { ok: true }
  })
  ipcMain.handle('chat:set-vision-permission', (event, source: unknown, enabled: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized vision permission change.')
    if ((source !== 'screen' && source !== 'camera') || typeof enabled !== 'boolean') {
      throw new Error('Invalid vision permission.')
    }
    setGeminiLiveVisionPermission(source, enabled)
    setOpenAILiveVisionPermission(source, enabled)
  })
  ipcMain.handle('chat:vision-response', (event, requestId: unknown, source: unknown, frames: unknown, error: unknown) => {
    if (
      event.sender !== win?.webContents
      || !event.senderFrame
      || event.senderFrame !== event.sender.mainFrame
      || !isTrustedAppMediaRequest(event.sender, event.senderFrame.url)
    ) {
      throw new Error('Vision frames can only be returned from the Jarvis window.')
    }
    if (typeof requestId !== 'string' || (source !== 'screen' && source !== 'camera')) {
      throw new Error('Invalid vision response.')
    }
    if (typeof error === 'string' && error.trim()) {
      const result = { error: error.slice(0, 500) }
      return resolveGeminiLiveVisionRequest(requestId, source, result)
        || resolveOpenAILiveVisionRequest(requestId, source, result)
    }
    if (!Array.isArray(frames) || frames.length < 1 || frames.length > 5) {
      throw new Error('Vision response must contain between 1 and 5 frames.')
    }
    const validatedFrames = frames.map((data) => parseVisionFrame(source, data).data)
    const result = { frames: validatedFrames }
    return resolveGeminiLiveVisionRequest(requestId, source, result)
      || resolveOpenAILiveVisionRequest(requestId, source, result)
  })
  ipcMain.on('chat:voice-audio', (_event, audio: ArrayBuffer) => {
    if (audio instanceof ArrayBuffer) {
      const pcmAudio = Buffer.from(audio)
      sendGeminiLiveMicrophoneAudio(pcmAudio)
      sendOpenAILiveMicrophoneAudio(pcmAudio)
    }
  })
  ipcMain.handle('chat:vision-frame', (event, source: unknown, data: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized vision frame request.')
    const frame = parseVisionFrame(source, data)
    if (getChatProvider() === 'openai') sendOpenAILiveVisionFrame(frame.source, frame.data)
    else sendGeminiLiveVisionFrame(frame.source, frame.data)
  })

  ipcMain.handle('audio:to-text-stream', async (event, base64Audio, mimeType) => {
    try {
      const reply = await geminiAudioToTextStream(base64Audio, mimeType, (chunk) => { event.sender.send('audio:chunk', chunk) })
      return { ok: true, reply }
    } catch (e: unknown) { return { ok: false, error: sanitizeApiKeyText(e) } }
  })

  ipcMain.handle('tts:speak', async (_e, text: string, voice?: string) => {
    try {
      const audioBase64 = await geminiTextToSpeech(text, voice)
      return { ok: true, audioBase64 }
    } catch (e: unknown) { return { ok: false, error: sanitizeApiKeyText(e) } }
  })

  ipcMain.handle('gemini:text', async (_e, contents: any, tier: string = FAST) => await geminiText(contents, tier))
  ipcMain.handle('gemini:json', async (_e, contents: any, tier: string = FAST) => await geminiJson(contents, tier))
  ipcMain.handle('gemini:test', async () => {
    try { const reply = await geminiText('Reply with exactly: Hello from Gemini', FAST); return { ok: true, reply } }
    catch (e: any) { return { ok: false, error: classifyGeminiApiError(e).message } }
  })

  ipcMain.handle('llm:provider', () => getLlmProvider())
  ipcMain.handle('llm:text', async (_e, prompt: string, system?: string) => await callLlmText(prompt, system || null))
  ipcMain.handle('llm:chat', async (_e, messages: any[], tools?: any[]) => await callLlm(messages, tools || null))

  ipcMain.handle('memory:load', async () => { await chatSession.waitForAccountRestore(); return loadMemory() })
  ipcMain.handle('memory:update', async (_e, update: Record<string, any>) => {
    await chatSession.waitForAccountRestore()
    const result = updateMemory(update)
    if (activeDesktopUserId) await syncAccountMemoryToFirestore(activeDesktopUserId)
    return result
  })
  ipcMain.handle('memory:remember', async (_e, key: string, value: string, category?: string) => {
    await chatSession.waitForAccountRestore()
    const result = remember(key, value, category)
    if (activeDesktopUserId) await syncAccountMemoryToFirestore(activeDesktopUserId)
    return result
  })
  ipcMain.handle('memory:forget', async (_e, key: string, category?: string) => {
    await chatSession.waitForAccountRestore()
    const result = forget(key, category)
    if (activeDesktopUserId) await syncAccountMemoryToFirestore(activeDesktopUserId)
    return result
  })
  ipcMain.handle('memory:search', async (_e, query: string, limit?: number) => {
    await chatSession.waitForAccountRestore()
    return searchMemory(query, limit)
  })
  ipcMain.handle('memory:all-entries', async () => {
    await chatSession.waitForAccountRestore()
    return allEntriesForUI()
  })
  ipcMain.handle('memory:save-session', async (_e, summary: string, language?: string) => {
    await chatSession.waitForAccountRestore()
    const result = saveSessionSummary(summary, language || '')
    if (activeDesktopUserId) await syncAccountMemoryToFirestore(activeDesktopUserId)
    return result
  })
  ipcMain.handle('memory:pop-session', async () => {
    await chatSession.waitForAccountRestore()
    const result = popLastSession()
    if (result && activeDesktopUserId) await syncAccountMemoryToFirestore(activeDesktopUserId)
    return result
  })
  ipcMain.handle('memory:export-backup', async () => {
    await chatSession.waitForAccountRestore()
    return exportMemoryBackup()
  })
  ipcMain.handle('memory:import-backup', async (_e, json: unknown) => {
    await chatSession.waitForAccountRestore()
    if (typeof json !== 'string') throw new Error('Memory backup must be JSON text.')
    if (!activeDesktopUserId) throw new Error('Log in before importing a memory backup.')
    const memory = importMemoryBackup(json)
    await syncAccountMemoryToFirestore(activeDesktopUserId)
    const restored = await chatSession.refreshHistoryFromBrain(activeDesktopUserId)
    return {
      imported: true,
      chatMessages: restored.history.length,
      cloudSynced: restored.cloudSynced,
      memory,
    }
  })
  ipcMain.handle('memory:format-prompt', async () => {
    await chatSession.waitForAccountRestore()
    return formatMemoryForPrompt(loadMemory())
  })
  
  ipcMain.handle('user:logged-in', async (event, userId: string) => {
    const restoreVersion = ++accountRestoreVersion
    const nextUserId = typeof userId === 'string' && userId ? userId : null
    const previousUserId = activeDesktopUserId
    if (activeDesktopUserId && activeDesktopUserId !== nextUserId) {
      try {
        await setCurrentDeviceOffline?.()
      } catch (error) {
        console.error('[Main] Could not mark the previous account offline:', error)
      }
    }
    if (restoreVersion !== accountRestoreVersion) return true

    if (!nextUserId || previousUserId !== nextUserId) {
      stopGeminiLiveVoiceChat()
      stopOpenAILiveVoiceChat()
    }
    chatSession.setAccount(nextUserId)
    setConfigAccount(nextUserId)
    setMemoryAccount(nextUserId)
    setDownloadHistoryAccount(nextUserId)
    setReminderAccount(nextUserId)
    setActiveNotificationUser(nextUserId)
    setRemoteControlUser(nextUserId, nextUserId ? remoteControlToken : null)

    if (nextUserId) {
      setOnlineStatus(nextUserId, remoteControlToken)

      const memoryRestore = (async () => {
        try {
          const brainSnapshot = await getDoc(doc(db, 'brains', nextUserId))
          if (restoreVersion === accountRestoreVersion && brainSnapshot.exists()) {
            mergeMemory(brainSnapshot.data().memory)
          }
          if (restoreVersion === accountRestoreVersion) {
            await syncAccountMemoryToFirestore(nextUserId)
          }
        } catch (error) {
          console.error('[Memory] Firestore restore failed:', error)
        }
      })()
      const historyRestore = chatSession.restoreHistory(nextUserId)
      const accountRestore = Promise.all([memoryRestore, historyRestore]).then(() => undefined)
      chatSession.setAccountRestorePromise(accountRestore)
      const [history] = await Promise.all([historyRestore, memoryRestore])
      if (restoreVersion === accountRestoreVersion && !event.sender.isDestroyed()) {
        event.sender.send('chat:history-restored', history)
      }
    }
    return true
  })

  ipcMain.handle('get-screen-source', async (event, autoSelectPrimary: unknown) => {
    const frame = event.senderFrame
    if (
      event.sender !== win?.webContents
      || !frame
      || frame !== event.sender.mainFrame
      || !isTrustedAppMediaRequest(event.sender, frame.url)
    ) {
      throw new Error('Screen sharing can only be started from the Jarvis window.')
    }

    const sourceId = await chooseScreenSource(event.sender, autoSelectPrimary === true)
    if (sourceId) selectedScreenSources.set(event.sender.id, sourceId)
    else selectedScreenSources.delete(event.sender.id)
    return sourceId
  })

  ipcMain.handle('get-screen-frame', async (event) => {
    const frame = event.senderFrame
    if (
      event.sender !== win?.webContents
      || !frame
      || frame !== event.sender.mainFrame
      || !isTrustedAppMediaRequest(event.sender, frame.url)
    ) {
      throw new Error('Screen capture is only available to the Jarvis window.')
    }

    return captureSelectedScreen(event.sender)
  })

  ipcMain.handle('stop-screen-capture', (event) => {
    selectedScreenSources.delete(event.sender.id)
  })

}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
    win = null
  }
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow(true)
  }
})

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return

  process.env.SOX_PATH = getSoxExecutablePath()
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (permission !== 'media' || !webContents || webContents !== win?.webContents) return false
    try {
      const requestUrl = new URL(requestingOrigin)
      const appUrl = new URL(webContents.getURL())
      if (!isTrustedAppMediaRequest(webContents, appUrl.href)) return false
      return appUrl.protocol === 'file:'
        ? requestUrl.protocol === 'file:'
        : requestUrl.origin === appUrl.origin
    } catch {
      return false
    }
  })

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(
      permission === 'media'
      && isTrustedAppMediaRequest(webContents, details.requestingUrl)
    )
  })

  startRemoteServer()
  startSystemMonitor()
  registerIpcHandlers()
  const startHidden = isStartup && createTray()
  createWindow(!startHidden)
})