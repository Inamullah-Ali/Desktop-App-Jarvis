import { firestoreServerTimestamp, formatDateTime, nowDate, nowMillis } from '../lib/date'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  powerMonitor,
  powerSaveBlocker,
  session,
  desktopCapturer,
  screen,
  shell,
  Menu,
  Tray,
  nativeImage,
  safeStorage,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { chatSession, executeToolWithProgress, setBrowserToolExecutor, type DesktopTaskProgress } from './core/chatSession'
import {
  createLiveWebAgentExecutor,
  getBrowserAppControlRequest,
  getWebAgentTaskForToolCall,
  isLikelyWebAgentRequest,
  LIVE_WEB_AGENT_CONTINUE_TOOL_NAME,
  LIVE_WEB_AGENT_TASK_TOOL_NAME,
  type LiveWebAgentExecutor,
} from './core/liveWebAgent'
import { geminiAudioToTextStream } from './core/geminiAudio'
import {
  sendGeminiLiveMicrophoneAudio,
  sendGeminiLiveVisionFrame,
  sendGeminiLiveProactivePrompt,
  resolveGeminiLiveVisionRequest,
  setGeminiLiveVisionPermission,
  startGeminiLiveVoiceChat,
  getActiveGeminiLiveCharacter,
  switchGeminiLiveCharacterFromText,
  stopGeminiLiveVoiceChat,
  updateGeminiLiveCharacterNames,
} from './core/geminiLive'
import type { VoiceChatEvent } from './core/geminiLive'
import {
  sendOpenAILiveMicrophoneAudio,
  sendOpenAILiveVisionFrame,
  sendOpenAILiveProactivePrompt,
  resolveOpenAILiveVisionRequest,
  setOpenAILiveVisionPermission,
  startOpenAILiveVoiceChat,
  stopOpenAILiveVoiceChat,
} from './core/openaiLive'
import { geminiTextToSpeech } from './core/tts'
import { setHighRamUsageHandler, startSystemMonitor } from './actions/systemMonitor'
import {
  getTtsInTextChat, saveTtsInTextChat,
  getProactiveAiEnabled, saveProactiveAiEnabled,
  getProactiveAiLastTriggeredAt, saveProactiveAiLastTriggeredAt,
  getCommandPrefix, saveCommandPrefix,
  getVoiceProfile, saveVoiceProfile,
  setConfigAccount,
  getConfigAccountUserId,
  getApiKeySyncState,
  cacheApiKeySyncPassphrase,
  getCachedApiKeySyncPassphrase,
  createApiKeySyncSnapshot,
  restoreApiKeySyncSnapshot,
  getGeminiKey,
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
process.env['JARVICE_EMBEDDED_WEBPORT'] = '1'
const webPortModulePromise = import('./web-port/index')
const liveVoiceWebAgentExecutors = new Map<string, LiveWebAgentExecutor>()
import { NativeHostBridge } from './web-port/nativeHost'
import type {
  ChatResponse,
  SavedLoginSummary,
  SaveLoginCredentialInput,
} from '../src/types/webAgent'
import { checkInternetStatus } from './web-port/networkStatus'
import { WhatsAppClientManager } from './web-port/whatsappClient'
import { WhatsAppMonitor } from './web-port/whatsappMonitor'
import { EmailMonitor } from './web-port/emailMonitor'
import {
  connectGmail,
  disconnectGmail,
  getGmailStatus,
  getLocalAccountId
} from './web-port/gmailAuth'
import {
  gmailCreateDraft,
  gmailListUnread,
  gmailMarkRead,
  gmailReadMessage,
  gmailSendReply,
  gmailUpdateDraft
} from './web-port/gmailTools'

// ── Core modules ──────────────────────────────────────────────────────────
import { geminiText, geminiJson, testGeminiApiKey, resetGeminiModelCooldowns, FAST } from './core/gemini'
import { callLlm, callLlmText, getLlmProvider } from './core/llmClient'
import {
  saveApiKeys, getOpenAIKey, saveOpenAIKey, getChatProvider, isConfigured,
  getAssistantName, getUserName, getLiveCharacterNames, saveAssistantConfig,
  getVoice, saveVoice, AVAILABLE_VOICES,
} from './core/configManager'
import {
  decryptApiKeySyncSnapshot,
  encryptApiKeySyncSnapshot,
} from './core/apiKeySync'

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
import { getWeather } from './actions/weather'
import {
  approveRamCleanupForReply,
  armRamCleanupConfirmation,
  claimDailyAwarenessEvent,
  clearRamCleanupConfirmation,
  formatForegroundApp,
  getActiveProcessName,
  getDailyRoutineSuggestion,
  getSystemAwarenessContext,
  recordForegroundProcess,
  setSystemAwarenessAccount,
  updateContinuousScreenTime,
} from './core/systemAwareness'
import { clearAiTerminal, getAiTerminalState, setAiTerminalVisible } from './core/aiTerminal'
import { executeCommand } from './core/commandRunner'
import { enableAutoStartByDefault, getAutoStartSettings, setAutoStartEnabled } from './core/autoStart'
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
let proactiveMonitorInterval: NodeJS.Timeout | null = null
let backspaceMonitorProcess: ReturnType<typeof spawn> | null = null
let activeDesktopUserId: string | null = null
let accountRestoreVersion = 0
let previousForegroundProcess = ''
let idleTriggerHandled = false
let proactiveRequestInFlight = false
let proactiveMonitorError = ''
let lateNightSecondReminder: NodeJS.Timeout | null = null
let lateNightFirstReminderDay = ''
let weatherCheckDay = ''
let weatherSuggestionDay = ''
let pendingHighRamUsageValue = 0
let pendingScreenTimeReminder = false
let systemSleepBlockerId: number | null = null
const PROACTIVE_POLL_INTERVAL_MS = 3_000
const PROACTIVE_IDLE_THRESHOLD_SECONDS = 10 * 60
const PROACTIVE_COOLDOWN_MS = 15 * 60 * 1000
const LATE_NIGHT_SECOND_DELAY_MS = 5 * 60 * 1000
const execFileAsync = promisify(execFile)
const foregroundProcessScript = `
$ErrorActionPreference = 'Stop'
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
$handle = [JarviceForegroundWindow]::GetForegroundWindow()
$processName = ''
if ($handle -ne [IntPtr]::Zero) {
    $processId = [uint32]0
    [void][JarviceForegroundWindow]::GetWindowThreadProcessId($handle, [ref]$processId)
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if ($process) { $processName = $process.ProcessName }
}
[pscustomobject]@{ processName = $processName } | ConvertTo-Json -Compress
`
const remoteControlToken = randomBytes(32).toString('hex')
const pendingChatAcknowledgments = new Map<string, {
  senderId: number
  resolve: () => void
  timeout: NodeJS.Timeout
}>()
const selectedScreenSources = new Map<number, string>()

function preventSystemSleep(): void {
  if (process.platform !== 'win32' || systemSleepBlockerId !== null) return
  try {
    systemSleepBlockerId = powerSaveBlocker.start('prevent-display-sleep')
    console.info('[Power] Preventing Windows and the display from sleeping while Jarvis is running.')
  } catch (error) {
    console.error('[Power] Could not prevent Windows from sleeping while Jarvis is running:', error)
  }
}

function allowSystemSleep(): void {
  if (systemSleepBlockerId === null) return
  try {
    powerSaveBlocker.stop(systemSleepBlockerId)
  } catch (error) {
    console.error('[Power] Could not release the Windows sleep blocker:', error)
  } finally {
    systemSleepBlockerId = null
  }
}

async function getForegroundProcessName(): Promise<string> {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', foregroundProcessScript],
    { windowsHide: true, timeout: 10_000, maxBuffer: 16 * 1024 },
  )
  const parsed: unknown = JSON.parse(String(stdout).trim())
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Foreground-window probe returned invalid data.')
  }
  const processName = (parsed as Record<string, unknown>).processName
  if (typeof processName !== 'string') throw new Error('Foreground-window probe omitted the process name.')
  return processName.trim()
}

function getForegroundAppLabel(processName: string): string {
  return formatForegroundApp(processName)
}

function isVsCodeProcess(processName: string): boolean {
  const normalized = processName.toLowerCase().replace(/\.exe$/, '')
  return normalized === 'code' || normalized === 'code-insiders'
}

function getLocalDayKey(timestamp = Date.now()): string {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

type ProactiveKind =
  | 'idle'
  | 'vscode-to-chrome'
  | 'high-ram'
  | 'frustration'
  | 'screen-time'
  | 'late-night-first'
  | 'late-night-second'
  | 'weather'
  | 'routine'

async function runProactiveTrigger(
  kind: ProactiveKind,
  activeApp: string,
  options: { bypassCooldown?: boolean; detail?: string } = {},
): Promise<void> {
  if (
    proactiveRequestInFlight
    || !getProactiveAiEnabled()
    || !activeDesktopUserId
    || !isConfigured()
    || !win
    || win.isDestroyed()
  ) return

  const triggeredAt = Date.now()
  if (!options.bypassCooldown && triggeredAt - getProactiveAiLastTriggeredAt() < PROACTIVE_COOLDOWN_MS) return
  proactiveRequestInFlight = true
  const accountId = activeDesktopUserId
  const protectedProcessAtTrigger = getActiveProcessName()

  try {
    saveProactiveAiLastTriggeredAt(triggeredAt)
    const activeCharacter = getActiveGeminiLiveCharacter()
    const prompts: Record<ProactiveKind, string> = {
      idle: `The user has been quiet for 10 minutes and the foreground app is ${activeApp}. Gently start a natural conversation or offer help without assuming what is on screen.`,
      'vscode-to-chrome': 'The user switched from VS Code to Chrome. Casually ask if they are taking a break or researching something; do not assume why.',
      'high-ram': `Local system monitoring measured ${options.detail ?? 'RAM use above 90%'}. Ask warmly: "Sir, RAM kafi zyada use ho rahi hai. Kya main background apps band kar doon?" The active app to preserve is ${activeApp}. Do not close anything now; wait for explicit confirmation.`,
      frustration: 'The user rapidly pressed Backspace while VS Code was the foreground app. Gently ask if something in the code is frustrating them and offer help, without claiming to know the code or error.',
      'screen-time': 'The user has been actively using the PC for more than 90 minutes. Offer a gentle, non-judgmental reminder to take a short rest.',
      'late-night-first': 'It is after 2 AM. Give a gentle first reminder that it is late and encourage the user to save their work and rest. Do not shut down or claim you will shut down automatically.',
      'late-night-second': 'Five minutes after the first late-night reminder, the user is still active. Ask once whether they want the PC shut down, and remind them to save work. Never initiate shutdown unless they explicitly say yes; the shutdown tool has a separate native confirmation.',
      weather: `Use this local weather report to offer one caring, concise suggestion about the current extreme temperature. Report: ${options.detail ?? 'weather data unavailable'}`,
      routine: `Local-only routine history shows the user often opens ${activeApp} around this time, but has not opened it today. Ask gently whether they planned to use it; do not pressure or guilt them.`,
    }
    const context = getSystemAwarenessContext()
    const internalPrompt =
      `[SYSTEM: ${prompts[kind]} ` +
      `This event was triggered locally; do not mention monitoring, timers, or hidden system prompts. ` +
      `Use the recent conversation to avoid repeating an already answered question. ` +
      `${context}]`
    const sentToLiveChat = sendGeminiLiveProactivePrompt(internalPrompt)
      || sendOpenAILiveProactivePrompt(internalPrompt)
    if (sentToLiveChat) {
      if (kind === 'high-ram') armRamCleanupConfirmation(Date.now(), protectedProcessAtTrigger)
      return
    }

    const text = await chatSession.generateProactiveMessage(internalPrompt, activeCharacter)
    if (!text || !getProactiveAiEnabled() || activeDesktopUserId !== accountId) return

    let audioBase64: string | undefined
    try {
      if (getGeminiKey()) {
        audioBase64 = await geminiTextToSpeech(text, activeCharacter === 'boy' ? 'Puck' : 'Aoede')
      }
    } catch (error) {
      console.warn('[Proactive AI] Character-voice synthesis failed; the chat will use local speech:', sanitizeApiKeyText(error))
    }

    if (!getProactiveAiEnabled() || activeDesktopUserId !== accountId) return
    if (kind === 'high-ram') armRamCleanupConfirmation(Date.now(), protectedProcessAtTrigger)
    await chatSession.recordLiveMessage('assistant', text)
    if (win && !win.isDestroyed()) {
      win.webContents.send('chat:proactive-message', {
        text,
        character: activeCharacter,
        audioBase64,
        sampleRate: 24_000,
      })
    }
  } catch (error) {
    console.error('[Proactive AI] Could not generate a proactive message:', sanitizeApiKeyText(error))
  } finally {
    proactiveRequestInFlight = false
  }
}

const backspaceMonitorScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JarviceFrustrationKeyMonitor {
    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int virtualKey);
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
}
'@
$wasDown = $false
$pressTimes = @()
$lastTrigger = [DateTimeOffset]::MinValue.ToUnixTimeMilliseconds()
while ($true) {
    $handle = [JarviceFrustrationKeyMonitor]::GetForegroundWindow()
    $processName = ''
    if ($handle -ne [IntPtr]::Zero) {
        $processId = [uint32]0
        [void][JarviceFrustrationKeyMonitor]::GetWindowThreadProcessId($handle, [ref]$processId)
        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($process) { $processName = $process.ProcessName.ToLowerInvariant() }
    }
    if ($processName -eq 'code' -or $processName -eq 'code-insiders') {
        $isDown = (([JarviceFrustrationKeyMonitor]::GetAsyncKeyState(0x08) -band 0x8000) -ne 0)
        if ($isDown -and -not $wasDown) {
            $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            $pressTimes += $now
            $pressTimes = @($pressTimes | Where-Object { $_ -ge ($now - 2000) })
            if ($pressTimes.Count -ge 3 -and ($now - $lastTrigger) -ge 30000) {
                [Console]::Out.WriteLine('BACKSPACE_BURST')
                [Console]::Out.Flush()
                $lastTrigger = $now
                $pressTimes = @()
            }
        }
        $wasDown = $isDown
    } else {
        $wasDown = $false
        $pressTimes = @()
    }
    Start-Sleep -Milliseconds 100
}
`

function stopBackspaceMonitor(): void {
  if (!backspaceMonitorProcess) return
  backspaceMonitorProcess.kill()
  backspaceMonitorProcess = null
}

function startBackspaceMonitor(): void {
  if (backspaceMonitorProcess || process.platform !== 'win32') return
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', backspaceMonitorScript,
  ], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  backspaceMonitorProcess = child
  let outputBuffer = ''
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    outputBuffer += chunk
    const lines = outputBuffer.split(/\r?\n/)
    outputBuffer = lines.pop() ?? ''
    for (const line of lines) {
      if (line.trim() === 'BACKSPACE_BURST') {
        void runProactiveTrigger('frustration', 'VS Code')
      }
    }
  })
  child.stderr?.on('data', (chunk: Buffer | string) => {
    const message = String(chunk).trim()
    if (message) console.error('[SystemAwareness] Backspace monitor error:', message)
  })
  child.on('error', (error) => {
    if (backspaceMonitorProcess === child) backspaceMonitorProcess = null
    console.error('[SystemAwareness] Could not start local Backspace monitoring:', error)
  })
  child.on('close', (code) => {
    if (backspaceMonitorProcess === child) backspaceMonitorProcess = null
    if (code && getProactiveAiEnabled()) {
      console.error(`[SystemAwareness] Backspace monitor exited with code ${code}.`)
    }
  })
}

function scheduleLateNightSecondReminder(day: string): void {
  if (lateNightSecondReminder) clearTimeout(lateNightSecondReminder)
  lateNightSecondReminder = setTimeout(() => {
    lateNightSecondReminder = null
    const activeProcess = getActiveProcessName()
    const idleSeconds = powerMonitor.getSystemIdleTime()
    const locked = powerMonitor.getSystemIdleState(30) === 'locked'
    if (
      day === getLocalDayKey()
      && activeProcess
      && idleSeconds < 5 * 60
      && !locked
    ) {
      void runProactiveTrigger('late-night-second', getForegroundAppLabel(activeProcess), { bypassCooldown: true })
    }
  }, LATE_NIGHT_SECOND_DELAY_MS)
}

async function checkLocalWeather(now = Date.now()): Promise<void> {
  const date = new Date(now)
  const today = getLocalDayKey(now)
  if (date.getHours() < 9 || weatherCheckDay === today || !activeDesktopUserId) return
  weatherCheckDay = today

  const savedCity = loadMemory().identity?.city?.value
  if (typeof savedCity !== 'string' || !savedCity.trim()) return

  try {
    const report = await getWeather({ city: savedCity.trim(), format: 'full' })
    const temperature = /Temperature:\s*(-?\d+(?:\.\d+)?)°C/i.exec(report)
    if (!temperature) {
      console.warn('[SystemAwareness] Saved-city weather report did not include a temperature.')
      return
    }
    const celsius = Number(temperature[1])
    if ((celsius >= 35 || celsius <= 0) && weatherSuggestionDay !== today && claimDailyAwarenessEvent('weather', now)) {
      weatherSuggestionDay = today
      void runProactiveTrigger(
        'weather',
        getForegroundAppLabel(getActiveProcessName()),
        { detail: `${savedCity.trim()}, ${celsius} degrees Celsius` },
      )
    }
  } catch (error) {
    console.error('[SystemAwareness] Could not check local saved-city weather:', error)
  }
}

async function checkProactiveTriggers(): Promise<void> {
  if (process.platform !== 'win32' || !activeDesktopUserId) {
    previousForegroundProcess = ''
    idleTriggerHandled = false
    stopBackspaceMonitor()
    return
  }

  try {
    const processName = await getForegroundProcessName()
    proactiveMonitorError = ''
    const switched = recordForegroundProcess(processName)
    const idleSeconds = powerMonitor.getSystemIdleTime()
    const locked = powerMonitor.getSystemIdleState(30) === 'locked'
    const screenTime = updateContinuousScreenTime(idleSeconds, locked)
    if (screenTime.thresholdReached) pendingScreenTimeReminder = true
    if (screenTime.seconds === 0) pendingScreenTimeReminder = false

    if (!processName || ['logonui', 'lockapp', 'scrnsave'].includes(processName.toLowerCase())) {
      previousForegroundProcess = processName
      idleTriggerHandled = false
      return
    }

    const proactiveEnabled = getProactiveAiEnabled()
    if (!proactiveEnabled) {
      stopBackspaceMonitor()
      previousForegroundProcess = processName
      idleTriggerHandled = false
      return
    }
    startBackspaceMonitor()
    if (
      pendingHighRamUsageValue > 0
      && !proactiveRequestInFlight
      && Date.now() - getProactiveAiLastTriggeredAt() >= PROACTIVE_COOLDOWN_MS
    ) {
      dispatchHighRamAlert(pendingHighRamUsageValue)
    }
    if (
      pendingScreenTimeReminder
      && !proactiveRequestInFlight
      && Date.now() - getProactiveAiLastTriggeredAt() >= PROACTIVE_COOLDOWN_MS
    ) {
      pendingScreenTimeReminder = false
      void runProactiveTrigger('screen-time', getForegroundAppLabel(processName))
    }

    const wasVsCode = isVsCodeProcess(previousForegroundProcess)
    const switchedToChrome = wasVsCode && processName.toLowerCase().replace(/\.exe$/, '') === 'chrome'
    if (locked) return
    if (idleSeconds < PROACTIVE_IDLE_THRESHOLD_SECONDS) idleTriggerHandled = false

    if (switchedToChrome) {
      void runProactiveTrigger('vscode-to-chrome', 'Chrome')
    } else if (
      idleSeconds >= PROACTIVE_IDLE_THRESHOLD_SECONDS
      && !idleTriggerHandled
      && Date.now() - getProactiveAiLastTriggeredAt() >= PROACTIVE_COOLDOWN_MS
    ) {
      const activeApp = getForegroundAppLabel(processName)
      idleTriggerHandled = true
      void runProactiveTrigger('idle', activeApp)
    }

    if (switched) {
      const routineApp = getDailyRoutineSuggestion()
      if (routineApp) void runProactiveTrigger('routine', routineApp)
    }

    const now = new Date()
    const day = getLocalDayKey()
    if (
      now.getHours() >= 2
      && now.getHours() < 5
      && lateNightFirstReminderDay !== day
      && idleSeconds < 5 * 60
      && Date.now() - getProactiveAiLastTriggeredAt() >= PROACTIVE_COOLDOWN_MS
      && claimDailyAwarenessEvent('late-night-first')
    ) {
      lateNightFirstReminderDay = day
      scheduleLateNightSecondReminder(day)
      void runProactiveTrigger('late-night-first', getForegroundAppLabel(processName))
    }

    void checkLocalWeather()
    previousForegroundProcess = processName
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message !== proactiveMonitorError) {
      console.error('[Proactive AI] Could not inspect the active window:', message)
      proactiveMonitorError = message
    }
  }
}

function startProactiveMonitor(): void {
  if (proactiveMonitorInterval || process.platform !== 'win32') return
  proactiveMonitorInterval = setInterval(() => { void checkProactiveTriggers() }, PROACTIVE_POLL_INTERVAL_MS)
  void checkProactiveTriggers()
}

function dispatchHighRamAlert(value: number): void {
  if (value <= 0) {
    pendingHighRamUsageValue = 0
    return
  }
  if (!activeDesktopUserId || !getProactiveAiEnabled() || !isConfigured()) {
    pendingHighRamUsageValue = value
    return
  }
  if (
    proactiveRequestInFlight
    || Date.now() - getProactiveAiLastTriggeredAt() < PROACTIVE_COOLDOWN_MS
  ) {
    pendingHighRamUsageValue = value
    return
  }
  pendingHighRamUsageValue = 0
  const activeProcess = getActiveProcessName()
  void runProactiveTrigger(
    'high-ram',
    activeProcess ? getForegroundAppLabel(activeProcess) : 'the currently active app',
    { detail: `${value.toFixed(1)}% RAM usage` },
  )
}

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
  if (proactiveMonitorInterval) {
    clearInterval(proactiveMonitorInterval)
    proactiveMonitorInterval = null
  }
  if (lateNightSecondReminder) {
    clearTimeout(lateNightSecondReminder)
    lateNightSecondReminder = null
  }
  stopBackspaceMonitor()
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

app.on('will-quit', allowSystemSleep)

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
let nativeHost: NativeHostBridge | null = null
let whatsappClient: WhatsAppClientManager | null = null
let creditOptimizationEnabled = false
const LOGIN_CREDENTIALS_FILE = 'saved-logins.bin'
type StoredLoginCredential = SavedLoginSummary & { password: string }

function loginCredentialsPath(): string {
  return path.join(app.getPath('userData'), LOGIN_CREDENTIALS_FILE)
}

function isStoredLoginCredential(value: unknown): value is StoredLoginCredential {
  return !!value &&
    typeof value === 'object' &&
    'id' in value && typeof value.id === 'string' && /^[a-f0-9-]{36}$/i.test(value.id) &&
    'platform' in value && typeof value.platform === 'string' && value.platform.length > 0 &&
    'account' in value && typeof value.account === 'string' && value.account.length > 0 &&
    'password' in value && typeof value.password === 'string' && value.password.length > 0
}

async function loadLoginCredentials(): Promise<StoredLoginCredential[]> {
  let encrypted: Buffer
  try {
    encrypted = await readFile(loginCredentialsPath())
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === 'ENOENT') return []
    throw error
  }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure login storage is unavailable.')
  let parsed: unknown
  try {
    parsed = JSON.parse(safeStorage.decryptString(encrypted))
  } catch {
    throw new Error('Saved login data could not be decrypted or parsed.')
  }
  if (!Array.isArray(parsed) || !parsed.every(isStoredLoginCredential)) {
    throw new Error('Saved login data has an invalid format.')
  }
  return parsed
}

async function storeLoginCredentials(credentials: StoredLoginCredential[]): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure login storage is unavailable.')
  await writeFile(loginCredentialsPath(), safeStorage.encryptString(JSON.stringify(credentials)))
}

function loginSummary(credential: StoredLoginCredential): SavedLoginSummary {
  return { id: credential.id, platform: credential.platform, account: credential.account }
}

function parseSaveLoginInput(value: unknown): SaveLoginCredentialInput {
  if (!value || typeof value !== 'object') throw new Error('Enter saved login details.')
  const input = value as Record<string, unknown>
  const id = input.id
  const platform = typeof input.platform === 'string' ? input.platform.trim() : ''
  const account = typeof input.account === 'string' ? input.account.trim() : ''
  const password = typeof input.password === 'string' ? input.password : ''
  if (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id))) {
    throw new Error('The saved login identifier is invalid.')
  }
  if (!platform || platform.length > 120 || !account || account.length > 254) {
    throw new Error('Enter a valid platform and account.')
  }
  if (password.length > 2000) throw new Error('The password is too long.')
  return { id: id as string | undefined, platform, account, password }
}
let whatsappClientAccountId: string | null = null
let whatsappMonitor: WhatsAppMonitor | null = null
let emailMonitor: EmailMonitor | null = null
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

function getAppIconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app-icon.ico')
    : path.join(app.getAppPath(), 'src', 'assets', 'icon.ico')
}

function createTray(): boolean {
  if (tray) return true
  try {
    let icon = nativeImage.createFromPath(getAppIconPath())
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
    icon: getAppIconPath(),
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

function parseVisionFrame(source: unknown, data: unknown): { source: 'screen'; data: string } {
  if (source !== 'screen') throw new Error('Unsupported vision source.')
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

function ensureWhatsAppIntegration(): { client: WhatsAppClientManager; monitor: WhatsAppMonitor } {
  const accountId = activeDesktopUserId || 'local'
  if (whatsappClient && whatsappClientAccountId !== accountId) {
    void whatsappClient.shutdown()
    whatsappClient = null
    whatsappMonitor = null
  }
  if (!whatsappClient) {
    whatsappClient = new WhatsAppClientManager(() => win, {
      onConnectionState: (state) => {
        win?.webContents.send('whatsapp:status', state)
        if (whatsappMonitor) void whatsappMonitor.setConnected(state.status === 'connected')
      },
      onMessage: (message) => {
        if (whatsappMonitor) void whatsappMonitor.handleMessage(message)
      },
      onOutgoingMessage: (message) => {
        if (whatsappMonitor) void whatsappMonitor.handleMessage(message)
      },
      onUnreadCount: (chat) => {
        void chat
      }
    }, accountId)
    whatsappClientAccountId = accountId
  }
  if (!whatsappMonitor) {
    whatsappMonitor = new WhatsAppMonitor({
      getUserId: async () => activeDesktopUserId || getLocalAccountId(),
      getClient: () => whatsappClient,
      isConnected: () => whatsappClient?.getState().status === 'connected',
      analyze: async (message) => ({
        isImportant: /urgent|important|invoice|question/i.test(message.message),
        needsReply: /please|could|help|question|\?/i.test(message.message),
        isSpam: false,
        draftReply: `Thanks for your message. I’ll review: ${message.message.slice(0, 160)}`
      }),
      onState: (state) => win?.webContents.send('whatsapp-monitor:state', state)
    })
    void whatsappMonitor.start()
  }
  return { client: whatsappClient, monitor: whatsappMonitor }
}

async function ensureEmailMonitor(): Promise<EmailMonitor> {
  if (emailMonitor) return emailMonitor
  emailMonitor = new EmailMonitor({
    getUserId: async () => activeDesktopUserId || getLocalAccountId(),
    getConnectedEmail: async (userId) => {
      const status = await getGmailStatus(userId)
      return status.connected ? status.email : null
    },
    listUnread: gmailListUnread,
    readMessage: gmailReadMessage,
    markRead: gmailMarkRead,
    createDraft: gmailCreateDraft,
    updateDraft: gmailUpdateDraft,
    sendDraft: (userId, draftId) => gmailSendReply(userId, draftId),
    analyze: async (email) => ({
      isImportant: /urgent|important|verification|otp|invoice/i.test(`${email.subject} ${email.body}`),
      needsReply: /reply|question|please|could you|urgent/i.test(`${email.subject} ${email.body}`),
      draftReply: 'Thank you for your email. I have received it and will review it shortly.'
    }),
    extractOtp: (content) => content.match(/\b\d{4,8}\b/)?.[0] ?? null,
    autoFillOtp: async () => false,
    onState: (state) => win?.webContents.send('email-monitor:state', state)
  })
  await emailMonitor.start()
  return emailMonitor
}

let webVoiceSessionActive = false

function createBrowserToolExecutor(conversationId: string) {
  const actionMap: Record<string, string> = {
    browser_navigate: 'tabs',
    browser_snapshot: 'snapshot',
    browser_find: 'find',
    browser_read: 'read',
    browser_click: 'click',
    browser_set: 'set',
    browser_fill_form: 'fill_form',
    browser_type: 'type',
    browser_press: 'press',
    browser_hover: 'hover',
    browser_scroll: 'scroll',
    browser_wait: 'wait',
    browser_handle_dialog: 'handle_dialog',
    browser_tabs: 'tabs',
    browser_context: 'browser-context',
    browser_ask_user: 'ask_user',
    select_dropdown: 'select-dropdown',
  }

  return async (toolName: string, args: Record<string, unknown>): Promise<string> => {
    if (!nativeHost) throw new Error('Jarvis Web Agent is not ready.')
    if (nativeHost.isEnabled() && nativeHost.status !== 'connected' && nativeHost.status !== 'working') {
      try {
        await nativeHost.connectIfEnabled()
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(
          `Jarvis Web Agent could not reconnect. Reopen or re-enable it in Settings, then try again. ${reason}`,
        )
      }
    }
    if (nativeHost.status !== 'connected' && nativeHost.status !== 'working') {
      throw new Error(
        nativeHost.isEnabled()
          ? 'Jarvis Web Agent is not connected. Reconnect it in Settings or reopen the selected browser, then try again.'
          : 'Enable the Jarvis Web Agent for Chrome or Edge in Settings, then try again.',
      )
    }
    const action = actionMap[toolName]
    if (!action) throw new Error(`Unsupported browser tool: ${toolName}`)
    const actionArgs = toolName === 'browser_navigate' ? { action: 'open', url: args.url } : args
    const result = await nativeHost.executeBrowserAction(conversationId, action, actionArgs)
    return typeof result === 'string' ? result : JSON.stringify(result)
  }
}

function toWebVoiceEvent(event: VoiceChatEvent): Record<string, unknown> | null {
  if (event.type === 'status') {
    const status =
      event.status === 'idle'
        ? 'disconnected'
        : event.status === 'fallback'
          ? 'reconnecting'
          : event.status === 'connecting'
            ? 'connecting'
            : 'connected'
    return { type: 'status', status }
  }
  if (event.type === 'transcription') {
    return { type: 'transcript', role: event.role, text: event.text, finished: true }
  }
  if (event.type === 'audio') {
    return {
      type: 'audio',
      data: event.data,
      mimeType: `audio/pcm;rate=${event.sampleRate}`
    }
  }
  if (event.type === 'interrupt') return { type: 'interrupted' }
  if (event.type === 'error') return event
  return null
}

async function startLiveVoiceChat(
  sender: WebContents,
  eventChannel: 'chat:voice-event' | 'voice:event',
  requestedConversationId?: string,
): Promise<void> {
  const desktopTaskLifecycle = createDesktopTaskLifecycle(sender)
  let webAgentConversationId: string | null = null
  try {
    await chatSession.waitForAccountRestore()
    if (!chatSession.hasActiveAccount()) throw new Error('Log in before starting Live Chat.')
    const browserConversationId = requestedConversationId ?? randomUUID()
    webAgentConversationId = browserConversationId
    const browserToolExecutor = createBrowserToolExecutor(browserConversationId)
    const webAgentExecutor = createLiveWebAgentExecutor(
      browserConversationId,
      {
        handleWebChatSend: (input) =>
          webPortModulePromise.then((webPort) => webPort.handleWebChatSend(input)),
        handleWebAgentContinue: (input) =>
          webPortModulePromise.then((webPort) => webPort.handleWebAgentContinue(input)),
      },
      (response) => {
        if (sender.isDestroyed()) return
        sender.send('web-agent:auto-continued', {
          conversationId: browserConversationId,
          response,
        })
      },
    )
    liveVoiceWebAgentExecutors.set(browserConversationId, webAgentExecutor)
    if (nativeHost?.isEnabled()) {
      void nativeHost.connectIfEnabled().catch((error: unknown) => {
        console.warn('[web-agent] Could not reconnect before Live Chat.', error)
      })
    }
    const emit = (voiceEvent: VoiceChatEvent) => {
      if (sender.isDestroyed()) return
      if (
        eventChannel === 'voice:event' &&
        voiceEvent.type === 'status' &&
        voiceEvent.status === 'idle'
      ) {
        webVoiceSessionActive = false
        liveVoiceWebAgentExecutors.delete(browserConversationId)
      }
      const event =
        eventChannel === 'voice:event' ? toWebVoiceEvent(voiceEvent) : voiceEvent
      if (event) sender.send(eventChannel, event)
    }
    const executeLiveTool = (toolName: string, args: Record<string, unknown>, userMessage: string) => {
      const browserAppRequest = getBrowserAppControlRequest(userMessage)
      if (browserAppRequest) {
        return executeToolWithProgress(
          browserAppRequest.toolName,
          { app_name: browserAppRequest.appName },
          userMessage,
          desktopTaskLifecycle.reportProgress,
        )
      }
      if (toolName === LIVE_WEB_AGENT_TASK_TOOL_NAME || toolName === LIVE_WEB_AGENT_CONTINUE_TOOL_NAME) {
        return webAgentExecutor.execute(toolName, args, userMessage)
      }
      const webAgentTask = getWebAgentTaskForToolCall(toolName, args, userMessage)
      if (webAgentTask) {
        return webAgentExecutor.execute(
          LIVE_WEB_AGENT_TASK_TOOL_NAME,
          { task: webAgentTask },
          webAgentTask,
        )
      }
      return executeToolWithProgress(
        toolName,
        args,
        userMessage,
        desktopTaskLifecycle.reportProgress,
        browserToolExecutor,
      )
    }
    const provider = getChatProvider()
    if (provider === 'openai') {
      const key = getOpenAIKey()
      if (!key) throw new Error('No OpenAI API key configured.')
      await startOpenAILiveVoiceChat(key, emit, executeLiveTool, desktopTaskLifecycle.finish)
    } else if (provider === 'gemini') {
      await startGeminiLiveVoiceChat(
        emit,
        executeLiveTool,
        desktopTaskLifecycle.finish,
        getLiveCharacterNames(),
      )
    } else {
      throw new Error('Save a Gemini or OpenAI API key before starting Live Chat.')
    }
    if (eventChannel === 'voice:event') webVoiceSessionActive = true
  } catch (error) {
    if (webAgentConversationId) liveVoiceWebAgentExecutors.delete(webAgentConversationId)
    if (eventChannel === 'voice:event') webVoiceSessionActive = false
    await desktopTaskLifecycle.finish()
    throw error
  }
}

function resolveLiveVoiceConversationId(value: unknown): string {
  if (value === undefined) return randomUUID()
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) {
    throw new Error('Invalid Live Voice conversation identifier.')
  }
  return value
}

function assertApiKeySyncRequest(event: IpcMainInvokeEvent): void {
  if (event.sender !== win?.webContents) throw new Error('Unauthorized API key sync request.')
  if (!activeDesktopUserId || getConfigAccountUserId() !== activeDesktopUserId) {
    throw new Error('Log in to your Jarvice account before syncing API keys.')
  }
}

function notifyApiKeyConfigurationsChanged(): void {
  if (win && !win.isDestroyed()) win.webContents.send('config:api-keys-changed')
}

function registerIpcHandlers() {
  ipcMain.handle('credentials:list', async () => (await loadLoginCredentials()).map(loginSummary))
  ipcMain.handle('credentials:save', async (_event, value: unknown) => {
    const input = parseSaveLoginInput(value)
    const credentials = await loadLoginCredentials()
    if (input.id) {
      const index = credentials.findIndex((credential) => credential.id === input.id)
      if (index < 0) throw new Error('This saved login no longer exists.')
      credentials[index] = {
        ...credentials[index],
        platform: input.platform,
        account: input.account,
        password: input.password || credentials[index].password,
      }
      await storeLoginCredentials(credentials)
      return loginSummary(credentials[index])
    }
    if (!input.password) throw new Error('Enter a password for this login.')
    const credential: StoredLoginCredential = {
      id: randomUUID(),
      platform: input.platform,
      account: input.account,
      password: input.password,
    }
    credentials.push(credential)
    await storeLoginCredentials(credentials)
    return loginSummary(credential)
  })
  ipcMain.handle('credentials:delete', async (_event, id: unknown) => {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('The saved login identifier is invalid.')
    const credentials = await loadLoginCredentials()
    const remaining = credentials.filter((credential) => credential.id !== id)
    if (remaining.length === credentials.length) throw new Error('This saved login no longer exists.')
    await storeLoginCredentials(remaining)
    return { deleted: true as const }
  })
  ipcMain.handle('internet:status', (_event, forceConnectivityCheck: unknown) =>
    checkInternetStatus(typeof forceConnectivityCheck === 'boolean' ? forceConnectivityCheck : false))
  ipcMain.handle('settings:status', () => ({ configured: isConfigured() }))
  ipcMain.handle('settings:credit-optimization-status', () => ({ enabled: creditOptimizationEnabled }))
  ipcMain.handle('settings:set-credit-optimization', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('Credit optimization setting must be boolean.')
    creditOptimizationEnabled = enabled
    return { enabled: creditOptimizationEnabled }
  })
  ipcMain.handle('settings:save-key', (_event, key: unknown) => {
    if (typeof key !== 'string' || !key.trim()) throw new Error('A Gemini API key is required.')
    saveApiKeys(key.trim())
    notifyApiKeyConfigurationsChanged()
    resetGeminiModelCooldowns()
    return { configured: true }
  })
  ipcMain.handle('settings:test-key', () => ({ message: 'Use Jarvice Settings to test Gemini API configurations.' }))
  ipcMain.handle('gmail:status', async () => getGmailStatus(activeDesktopUserId || await getLocalAccountId()))
  ipcMain.handle('gmail:connect', async () => connectGmail(activeDesktopUserId || await getLocalAccountId()))
  ipcMain.handle('gmail:disconnect', async () => disconnectGmail(activeDesktopUserId || await getLocalAccountId()))
  ipcMain.handle('email-monitor:state', async () => (await ensureEmailMonitor()).getState())
  ipcMain.handle('email-monitor:set-enabled', async (_event, enabled: unknown) =>
    typeof enabled === 'boolean'
      ? (await ensureEmailMonitor()).setEnabled(enabled)
      : Promise.reject(new Error('Choose whether email monitoring is enabled.')))
  ipcMain.handle('email-monitor:action', async (_event, input: { notificationId: string; action: 'send' | 'ignore'; editedReply?: string }) =>
    (await ensureEmailMonitor()).handleAction(input.notificationId, input.action, input.editedReply))
  ipcMain.handle('whatsapp:status', () => ensureWhatsAppIntegration().client.getState())
  ipcMain.handle('whatsapp:connect', async () => ensureWhatsAppIntegration().client.connect())
  ipcMain.handle('whatsapp:show-window', async () => ensureWhatsAppIntegration().client.showWindow())
  ipcMain.handle('whatsapp:choose-recipient', async () => {
    throw new Error('WhatsApp recipient prompts are not available in this Jarvice integration.')
  })
  ipcMain.handle('whatsapp:cancel-recipient-choice', async () => ({ cancelled: true }))
  ipcMain.handle('whatsapp:disconnect', async () => ensureWhatsAppIntegration().client.disconnect())
  ipcMain.handle('whatsapp-monitor:state', async () => (await ensureWhatsAppIntegration().monitor.getState()))
  ipcMain.handle('whatsapp-monitor:set-enabled', async (_event, enabled: unknown) =>
    typeof enabled === 'boolean'
      ? ensureWhatsAppIntegration().monitor.setEnabled(enabled)
      : Promise.reject(new Error('Choose whether WhatsApp monitoring is enabled.')))
  ipcMain.handle('whatsapp-monitor:set-category-enabled', async (_event, input: { category: 'groups' | 'channels'; enabled: boolean }) =>
    ensureWhatsAppIntegration().monitor.setCategoryEnabled(input.category, input.enabled))
  ipcMain.handle('whatsapp-monitor:action', async (_event, input: { notificationId: string; action: 'analyze' | 'confirm' | 'send' | 'ignore'; editedReply?: string }) =>
    ensureWhatsAppIntegration().monitor.handleAction(input.notificationId, input.action, input.editedReply))
  ipcMain.handle('web-agent:status', () => nativeHost?.status ?? 'disconnected')
  ipcMain.handle('web-agent:browsers', () =>
    nativeHost?.getBrowserSettings() ?? {
      available: { edge: false, chrome: false },
      preferred: 'edge'
    })
  ipcMain.handle('web-agent:set-browser', async (_event, browser: unknown) => {
    if (browser !== 'edge' && browser !== 'chrome') throw new Error('Choose Microsoft Edge or Google Chrome.')
    if (!nativeHost) throw new Error('The Jarvis Web Agent native host is not ready.')
    return nativeHost.switchBrowser(browser)
  })
  ipcMain.handle('web-agent:enable', async (_event, browser: unknown) => {
    if (browser !== 'edge' && browser !== 'chrome') throw new Error('Choose Microsoft Edge or Google Chrome.')
    if (!nativeHost) throw new Error('The Jarvis Web Agent native host is not ready.')
    return { status: await nativeHost.enable(browser) }
  })
  ipcMain.handle('web-agent:open-extensions', async (_event, browser: unknown) => {
    if (browser !== 'edge' && browser !== 'chrome') throw new Error('Choose Microsoft Edge or Google Chrome.')
    if (!nativeHost) throw new Error('The Jarvis Web Agent native host is not ready.')
    await nativeHost.openExtensionsPage(browser)
  })
  ipcMain.handle('web-agent:open-extension-folder', async (event) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized extension-folder request.')
    const extensionPath = app.isPackaged
      ? path.join(process.resourcesPath, 'nanobrowser-extension')
      : path.join(app.getAppPath(), 'webautomation-port', 'nanobrowser', 'dist')
    if (!existsSync(path.join(extensionPath, 'manifest.json'))) {
      throw new Error(`Jarvis Web Agent extension files were not found at ${extensionPath}. Reinstall Jarvis to restore them.`)
    }
    const error = await shell.openPath(extensionPath)
    if (error) throw new Error(`Could not open the Jarvis Web Agent extension folder: ${error}`)
  })
  ipcMain.handle('web-agent:continue', async (event, input: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized browser continuation request.')
    const response: ChatResponse = await (await webPortModulePromise).handleWebAgentContinue(input)
    if (
      input &&
      typeof input === 'object' &&
      'conversationId' in input &&
      typeof input.conversationId === 'string'
    ) {
      liveVoiceWebAgentExecutors.get(input.conversationId)?.observeExternalResponse(response)
    }
    return response
  })
  ipcMain.handle('web-agent:stop', (_event, conversationId: unknown) => {
    if (typeof conversationId !== 'string') throw new Error('Invalid browser conversation identifier.')
    liveVoiceWebAgentExecutors.get(conversationId)?.reset()
    return webPortModulePromise.then((webPort) => webPort.handleWebAgentStop(conversationId))
  })
  ipcMain.handle('web-agent:prompt-answer', async (_event, input: unknown) => {
    if (!nativeHost) throw new Error('The Jarvis Web Agent native host is not ready.')
    if (!input || typeof input !== 'object') throw new Error('Invalid browser prompt answer.')
    const request = input as Record<string, unknown>
    if (typeof request.promptId !== 'string') throw new Error('Invalid browser prompt identifier.')
    await nativeHost.answerPrompt(request.promptId, request.answer)
    for (const executor of liveVoiceWebAgentExecutors.values()) executor.observePromptAnswer()
  })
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
    notifyApiKeyConfigurationsChanged()
    resetGeminiModelCooldowns()
    stopGeminiLiveVoiceChat()
    stopOpenAILiveVoiceChat()
    return true
  })
  ipcMain.handle('config:save-openai-key', (_e, key: string) => {
    saveOpenAIKey(key)
    notifyApiKeyConfigurationsChanged()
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
  }) => {
    const configuration = addGeminiApiConfiguration(input)
    notifyApiKeyConfigurationsChanged()
    return configuration
  })
  ipcMain.handle('config:gemini-update', (_event, input: {
    id: string
    apiKey?: string
    label: string
    accountLabel?: string
    projectLabel?: string
  }) => {
    const updated = updateGeminiApiConfiguration(input)
    notifyApiKeyConfigurationsChanged()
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
    notifyApiKeyConfigurationsChanged()
    resetGeminiModelCooldowns()
    stopGeminiLiveVoiceChat()
    stopOpenAILiveVoiceChat()
    return activated
  })
  ipcMain.handle('config:gemini-remove', (_event, id: string) => {
    const wasActive = listGeminiApiConfigurations().some((configuration) => configuration.id === id && configuration.active)
    removeGeminiApiConfiguration(id)
    notifyApiKeyConfigurationsChanged()
    if (wasActive) {
      resetGeminiModelCooldowns()
      stopGeminiLiveVoiceChat()
      stopOpenAILiveVoiceChat()
    }
    return true
  })
  ipcMain.handle('config:get-chat-provider', () => getChatProvider())
  ipcMain.handle('api-key-sync:state', (event) => {
    assertApiKeySyncRequest(event)
    return getApiKeySyncState()
  })
  ipcMain.handle('api-key-sync:prepare', async (event, passphrase: unknown) => {
    assertApiKeySyncRequest(event)
    if (typeof passphrase !== 'string') throw new Error('Enter an API sync passphrase.')
    const snapshot = createApiKeySyncSnapshot()
    if (!snapshot) throw new Error('Save an API key on this device before enabling sync.')
    const encrypted = await encryptApiKeySyncSnapshot(snapshot, passphrase)
    cacheApiKeySyncPassphrase(passphrase)
    return encrypted
  })
  ipcMain.handle('api-key-sync:export', async (event) => {
    assertApiKeySyncRequest(event)
    const passphrase = getCachedApiKeySyncPassphrase()
    if (!passphrase) throw new Error('Enter your API sync passphrase to enable cloud sync on this device.')
    const snapshot = createApiKeySyncSnapshot()
    return snapshot ? encryptApiKeySyncSnapshot(snapshot, passphrase) : null
  })
  ipcMain.handle(
    'api-key-sync:restore',
    async (event, encrypted: unknown, passphrase: unknown) => {
      assertApiKeySyncRequest(event)
      if (typeof passphrase !== 'string') throw new Error('Enter your API sync passphrase.')
      const snapshot = await decryptApiKeySyncSnapshot(encrypted, passphrase)
      restoreApiKeySyncSnapshot(snapshot)
      cacheApiKeySyncPassphrase(passphrase)
      stopGeminiLiveVoiceChat()
      stopOpenAILiveVoiceChat()
      return { configured: isConfigured() }
    },
  )
  ipcMain.handle('api-key-sync:restore-cached', async (event, encrypted: unknown) => {
    assertApiKeySyncRequest(event)
    const passphrase = getCachedApiKeySyncPassphrase()
    if (!passphrase) throw new Error('Enter your API sync passphrase on this device.')
    const snapshot = await decryptApiKeySyncSnapshot(encrypted, passphrase)
    restoreApiKeySyncSnapshot(snapshot)
    stopGeminiLiveVoiceChat()
    stopOpenAILiveVoiceChat()
    return { configured: isConfigured() }
  })
  ipcMain.handle('config:get-assistant-name', () => getAssistantName())
  ipcMain.handle('config:get-user-name', () => getUserName())
  ipcMain.handle('config:get-live-character-names', () => getLiveCharacterNames())
  ipcMain.handle('config:save-assistant', (_e, a: string, u: string, boy: string, girl: string) => {
    saveAssistantConfig(a, u, boy, girl)
    updateGeminiLiveCharacterNames(getLiveCharacterNames())
    return true
  })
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
  ipcMain.handle('config:get-proactive-ai', () => getProactiveAiEnabled())
  ipcMain.handle('config:save-proactive-ai', (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('Proactive AI setting must be a boolean.')
    saveProactiveAiEnabled(enabled)
    if (enabled) startBackspaceMonitor()
    else {
      stopBackspaceMonitor()
      if (lateNightSecondReminder) clearTimeout(lateNightSecondReminder)
      lateNightSecondReminder = null
    }
    if (enabled && pendingHighRamUsageValue > 0) dispatchHighRamAlert(pendingHighRamUsageValue)
    return getProactiveAiEnabled()
  })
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

  ipcMain.handle('chat:send', async (event, payload: string | {
    conversationId?: string
    turns?: { role: 'user' | 'model'; text: string }[]
    streamId?: string
  }) => {
    const message = typeof payload === 'string'
      ? payload
      : payload.turns?.filter((turn) => turn.role === 'user').slice(-1)[0]?.text ?? ''
    const conversationId = typeof payload === 'string' ? '' : payload.conversationId ?? ''
    const requestId = typeof payload === 'string' ? '' : payload.streamId ?? ''
    const ramCleanupApproved = approveRamCleanupForReply(message)
    setBrowserToolExecutor(null)
    try {
      const browserAppRequest = getBrowserAppControlRequest(message)
      if (browserAppRequest) {
        const result = await withDesktopTaskLifecycle(event.sender, (reportProgress) =>
          executeToolWithProgress(
            browserAppRequest.toolName,
            { app_name: browserAppRequest.appName },
            message,
            reportProgress,
          ))
        return { text: result }
      }
      if (isLikelyWebAgentRequest(message)) {
        if (!nativeHost) throw new Error('The Jarvis Web Agent native host is not ready.')
        if (nativeHost.isEnabled()) await nativeHost.connectIfEnabled()
        if (nativeHost.status !== 'connected' && nativeHost.status !== 'working') {
          throw new Error('Enable the Jarvis Web Agent for Chrome or Edge in Settings, then try again.')
        }
        const webRequest =
          typeof payload === 'string'
            ? { conversationId: randomUUID(), turns: [{ role: 'user' as const, text: payload }] }
            : {
                conversationId: payload.conversationId ?? randomUUID(),
                turns: payload.turns?.length
                  ? payload.turns
                  : [{ role: 'user' as const, text: message }]
              }
        return (await webPortModulePromise).handleWebChatSend(webRequest)
      }
      const chatMessage = message
      if (
        nativeHost &&
        (nativeHost.isEnabled() ||
          nativeHost.status === 'connected' ||
          nativeHost.status === 'working')
      ) {
        if (nativeHost.isEnabled()) await nativeHost.connectIfEnabled()
        if (nativeHost.status !== 'connected' && nativeHost.status !== 'working') {
          throw new Error('Jarvis Web Agent is not connected. Open/enable the browser extension and try again.')
        }
        const conversationIdForBrowser =
          conversationId && /^[a-f0-9-]{36}$/i.test(conversationId)
            ? conversationId
            : randomUUID()
        setBrowserToolExecutor(createBrowserToolExecutor(conversationIdForBrowser))
      } else {
        setBrowserToolExecutor(null)
      }
      const response = await withDesktopTaskLifecycle(event.sender, (reportProgress) =>
        chatSession.sendStream(
          chatMessage,
          (chunk, done) => {
            if (chunk) event.sender.send('chat:stream', { conversationId, requestId, text: chunk, done })
          },
          reportProgress,
        ))
      return typeof response === 'string' ? { text: response } : response
    } finally {
      setBrowserToolExecutor(null)
      if (ramCleanupApproved) clearRamCleanupConfirmation()
    }
  })
  ipcMain.handle('chat:send-vision', async (event, message: unknown, source: unknown, data: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized vision chat request.')
    if (typeof message !== 'string' || !message.trim()) throw new Error('A text prompt is required with a vision image.')
    const frame = parseVisionFrame(source, data)
    const ramCleanupApproved = approveRamCleanupForReply(message)
    try {
      return await withDesktopTaskLifecycle(event.sender, (reportProgress) =>
        chatSession.send(
          message,
          (ackText) => emitChatAcknowledgment(event.sender, ackText, false),
          frame,
          reportProgress,
        ))
    } finally {
      if (ramCleanupApproved) clearRamCleanupConfirmation()
    }
  })
  ipcMain.handle('chat:history', () => chatSession.getHistory())
  ipcMain.handle('chat:clear', () => { chatSession.clearHistory(); return true })

  ipcMain.handle('chat:send-stream', async (event, message: string) => {
    const ramCleanupApproved = approveRamCleanupForReply(message)
    try {
      return await withDesktopTaskLifecycle(event.sender, (reportProgress) =>
        chatSession.sendStream(
          message,
          (chunk, done) => { event.sender.send('chat:chunk', { chunk, done }) },
          reportProgress,
        ))
    } finally {
      if (ramCleanupApproved) clearRamCleanupConfirmation()
    }
  })

  ipcMain.handle('chat:send-voice', async (event, conversationId: unknown) => {
    try {
      await startLiveVoiceChat(
        event.sender,
        'chat:voice-event',
        resolveLiveVoiceConversationId(conversationId),
      )
      return { ok: true }
    } catch (error) {
      const message = sanitizeApiKeyText(error)
      return { ok: false, error: message }
    }
  })
  ipcMain.handle('chat:stop-voice', () => {
    stopGeminiLiveVoiceChat()
    stopOpenAILiveVoiceChat()
    liveVoiceWebAgentExecutors.clear()
    return { ok: true }
  })
  ipcMain.handle('chat:switch-character', async (event, text: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized character switch request.')
    if (typeof text !== 'string' || text.length > 2_000) {
      throw new Error('Invalid character switch request.')
    }
    return switchGeminiLiveCharacterFromText(text)
  })
  ipcMain.handle('chat:set-vision-permission', (event, source: unknown, enabled: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized vision permission change.')
    if (source !== 'screen' || typeof enabled !== 'boolean') {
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
    if (typeof requestId !== 'string' || source !== 'screen') {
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
  ipcMain.handle('voice:start', async (event, conversationId: unknown) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized voice start request.')
    await startLiveVoiceChat(
      event.sender,
      'voice:event',
      resolveLiveVoiceConversationId(conversationId),
    )
    return { status: 'connected' }
  })
  ipcMain.handle('voice:stop', (event) => {
    if (event.sender !== win?.webContents) throw new Error('Unauthorized voice stop request.')
    webVoiceSessionActive = false
    stopGeminiLiveVoiceChat()
    stopOpenAILiveVoiceChat()
    liveVoiceWebAgentExecutors.clear()
    if (!event.sender.isDestroyed()) {
      event.sender.send('voice:event', { type: 'status', status: 'disconnected' })
    }
    return { status: 'disconnected' }
  })
  ipcMain.on('voice:audio', (event, input: unknown) => {
    if (event.sender !== win?.webContents) {
      console.warn('[voice] Rejected audio from an untrusted WebContents.')
      return
    }
    if (!webVoiceSessionActive) {
      event.sender.send('voice:event', {
        type: 'error',
        message: 'Voice session is not connected.'
      })
      return
    }
    if (
      typeof input !== 'string' ||
      input.length === 0 ||
      input.length > 1_398_104 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input)
    ) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('voice:event', { type: 'error', message: 'Voice audio data was invalid.' })
      }
      return
    }
    const pcmAudio = Buffer.from(input, 'base64')
    if (pcmAudio.length === 0) {
      if (!event.sender.isDestroyed()) {
        event.sender.send('voice:event', { type: 'error', message: 'Voice audio data was invalid.' })
      }
      return
    }
    sendGeminiLiveMicrophoneAudio(pcmAudio)
    sendOpenAILiveMicrophoneAudio(pcmAudio)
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
    setSystemAwarenessAccount(nextUserId)
    setDownloadHistoryAccount(nextUserId)
    setReminderAccount(nextUserId)
    setActiveNotificationUser(nextUserId)
    setRemoteControlUser(nextUserId, nextUserId ? remoteControlToken : null)
    previousForegroundProcess = ''
    idleTriggerHandled = false
    lateNightFirstReminderDay = ''
    weatherCheckDay = ''
    weatherSuggestionDay = ''
    pendingScreenTimeReminder = false
    clearRamCleanupConfirmation()
    if (previousUserId !== nextUserId) {
      pendingHighRamUsageValue = 0
      if (lateNightSecondReminder) clearTimeout(lateNightSecondReminder)
      lateNightSecondReminder = null
    }
    if (nextUserId) {
      setOnlineStatus(nextUserId, remoteControlToken)
      if (pendingHighRamUsageValue > 0) dispatchHighRamAlert(pendingHighRamUsageValue)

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

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return

  preventSystemSleep()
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
  setHighRamUsageHandler(dispatchHighRamAlert)
  registerIpcHandlers()
  const extensionPath = app.isPackaged
    ? path.join(process.resourcesPath, 'nanobrowser-extension')
    : path.join(app.getAppPath(), 'webautomation-port', 'nanobrowser', 'dist')
  nativeHost = new NativeHostBridge(
    extensionPath,
    (status) => win && !win.isDestroyed() && win.webContents.send('web-agent:status', status),
    (conversationId, interaction) => win && !win.isDestroyed() &&
      win.webContents.send('web-agent:prompt', { conversationId, interaction }),
    (conversationId, promptId) => win && !win.isDestroyed() &&
      win.webContents.send('web-agent:prompt-closed', { conversationId, promptId }),
  )
  try {
    await nativeHost.start()
  } catch (error) {
    console.error('[web-agent] Native host failed to start.', error)
  }
  const webPort = await webPortModulePromise
  webPort.configureWebPortRuntime({
    getWindow: () => win,
    nativeHost,
    getApiKey: getGeminiKey,
    getCreditOptimizationEnabled: () => creditOptimizationEnabled,
  })
  if (process.platform === 'win32' && app.isPackaged) {
    try {
      await enableAutoStartByDefault()
    } catch (error) {
      console.error('[AutoStart] Could not enable startup at Windows sign-in:', error)
    }
  }
  const startHidden = isStartup && createTray()
  createWindow(!startHidden)
  startSystemMonitor()
  startProactiveMonitor()
})