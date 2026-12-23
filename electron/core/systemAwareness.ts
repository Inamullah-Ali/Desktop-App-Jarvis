import fs from 'node:fs'
import path from 'node:path'
import { getAccountDataDirectory } from './accountData'

interface AppUseEntry {
  day: string
  hour: number
  app: string
  timestamp: number
}

interface AwarenessData {
  appUse: AppUseEntry[]
  routineSuggestionDays: Record<string, string>
  dailyEventDays: Record<string, string>
}

interface AppTransition {
  app: string
  timestamp: number
}

const HISTORY_LIMIT = 500
const RECENT_TRANSITION_LIMIT = 6
const SCREEN_IDLE_RESET_MS = 5 * 60 * 1000
const SCREEN_TIME_THRESHOLD_SECONDS = 90 * 60
const VALID_APP_NAME = /^[a-zA-Z0-9._ -]{1,60}$/

let activeUserId: string | null = null
let awarenessData: AwarenessData = { appUse: [], routineSuggestionDays: {}, dailyEventDays: {} }
let activeProcessName = ''
let activeAppLabel = ''
let activeAppSince = 0
let recentTransitions: AppTransition[] = []
let lastScreenTick = 0
let continuousScreenMs = 0
let screenTimeThresholdReported = false
let ramCleanupPromptExpiresAt = 0
let ramCleanupApproved = false
let ramCleanupProtectedProcessName = ''

function localDay(timestamp: number): string {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function getAwarenessFile(): string | null {
  if (!activeUserId) return null
  return path.join(getAccountDataDirectory(activeUserId), 'awareness', 'local-activity.json')
}

function isAppUseEntry(value: unknown): value is AppUseEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return typeof entry.day === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(entry.day)
    && Number.isInteger(entry.hour)
    && Number(entry.hour) >= 0
    && Number(entry.hour) <= 23
    && typeof entry.app === 'string'
    && VALID_APP_NAME.test(entry.app)
    && Number.isSafeInteger(entry.timestamp)
}

function persistAwarenessData(): void {
  const file = getAwarenessFile()
  if (!file) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(awarenessData, null, 2), { encoding: 'utf-8', mode: 0o600 })
}

export function setSystemAwarenessAccount(userId: string | null): void {
  activeUserId = userId
  awarenessData = { appUse: [], routineSuggestionDays: {}, dailyEventDays: {} }
  activeProcessName = ''
  activeAppLabel = ''
  activeAppSince = 0
  recentTransitions = []
  lastScreenTick = 0
  continuousScreenMs = 0
  screenTimeThresholdReported = false
  clearRamCleanupConfirmation()

  const file = getAwarenessFile()
  if (!file || !fs.existsSync(file)) return

  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (!parsed || typeof parsed !== 'object') throw new Error('Awareness data must be an object.')
    const record = parsed as Record<string, unknown>
    const appUse = Array.isArray(record.appUse) ? record.appUse.filter(isAppUseEntry) : []
    const suggestions = record.routineSuggestionDays
    const dailyEvents = record.dailyEventDays
    awarenessData = {
      appUse: appUse.slice(-HISTORY_LIMIT),
      routineSuggestionDays: suggestions && typeof suggestions === 'object' && !Array.isArray(suggestions)
        ? Object.fromEntries(Object.entries(suggestions).filter(([app, day]) =>
          VALID_APP_NAME.test(app) && typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day),
        ))
        : {},
      dailyEventDays: dailyEvents && typeof dailyEvents === 'object' && !Array.isArray(dailyEvents)
        ? Object.fromEntries(Object.entries(dailyEvents).filter(([key, day]) =>
          /^[a-z0-9._-]{1,60}$/i.test(key) && typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day),
        ))
        : {},
    }
  } catch (error) {
    console.error('[SystemAwareness] Could not load local activity history:', error)
  }
}

export function formatForegroundApp(processName: string): string {
  const name = processName.toLowerCase().replace(/\.exe$/, '')
  if (name === 'code' || name === 'code-insiders') return 'VS Code'
  if (name === 'chrome') return 'Chrome'
  if (name === 'msedge') return 'Microsoft Edge'
  if (name === 'firefox') return 'Firefox'
  if (name === 'explorer') return 'File Explorer'
  const safeName = processName.replace(/[^a-zA-Z0-9 ._-]/g, '').slice(0, 40)
  return safeName || 'another app'
}

export function recordForegroundProcess(processName: string, timestamp = Date.now()): boolean {
  const normalized = processName.trim().replace(/\.exe$/i, '').toLowerCase()
  if (!normalized || !/^[a-z0-9._-]{1,60}$/.test(normalized)) return false
  if (normalized === activeProcessName) return false

  activeProcessName = normalized
  activeAppLabel = formatForegroundApp(normalized)
  activeAppSince = timestamp
  recentTransitions.push({ app: activeAppLabel, timestamp })
  recentTransitions = recentTransitions.slice(-RECENT_TRANSITION_LIMIT)

  if (activeUserId) {
    awarenessData.appUse.push({
      day: localDay(timestamp),
      hour: new Date(timestamp).getHours(),
      app: activeAppLabel,
      timestamp,
    })
    awarenessData.appUse = awarenessData.appUse
      .filter((entry) => timestamp - entry.timestamp <= 30 * 24 * 60 * 60 * 1000)
      .slice(-HISTORY_LIMIT)
    try {
      persistAwarenessData()
    } catch (error) {
      console.error('[SystemAwareness] Could not save local activity history:', error)
    }
  }
  return true
}

export function getSystemAwarenessContext(now = Date.now()): string {
  if (!activeAppLabel) return ''
  const activeMinutes = Math.max(0, Math.floor((now - activeAppSince) / 60_000))
  const recentApps = recentTransitions.slice(0, -1).slice(-3).map((entry) => entry.app)
  const daypart = new Date(now).getHours() < 12
    ? 'morning'
    : new Date(now).getHours() < 18 ? 'afternoon' : new Date(now).getHours() < 21 ? 'evening' : 'night'
  return [
    '[LOCAL PC CONTEXT:',
    `active app: ${activeAppLabel}`,
    `active for: ${activeMinutes} min`,
    `recently used: ${recentApps.length ? recentApps.join(', ') : 'no recent app switch recorded'}`,
    `time of day: ${daypart}`,
    'Only app names and durations are known; screen contents are not captured.]',
  ].join(' ')
}

export function getActiveProcessName(): string {
  return activeProcessName
}

export function getDailyRoutineSuggestion(now = Date.now()): string | null {
  if (!activeUserId) return null
  const date = new Date(now)
  const today = localDay(now)
  const currentHour = date.getHours()
  const currentHourEntries = awarenessData.appUse.filter((entry) =>
    entry.hour === currentHour && entry.day !== today && now - entry.timestamp <= 14 * 24 * 60 * 60 * 1000,
  )
  const candidates = new Map<string, Set<string>>()
  for (const entry of currentHourEntries) {
    const days = candidates.get(entry.app) ?? new Set<string>()
    days.add(entry.day)
    candidates.set(entry.app, days)
  }

  const usedToday = new Set(awarenessData.appUse.filter((entry) => entry.day === today).map((entry) => entry.app))
  for (const [app, days] of candidates) {
    if (days.size < 3 || usedToday.has(app) || awarenessData.routineSuggestionDays[app] === today) continue
    awarenessData.routineSuggestionDays[app] = today
    try {
      persistAwarenessData()
    } catch (error) {
      console.error('[SystemAwareness] Could not save routine suggestion state:', error)
    }
    return app
  }
  return null
}

export function claimDailyAwarenessEvent(key: string, now = Date.now()): boolean {
  if (!activeUserId || !/^[a-z0-9._-]{1,60}$/i.test(key)) return false
  const today = localDay(now)
  if (awarenessData.dailyEventDays[key] === today) return false
  awarenessData.dailyEventDays[key] = today
  try {
    persistAwarenessData()
  } catch (error) {
    console.error('[SystemAwareness] Could not save daily event state:', error)
    return false
  }
  return true
}

export function updateContinuousScreenTime(
  idleSeconds: number,
  locked: boolean,
  now = Date.now(),
): { seconds: number; thresholdReached: boolean } {
  const delta = lastScreenTick ? Math.min(Math.max(0, now - lastScreenTick), 10_000) : 0
  lastScreenTick = now

  if (locked) {
    continuousScreenMs = 0
    screenTimeThresholdReported = false
    return { seconds: 0, thresholdReached: false }
  }

  if (idleSeconds < SCREEN_IDLE_RESET_MS / 1000) {
    continuousScreenMs += delta
  } else {
    continuousScreenMs = 0
    screenTimeThresholdReported = false
  }

  const seconds = Math.floor(continuousScreenMs / 1000)
  const thresholdReached = seconds >= SCREEN_TIME_THRESHOLD_SECONDS && !screenTimeThresholdReported
  if (thresholdReached) screenTimeThresholdReported = true
  return { seconds, thresholdReached }
}

function isAffirmativeRamConfirmation(message: string): boolean {
  const normalized = message.trim().toLowerCase().replace(/[.!?،,]/g, ' ')
  if (
    !normalized
    || /\b(no|nope|nah|not|nahi|nahin|mat|cancel|don't|dont|only|except|but|however|unless)\b/.test(normalized)
  ) return false
  return /^(yes|yeah|yep|sure|okay|ok|haan|han|ji|jee|bilkul|kar do|band kar do)(\b|$)/.test(normalized)
}

export function armRamCleanupConfirmation(
  now = Date.now(),
  protectedProcessName = activeProcessName,
): void {
  ramCleanupPromptExpiresAt = now + 60_000
  ramCleanupApproved = false
  ramCleanupProtectedProcessName = protectedProcessName
}

export function approveRamCleanupForReply(message: string, now = Date.now()): boolean {
  if (!ramCleanupPromptExpiresAt || now > ramCleanupPromptExpiresAt) {
    clearRamCleanupConfirmation()
    return false
  }
  if (!isAffirmativeRamConfirmation(message)) {
    clearRamCleanupConfirmation()
    return false
  }
  ramCleanupApproved = true
  return true
}

export function consumeRamCleanupApproval(
  message: string,
  now = Date.now(),
): { authorized: boolean; protectedProcessName: string } {
  if (!ramCleanupPromptExpiresAt || now > ramCleanupPromptExpiresAt) {
    clearRamCleanupConfirmation()
    return { authorized: false, protectedProcessName: '' }
  }
  const approved = ramCleanupApproved || isAffirmativeRamConfirmation(message)
  const protectedProcessName = approved ? ramCleanupProtectedProcessName : ''
  clearRamCleanupConfirmation()
  return { authorized: approved, protectedProcessName }
}

export function clearRamCleanupConfirmation(): void {
  ramCleanupPromptExpiresAt = 0
  ramCleanupApproved = false
  ramCleanupProtectedProcessName = ''
}
