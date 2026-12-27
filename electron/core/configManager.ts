import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { safeStorage } from 'electron'
import { getAccountDataDirectory } from './accountData'
import { isApiKeySyncSnapshot, type ApiKeySyncSnapshot } from './apiKeySync'

export const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite'

let activeUserId: string | null = null

export type GeminiApiConfigurationStatus =
  | 'not_tested'
  | 'connected'
  | 'quota_exceeded'
  | 'unavailable'
  | 'timeout'
  | 'invalid_key'
  | 'permission_or_billing'
  | 'error'

export type GeminiApiConfigurationSummary = {
  id: string
  label: string
  accountLabel: string
  projectLabel: string
  status: GeminiApiConfigurationStatus
  lastTestedAt: number | null
  lastError: string | null
  active: boolean
}

type StoredGeminiApiConfiguration = Omit<GeminiApiConfigurationSummary, 'active'> & {
  encryptedApiKey: string
}

const GEMINI_CONFIGURATION_FIELD = 'gemini_configurations'
const ACTIVE_GEMINI_CONFIGURATION_FIELD = 'active_gemini_configuration_id'
const API_KEY_SYNC_PASSPHRASE_FIELD = 'api_key_sync_passphrase_encrypted'
const LEGACY_PLAYWRIGHT_MCP_EXTENSION_TOKEN_FIELD = 'playwright_mcp_extension_token_encrypted'

export function setConfigAccount(userId: string | null): void {
  if (userId) getAccountDataDirectory(userId)
  activeUserId = userId
  if (userId) {
    const config = loadConfig()
    if (Object.prototype.hasOwnProperty.call(config, LEGACY_PLAYWRIGHT_MCP_EXTENSION_TOKEN_FIELD)) {
      delete config[LEGACY_PLAYWRIGHT_MCP_EXTENSION_TOKEN_FIELD]
      saveConfig(config)
    }
    if (safeStorage.isEncryptionAvailable()) migrateLegacyApiKeys()
  }
}

export function getConfigAccountUserId(): string | null {
  return activeUserId
}

function getConfigFile(): string | null {
  if (!activeUserId) return null
  return path.join(getAccountDataDirectory(activeUserId), 'config', 'api_keys.json')
}

// ── Helpers ────────────────────────────────────────────────────────────────
function ensureConfigDir(configFile: string): void {
  fs.mkdirSync(path.dirname(configFile), { recursive: true })
}

function loadConfig(): Record<string, any> {
  const configFile = getConfigFile()
  if (!configFile || !fs.existsSync(configFile)) return {}
  try {
    const raw = fs.readFileSync(configFile, 'utf-8')
    return JSON.parse(raw)
  } catch (e) {
    console.error('[Config] Failed to load account settings:', e)
    return {}
  }
}

function saveConfig(data: Record<string, any>): void {
  const configFile = getConfigFile()
  if (!configFile) throw new Error('Cannot save settings without an active account.')
  ensureConfigDir(configFile)
  fs.writeFileSync(configFile, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 })
}

function patchConfig(fields: Record<string, any>): void {
  const data = loadConfig()
  Object.assign(data, fields)
  saveConfig(data)
}

// ── API Key ────────────────────────────────────────────────────────────────
export function configExists(): boolean {
  const configFile = getConfigFile()
  return !!configFile && fs.existsSync(configFile)
}

function requireSecureStorage(): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Operating-system secure storage is unavailable. Secrets were not read or saved.')
  }
}

function encryptApiKey(apiKey: string): string {
  requireSecureStorage()
  return safeStorage.encryptString(apiKey).toString('base64')
}

function decryptApiKey(encryptedApiKey: string): string {
  requireSecureStorage()
  return safeStorage.decryptString(Buffer.from(encryptedApiKey, 'base64'))
}

function isConfigurationStatus(value: unknown): value is GeminiApiConfigurationStatus {
  return value === 'not_tested'
    || value === 'connected'
    || value === 'quota_exceeded'
    || value === 'unavailable'
    || value === 'timeout'
    || value === 'invalid_key'
    || value === 'permission_or_billing'
    || value === 'error'
}

function isStoredGeminiConfiguration(value: unknown): value is StoredGeminiApiConfiguration {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.id === 'string'
    && typeof record.label === 'string'
    && typeof record.accountLabel === 'string'
    && typeof record.projectLabel === 'string'
    && typeof record.encryptedApiKey === 'string'
    && isConfigurationStatus(record.status)
    && (record.lastTestedAt === null || typeof record.lastTestedAt === 'number')
    && (record.lastError === null || typeof record.lastError === 'string')
}

function readGeminiConfigurations(config: Record<string, any>): StoredGeminiApiConfiguration[] {
  const configurations: unknown = config[GEMINI_CONFIGURATION_FIELD]
  return Array.isArray(configurations) ? configurations.filter(isStoredGeminiConfiguration) : []
}

function migrateLegacyApiKeys(): void {
  if (!activeUserId) return
  const config = loadConfig()
  let changed = false
  const configurations = readGeminiConfigurations(config)
  let activeId = typeof config[ACTIVE_GEMINI_CONFIGURATION_FIELD] === 'string'
    ? config[ACTIVE_GEMINI_CONFIGURATION_FIELD] as string
    : ''

  if (typeof config.gemini_api_key === 'string' && config.gemini_api_key.trim()) {
    const key = config.gemini_api_key.trim()
    const id = randomUUID()
    configurations.push({
      id,
      label: 'Imported Gemini configuration',
      accountLabel: '',
      projectLabel: '',
      encryptedApiKey: encryptApiKey(key),
      status: 'not_tested',
      lastTestedAt: null,
      lastError: null,
    })
    if (!activeId || !configurations.some((configuration) => configuration.id === activeId)) activeId = id
    delete config.gemini_api_key
    changed = true
  }

  if (typeof config.openai_api_key === 'string' && config.openai_api_key.trim()) {
    config.openai_api_key_encrypted = encryptApiKey(config.openai_api_key.trim())
    delete config.openai_api_key
    changed = true
  }

  if (changed) {
    config[GEMINI_CONFIGURATION_FIELD] = configurations
    if (activeId) config[ACTIVE_GEMINI_CONFIGURATION_FIELD] = activeId
    saveConfig(config)
  }
}

function getAccountConfigWithMigratedKeys(): Record<string, any> {
  let config = loadConfig()
  if (typeof config.gemini_api_key === 'string' || typeof config.openai_api_key === 'string') {
    migrateLegacyApiKeys()
    config = loadConfig()
  }
  const configurations = readGeminiConfigurations(config)
  const activeId = config[ACTIVE_GEMINI_CONFIGURATION_FIELD]
  if (
    configurations.length > 0
    && (typeof activeId !== 'string' || !configurations.some((configuration) => configuration.id === activeId))
  ) {
    config[ACTIVE_GEMINI_CONFIGURATION_FIELD] = configurations[0].id
    saveConfig(config)
  }
  return config
}

function getActiveStoredGeminiConfiguration(config = getAccountConfigWithMigratedKeys()): StoredGeminiApiConfiguration | null {
  const activeId = config[ACTIVE_GEMINI_CONFIGURATION_FIELD]
  if (typeof activeId !== 'string') return null
  return readGeminiConfigurations(config).find((configuration) => configuration.id === activeId) ?? null
}

function summarizeGeminiConfiguration(
  configuration: StoredGeminiApiConfiguration,
  activeId: string | null,
): GeminiApiConfigurationSummary {
  return {
    id: configuration.id,
    label: configuration.label,
    accountLabel: configuration.accountLabel,
    projectLabel: configuration.projectLabel,
    status: configuration.status,
    lastTestedAt: configuration.lastTestedAt,
    lastError: configuration.lastError,
    active: configuration.id === activeId,
  }
}

function cleanConfigurationLabel(value: string, fieldName: string, required: boolean, apiKey?: string): string {
  const clean = sanitizeApiKeyText(value.trim(), apiKey).slice(0, 80)
  if (required && !clean) throw new Error(`${fieldName} is required.`)
  return clean
}

export function sanitizeApiKeyText(value: unknown, apiKey?: string): string {
  let message = value instanceof Error ? value.message : String(value)
  if (apiKey) message = message.split(apiKey).join('[REDACTED API KEY]')
  return message.replace(
    /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_-]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b/g,
    '[REDACTED API KEY]',
  )
}

export function classifyGeminiApiError(error: unknown, apiKey?: string): {
  status: GeminiApiConfigurationStatus
  message: string
} {
  const message = sanitizeApiKeyText(error, apiKey).slice(0, 2_000)
  const normalized = message.toLowerCase()
  if (/\b429\b|resource_exhausted|quota exceeded|rate limit/.test(normalized)) {
    return { status: 'quota_exceeded', message }
  }
  if (/\b503\b|unavailable|service unavailable/.test(normalized)) {
    return { status: 'unavailable', message }
  }
  if (/\b504\b|deadline_exceeded|timed? out|timeout/.test(normalized)) {
    return { status: 'timeout', message }
  }
  if (/\b401\b|api[_ ]key.{0,30}(invalid|not valid)|invalid api key/.test(normalized)) {
    return { status: 'invalid_key', message }
  }
  if (/\b403\b|permission|billing|not authorized/.test(normalized)) {
    return { status: 'permission_or_billing', message }
  }
  return { status: 'error', message }
}

export function listGeminiApiConfigurations(): GeminiApiConfigurationSummary[] {
  const config = getAccountConfigWithMigratedKeys()
  const activeId = typeof config[ACTIVE_GEMINI_CONFIGURATION_FIELD] === 'string'
    ? config[ACTIVE_GEMINI_CONFIGURATION_FIELD] as string
    : null
  return readGeminiConfigurations(config).map((configuration) =>
    summarizeGeminiConfiguration(configuration, activeId),
  )
}

export function getGeminiApiConfigurationId(): string | null {
  const config = getAccountConfigWithMigratedKeys()
  const active = getActiveStoredGeminiConfiguration(config)
  return active?.id ?? null
}

export function addGeminiApiConfiguration(input: {
  apiKey: string
  label: string
  accountLabel?: string
  projectLabel?: string
}): GeminiApiConfigurationSummary {
  const apiKey = input.apiKey.trim()
  if (apiKey.length < 20) throw new Error('Gemini API key is too short.')
  const config = getAccountConfigWithMigratedKeys()
  const configuration: StoredGeminiApiConfiguration = {
    id: randomUUID(),
    label: cleanConfigurationLabel(input.label, 'Configuration label', true, apiKey),
    accountLabel: cleanConfigurationLabel(input.accountLabel ?? '', 'Account label', false, apiKey),
    projectLabel: cleanConfigurationLabel(input.projectLabel ?? '', 'Project label', false, apiKey),
    encryptedApiKey: encryptApiKey(apiKey),
    status: 'not_tested',
    lastTestedAt: null,
    lastError: null,
  }
  const configurations = readGeminiConfigurations(config)
  configurations.push(configuration)
  config[GEMINI_CONFIGURATION_FIELD] = configurations
  const configuredActiveId = config[ACTIVE_GEMINI_CONFIGURATION_FIELD]
  const activeId = typeof configuredActiveId === 'string'
    && configurations.some((candidate) => candidate.id === configuredActiveId)
    ? configuredActiveId
    : configuration.id
  if (activeId === configuration.id) {
    config[ACTIVE_GEMINI_CONFIGURATION_FIELD] = activeId
    config.chat_provider = 'gemini'
  }
  saveConfig(config)
  return summarizeGeminiConfiguration(configuration, activeId)
}

export function updateGeminiApiConfiguration(input: {
  id: string
  apiKey?: string
  label: string
  accountLabel?: string
  projectLabel?: string
}): GeminiApiConfigurationSummary {
  const config = getAccountConfigWithMigratedKeys()
  const configurations = readGeminiConfigurations(config)
  const index = configurations.findIndex((configuration) => configuration.id === input.id)
  if (index < 0) throw new Error('Gemini API configuration was not found.')
  const current = configurations[index]
  const apiKey = input.apiKey?.trim()
  configurations[index] = {
    ...current,
    label: cleanConfigurationLabel(input.label, 'Configuration label', true, apiKey),
    accountLabel: cleanConfigurationLabel(input.accountLabel ?? '', 'Account label', false, apiKey),
    projectLabel: cleanConfigurationLabel(input.projectLabel ?? '', 'Project label', false, apiKey),
    ...(apiKey
      ? {
          encryptedApiKey: encryptApiKey(apiKey),
          status: 'not_tested' as const,
          lastTestedAt: null,
          lastError: null,
        }
      : {}),
  }
  config[GEMINI_CONFIGURATION_FIELD] = configurations
  saveConfig(config)
  const activeId = typeof config[ACTIVE_GEMINI_CONFIGURATION_FIELD] === 'string'
    ? config[ACTIVE_GEMINI_CONFIGURATION_FIELD] as string
    : null
  return summarizeGeminiConfiguration(configurations[index], activeId)
}

export function getGeminiApiConfigurationKey(id: string): string | null {
  const config = getAccountConfigWithMigratedKeys()
  const configuration = readGeminiConfigurations(config).find((candidate) => candidate.id === id)
  return configuration ? decryptApiKey(configuration.encryptedApiKey) : null
}

export function updateGeminiApiConfigurationTest(
  id: string,
  status: GeminiApiConfigurationStatus,
  error?: unknown,
  apiKey?: string,
): void {
  const config = getAccountConfigWithMigratedKeys()
  const configurations = readGeminiConfigurations(config)
  const configuration = configurations.find((candidate) => candidate.id === id)
  if (!configuration) throw new Error('Gemini API configuration was not found.')
  configuration.status = status
  configuration.lastTestedAt = Date.now()
  configuration.lastError = error === undefined ? null : sanitizeApiKeyText(error, apiKey).slice(0, 1_000)
  config[GEMINI_CONFIGURATION_FIELD] = configurations
  saveConfig(config)
}

export function activateGeminiApiConfiguration(id: string): GeminiApiConfigurationSummary {
  const config = getAccountConfigWithMigratedKeys()
  const configuration = readGeminiConfigurations(config).find((candidate) => candidate.id === id)
  if (!configuration) throw new Error('Gemini API configuration was not found.')
  config[ACTIVE_GEMINI_CONFIGURATION_FIELD] = id
  config.chat_provider = 'gemini'
  saveConfig(config)
  return summarizeGeminiConfiguration(configuration, id)
}

export function removeGeminiApiConfiguration(id: string): void {
  const config = getAccountConfigWithMigratedKeys()
  const configurations = readGeminiConfigurations(config)
  if (!configurations.some((configuration) => configuration.id === id)) {
    throw new Error('Gemini API configuration was not found.')
  }
  config[GEMINI_CONFIGURATION_FIELD] = configurations.filter((configuration) => configuration.id !== id)
  if (config[ACTIVE_GEMINI_CONFIGURATION_FIELD] === id) {
    delete config[ACTIVE_GEMINI_CONFIGURATION_FIELD]
  }
  saveConfig(config)
}

export function saveApiKeys(geminiApiKey: string): void {
  const key = geminiApiKey.trim()
  if (key.length < 20) throw new Error('Gemini API key is invalid or too short.')
  const data = getAccountConfigWithMigratedKeys()
  const configurations = readGeminiConfigurations(data)
  const active = getActiveStoredGeminiConfiguration(data)
  if (active) {
    active.encryptedApiKey = encryptApiKey(key)
    active.status = 'not_tested'
    active.lastTestedAt = null
    active.lastError = null
    data[GEMINI_CONFIGURATION_FIELD] = configurations
  } else {
    const configuration: StoredGeminiApiConfiguration = {
      id: randomUUID(),
      label: 'Gemini configuration',
      accountLabel: '',
      projectLabel: '',
      encryptedApiKey: encryptApiKey(key),
      status: 'not_tested',
      lastTestedAt: null,
      lastError: null,
    }
    configurations.push(configuration)
    data[GEMINI_CONFIGURATION_FIELD] = configurations
    data[ACTIVE_GEMINI_CONFIGURATION_FIELD] = configuration.id
  }
  data.chat_provider = 'gemini'
  saveConfig(data)
}

export function saveOpenAIKey(openaiApiKey: string): void {
  const key = openaiApiKey.trim()
  if (!key) throw new Error('OpenAI API key cannot be empty.')
  const data = getAccountConfigWithMigratedKeys()
  data.openai_api_key_encrypted = encryptApiKey(key)
  data.chat_provider = 'openai'
  saveConfig(data)
}

export function loadApiKeys(): Record<string, any> {
  return getAccountConfigWithMigratedKeys()
}

export function getGeminiKey(): string | null {
  const configuration = getActiveStoredGeminiConfiguration()
  return configuration ? decryptApiKey(configuration.encryptedApiKey) : null
}

export function getOpenAIKey(): string | null {
  const config = getAccountConfigWithMigratedKeys()
  const encrypted = config.openai_api_key_encrypted
  if (typeof encrypted === 'string' && encrypted) return decryptApiKey(encrypted)
  return null
}

export function getApiKeySyncState(): {
  hasLocalKeys: boolean
  hasCachedPassphrase: boolean
} {
  const config = getAccountConfigWithMigratedKeys()
  return {
    hasLocalKeys:
      readGeminiConfigurations(config).length > 0
      || (typeof config.openai_api_key_encrypted === 'string' && config.openai_api_key_encrypted.length > 0),
    hasCachedPassphrase:
      typeof config[API_KEY_SYNC_PASSPHRASE_FIELD] === 'string'
      && config[API_KEY_SYNC_PASSPHRASE_FIELD].length > 0,
  }
}

export function cacheApiKeySyncPassphrase(passphrase: string): void {
  patchConfig({ [API_KEY_SYNC_PASSPHRASE_FIELD]: encryptApiKey(passphrase) })
}

export function getCachedApiKeySyncPassphrase(): string | null {
  const encrypted = getAccountConfigWithMigratedKeys()[API_KEY_SYNC_PASSPHRASE_FIELD]
  return typeof encrypted === 'string' && encrypted ? decryptApiKey(encrypted) : null
}

export function createApiKeySyncSnapshot(): ApiKeySyncSnapshot | null {
  const config = getAccountConfigWithMigratedKeys()
  const geminiConfigurations = readGeminiConfigurations(config).map((configuration) => ({
    id: configuration.id,
    label: configuration.label,
    accountLabel: configuration.accountLabel,
    projectLabel: configuration.projectLabel,
    apiKey: decryptApiKey(configuration.encryptedApiKey),
  }))
  const encryptedOpenAIKey = config.openai_api_key_encrypted
  const openaiApiKey =
    typeof encryptedOpenAIKey === 'string' && encryptedOpenAIKey
      ? decryptApiKey(encryptedOpenAIKey)
      : null
  if (geminiConfigurations.length === 0 && !openaiApiKey) return null
  const activeId = config[ACTIVE_GEMINI_CONFIGURATION_FIELD]
  const configuredProvider = config.chat_provider
  const chatProvider =
    configuredProvider === 'openai' && openaiApiKey
      ? 'openai'
      : configuredProvider === 'gemini' && geminiConfigurations.length > 0
        ? 'gemini'
        : geminiConfigurations.length > 0
          ? 'gemini'
          : openaiApiKey
            ? 'openai'
            : null
  const snapshot: ApiKeySyncSnapshot = {
    version: 1,
    geminiConfigurations,
    activeGeminiConfigurationId:
      typeof activeId === 'string' && geminiConfigurations.some((configuration) => configuration.id === activeId)
        ? activeId
        : geminiConfigurations[0]?.id ?? null,
    openaiApiKey,
    chatProvider,
  }
  if (!isApiKeySyncSnapshot(snapshot)) throw new Error('Local API key data cannot be synchronized.')
  return snapshot
}

export function restoreApiKeySyncSnapshot(snapshot: unknown): void {
  if (!isApiKeySyncSnapshot(snapshot)) throw new Error('The cloud API key data is invalid.')
  const config = getAccountConfigWithMigratedKeys()
  config[GEMINI_CONFIGURATION_FIELD] = snapshot.geminiConfigurations.map((configuration) => ({
    id: configuration.id,
    label: cleanConfigurationLabel(configuration.label, 'Configuration label', true, configuration.apiKey),
    accountLabel: cleanConfigurationLabel(configuration.accountLabel, 'Account label', false, configuration.apiKey),
    projectLabel: cleanConfigurationLabel(configuration.projectLabel, 'Project label', false, configuration.apiKey),
    encryptedApiKey: encryptApiKey(configuration.apiKey),
    status: 'not_tested' as const,
    lastTestedAt: null,
    lastError: null,
  }))
  if (snapshot.geminiConfigurations.length === 0) {
    delete config[GEMINI_CONFIGURATION_FIELD]
    delete config[ACTIVE_GEMINI_CONFIGURATION_FIELD]
  } else {
    config[ACTIVE_GEMINI_CONFIGURATION_FIELD] = snapshot.activeGeminiConfigurationId
  }
  if (snapshot.openaiApiKey) {
    config.openai_api_key_encrypted = encryptApiKey(snapshot.openaiApiKey)
  } else {
    delete config.openai_api_key_encrypted
  }
  const provider =
    snapshot.chatProvider === 'openai' && snapshot.openaiApiKey
      ? 'openai'
      : snapshot.geminiConfigurations.length > 0
        ? 'gemini'
        : 'openai'
  config.chat_provider = provider
  saveConfig(config)
}

export function hasOpenAIApiKey(): boolean {
  const config = getAccountConfigWithMigratedKeys()
  return typeof config.openai_api_key_encrypted === 'string' && config.openai_api_key_encrypted.length > 0
}

export function getChatProvider(): 'gemini' | 'openai' | null {
  const config = getAccountConfigWithMigratedKeys()
  const hasGeminiKey = !!getActiveStoredGeminiConfiguration(config)
  const hasOpenAIKey = typeof config.openai_api_key_encrypted === 'string' && config.openai_api_key_encrypted.length > 0
  if (config.chat_provider === 'openai') return hasOpenAIKey ? 'openai' : null
  if (config.chat_provider === 'gemini') return hasGeminiKey ? 'gemini' : null
  if (hasGeminiKey) return 'gemini'
  if (hasOpenAIKey) return 'openai'
  return null
}

export function isConfigured(): boolean {
  const provider = getChatProvider()
  const key = provider === 'gemini' ? getGeminiKey() : provider === 'openai' ? getOpenAIKey() : null
  return !!key && key.length > 15
}

// ── Assistant Identity ─────────────────────────────────────────────────────
export function getAssistantName(): string {
  return loadConfig().assistant_name || 'JARVIS'
}

export function getUserName(): string {
  return loadConfig().user_name || ''
}

export type LiveCharacterNames = { boy: string; girl: string }

const DEFAULT_LIVE_CHARACTER_NAMES: LiveCharacterNames = { boy: 'Jarvis', girl: 'Jaanu' }

function cleanLiveCharacterName(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  return value.replace(/[\r\n]/g, ' ').trim().slice(0, 40) || fallback
}

export function getLiveCharacterNames(): LiveCharacterNames {
  const config = loadConfig()
  return {
    boy: cleanLiveCharacterName(config.boy_character_name, DEFAULT_LIVE_CHARACTER_NAMES.boy),
    girl: cleanLiveCharacterName(config.girl_character_name, DEFAULT_LIVE_CHARACTER_NAMES.girl),
  }
}

export function saveAssistantConfig(
  assistantName: string,
  userName: string,
  boyCharacterName = getLiveCharacterNames().boy,
  girlCharacterName = getLiveCharacterNames().girl,
): void {
  patchConfig({
    assistant_name: assistantName.trim() || 'JARVIS',
    user_name: userName.trim(),
    boy_character_name: cleanLiveCharacterName(boyCharacterName, DEFAULT_LIVE_CHARACTER_NAMES.boy),
    girl_character_name: cleanLiveCharacterName(girlCharacterName, DEFAULT_LIVE_CHARACTER_NAMES.girl),
  })
}

// ── Voice ──────────────────────────────────────────────────────────────────
export const AVAILABLE_VOICES = ['Charon', 'Puck', 'Kore', 'Fenrir', 'Aoede']
export const DEFAULT_VOICE = 'Charon'

export function getVoice(): string {
  const v = loadConfig().voice_name || DEFAULT_VOICE
  return AVAILABLE_VOICES.includes(v) ? v : DEFAULT_VOICE
}

export function saveVoice(voiceName: string): void {
  const v = (voiceName || '').trim()
  patchConfig({
    voice_name: AVAILABLE_VOICES.includes(v) ? v : DEFAULT_VOICE,
  })
}

// ── Toggles ────────────────────────────────────────────────────────────────
export function getWakeWordEnabled(): boolean {
  return !!loadConfig().wake_word_enabled
}

export function saveWakeWordEnabled(enabled: boolean): void {
  patchConfig({ wake_word_enabled: !!enabled })
}

export function getPushToTalkEnabled(): boolean {
  return !!loadConfig().push_to_talk_enabled
}

export function savePushToTalkEnabled(enabled: boolean): void {
  patchConfig({ push_to_talk_enabled: !!enabled })
}

// ── HUD Style ──────────────────────────────────────────────────────────────
export const HUD_STYLES = ['face', 'core'] as const

export function getHudStyle(): string {
  const v = String(loadConfig().hud_style || 'face').toLowerCase()
  return HUD_STYLES.includes(v as any) ? v : 'face'
}

export function saveHudStyle(style: string): void {
  const s = String(style || '').toLowerCase()
  patchConfig({ hud_style: HUD_STYLES.includes(s as any) ? s : 'face' })
}

// ── Live Tuning ────────────────────────────────────────────────────────────
export function getThinkingEnabled(): boolean {
  return !!loadConfig().thinking_enabled
}

export function saveThinkingEnabled(enabled: boolean): void {
  patchConfig({ thinking_enabled: !!enabled })
}

export function getTurnTuning(): Record<string, any> {
  const cfg = loadConfig().turn_tuning
  const c = cfg && typeof cfg === 'object' ? cfg : {}
  const clamp = (key: string, def: number, lo: number, hi: number) => {
    const v = parseInt(c[key] ?? def, 10)
    if (isNaN(v)) return def
    return Math.max(lo, Math.min(hi, v))
  }
  return {
    enabled: !!c.enabled,
    silence_ms: clamp('silence_ms', 550, 200, 3000),
    prefix_ms: clamp('prefix_ms', 150, 0, 1000),
    end_sensitivity: String(c.end_sensitivity || 'high').toLowerCase(),
    start_sensitivity: String(c.start_sensitivity || 'default').toLowerCase(),
  }
}

export function saveTurnTuning(values: Record<string, any>): void {
  const data = loadConfig()
  const cur = data.turn_tuning && typeof data.turn_tuning === 'object' ? data.turn_tuning : {}
  data.turn_tuning = { ...cur, ...values }
  saveConfig(data)
}

export function getProactiveAudioEnabled(): boolean {
  const v = loadConfig().proactive_audio
  return v === undefined ? true : !!v
}

export function saveProactiveAudioEnabled(enabled: boolean): void {
  patchConfig({ proactive_audio: !!enabled })
}

export function getProactiveAiEnabled(): boolean {
  return loadConfig().proactive_ai_enabled === true
}

export function saveProactiveAiEnabled(enabled: boolean): void {
  patchConfig({ proactive_ai_enabled: !!enabled })
}

export function getProactiveAiLastTriggeredAt(): number {
  const timestamp = loadConfig().proactive_ai_last_triggered_at
  return Number.isSafeInteger(timestamp) && timestamp >= 0 ? timestamp : 0
}

export function saveProactiveAiLastTriggeredAt(timestamp: number): void {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new Error('Invalid proactive AI trigger timestamp.')
  }
  patchConfig({ proactive_ai_last_triggered_at: timestamp })
}

// ── Media Resolution ───────────────────────────────────────────────────────
export const MEDIA_RESOLUTIONS = ['default', 'low', 'medium', 'high']

export function getMediaResolution(): string {
  const v = String(loadConfig().media_resolution || 'medium').toLowerCase()
  return MEDIA_RESOLUTIONS.includes(v) ? v : 'medium'
}

export function saveMediaResolution(value: string): void {
  const v = String(value || '').toLowerCase()
  patchConfig({ media_resolution: MEDIA_RESOLUTIONS.includes(v) ? v : 'medium' })
}

// ── Misc Toggles ───────────────────────────────────────────────────────────
export function getBriefEnabled(): boolean {
  const v = loadConfig().morning_brief_enabled
  return v === undefined ? true : !!v
}

export function saveBriefEnabled(enabled: boolean): void {
  patchConfig({ morning_brief_enabled: !!enabled })
}

// ── Audio Devices ──────────────────────────────────────────────────────────
export function getInputDevice(): string {
  return String(loadConfig().input_device || '').trim()
}

export function saveInputDevice(name: string): void {
  patchConfig({ input_device: (name || '').trim() })
}

export function getOutputDevice(): string {
  return String(loadConfig().output_device || '').trim()
}

export function saveOutputDevice(name: string): void {
  patchConfig({ output_device: (name || '').trim() })
}

// ── Plugins ────────────────────────────────────────────────────────────────
export function getPluginEnabled(pluginName: string): boolean {
  const enabled = loadConfig().plugins_enabled || {}
  return enabled[pluginName] !== false
}

export function savePluginEnabled(pluginName: string, enabled: boolean): void {
  const data = loadConfig()
  const pluginsCfg = data.plugins_enabled && typeof data.plugins_enabled === 'object'
    ? data.plugins_enabled : {}
  pluginsCfg[pluginName] = enabled
  data.plugins_enabled = pluginsCfg
  saveConfig(data)
}

export function getPluginConfig(namespace: string): Record<string, any> {
  const cfg = loadConfig().plugin_config
  const val = cfg && typeof cfg === 'object' ? cfg[namespace] : null
  return val && typeof val === 'object' ? { ...val } : {}
}

export function getPluginSetting(namespace: string, key: string, defaultValue: any = null): any {
  const c = getPluginConfig(namespace)
  return c[key] !== undefined ? c[key] : defaultValue
}

export function savePluginConfig(namespace: string, values: Record<string, any>): void {
  const data = loadConfig()
  const pc = data.plugin_config && typeof data.plugin_config === 'object' ? data.plugin_config : {}
  const cur = pc[namespace] && typeof pc[namespace] === 'object' ? pc[namespace] : {}
  pc[namespace] = { ...cur, ...values }
  data.plugin_config = pc
  saveConfig(data)
}

// ── TTS in text chat ───────────────────────────────────────────────────────
export function getTtsInTextChat(): boolean {
  return !!loadConfig().tts_in_text_chat
}

export function saveTtsInTextChat(enabled: boolean): void {
  patchConfig({ tts_in_text_chat: !!enabled })
}

// ── Custom command prefix ──────────────────────────────────────────────────
export function getCommandPrefix(): string {
  const prefix = loadConfig().command_prefix
  return (typeof prefix === 'string' && prefix.trim()) ? prefix.trim() : 'Jarvis'
}

export function saveCommandPrefix(prefix: string): void {
  const p = String(prefix || '').trim() || 'Jarvis'
  patchConfig({ command_prefix: p })
}

// ── Voice Profile (Speaker Verification) ───────────────────────────────────
export interface VoiceProfile {
  embedding: number[]      // Voice fingerprint (WavLM embedding)
  createdAt: number        // Kab banaya
  sampleCount: number      // Kitne samples se bana
}

export function getVoiceProfile(): VoiceProfile | null {
  const profile = loadConfig().voice_profile
  if (!profile || !profile.embedding || !Array.isArray(profile.embedding)) {
    return null
  }
  return profile as VoiceProfile
}

export function saveVoiceProfile(profile: VoiceProfile | null): void {
  if (profile === null) {
    patchConfig({ voice_profile: null })
    console.log('[Config] Voice profile deleted')
    return
  }
  patchConfig({ voice_profile: profile })
  console.log(`[Config] Voice profile saved (${profile.embedding.length} dims, ${profile.sampleCount} samples)`)
}