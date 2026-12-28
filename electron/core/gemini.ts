import { nowMillis } from '../../lib/date'
import { GoogleGenAI } from '@google/genai'
import {
  getGeminiKey,
  getGeminiApiConfigurationId,
  sanitizeApiKeyText,
} from './configManager'
import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_FAST_MODELS,
  GEMINI_LIVE_MODELS,
  GEMINI_SEARCH_MODELS,
  GEMINI_SMART_MODELS,
} from './modelCatalog'

// ── Ladder Definitions ─────────────────────────────────────────────────────
export const FAST = 'fast'
export const SMART = 'smart'
export const SEARCH = 'search'
export const LIVE = 'live'

// Model ladders — gemini.py se exactly copied
const LADDERS: Record<string, string[]> = {
  [FAST]: [...GEMINI_FAST_MODELS],
  [SMART]: [...GEMINI_SMART_MODELS],
  [SEARCH]: [...GEMINI_SEARCH_MODELS],
}

// ── Cooldowns ──────────────────────────────────────────────────────────────
const COOLDOWN_SECONDS = 300        // 5 min — quota
const GONE_SECONDS = 6 * 60 * 60    // 6 hours — 404
const UNAVAILABLE_SECONDS = 30 * 60 // 30 min — 503/504

const cooldown = new Map<string, number>()

export function resetGeminiModelCooldowns(): void {
  cooldown.clear()
}

function getCooldownKey(model: string): string {
  return `${getGeminiApiConfigurationId() ?? 'unselected'}:${model}`
}

function cool(model: string, seconds: number = COOLDOWN_SECONDS): void {
  cooldown.set(getCooldownKey(model), nowMillis() + seconds * 1000)
}

function isCooling(model: string): boolean {
  const key = getCooldownKey(model)
  const until = cooldown.get(key)
  if (until && nowMillis() < until) return true
  cooldown.delete(key)
  return false
}

// ── Error Classification ───────────────────────────────────────────────────
export function isQuotaError(err: string): boolean {
  return err.includes('429') || err.includes('RESOURCE_EXHAUSTED')
}

export function isUnavailableError(err: string): boolean {
  const low = err.toLowerCase()
  return err.includes('503') || err.includes('504') ||
    low.includes('unavailable') || low.includes('deadline_exceeded')
}

export function isGoneError(err: string): boolean {
  const low = err.toLowerCase()
  return err.includes('404') || low.includes('not found') ||
    low.includes('is not supported') || low.includes('permission') || err.includes('403')
}

// ── Live Model Helpers ─────────────────────────────────────────────────────
export function liveModel(): string {
  return liveModels()[0]
}

export function liveModels(): string[] {
  const available = GEMINI_LIVE_MODELS.filter((model) => !isCooling(model))
  return available.length > 0 ? available : [...GEMINI_LIVE_MODELS]
}

export function noteLiveFailure(model: string, err: string): boolean {
  if (isQuotaError(err)) {
    cool(model, COOLDOWN_SECONDS)
    console.log(`[Gemini] Live model ${model} is out of quota — switching`)
    return true
  }
  if (isGoneError(err)) {
    cool(model, GONE_SECONDS)
    console.log(`[Gemini] Live model ${model} is unavailable to this key`)
    return true
  }
  if (isUnavailableError(err)) {
    cool(model, UNAVAILABLE_SECONDS)
    console.log(`[Gemini] Live model ${model} is temporarily unavailable — switching`)
    return true
  }
  return false
}

// ── Client Factory ─────────────────────────────────────────────────────────
const DEFAULT_TIMEOUT_MS = 10_000
const MIN_TIMEOUT_MS = 10_000

export function getClient(timeoutMs: number = DEFAULT_TIMEOUT_MS): GoogleGenAI {
  const key = getGeminiKey()
  if (!key) throw new Error('no Gemini API key is configured')
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: { timeout: Math.max(timeoutMs, MIN_TIMEOUT_MS) },
  })
}

export async function testGeminiApiKey(apiKey: string): Promise<string> {
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: Math.max(DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS) },
  })
  const response = await client.models.generateContent({
    model: DEFAULT_GEMINI_MODEL,
    contents: 'Reply with exactly: OK',
    config: { maxOutputTokens: 8 },
  })
  return response.text?.trim() || 'The API returned an empty response.'
}

// ── Reply Shape ────────────────────────────────────────────────────────────
export interface GeminiReply {
  text: string
}

// ── Main Call ──────────────────────────────────────────────────────────────
export async function callGemini(
  contents: any,
  tier: string = FAST,
  config: any = null,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  key: string = '',
  onUsage?: (model: string, usage: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    totalTokenCount?: number
  } | undefined) => void,
): Promise<any> {
  const resolvedKey = key || getGeminiKey()
  if (!resolvedKey) {
    console.log('[Gemini] no Gemini API key is configured')
    return null
  }

  let ladder = LADDERS[tier]
  if (!ladder) {
    ladder = [tier, ...LADDERS[SMART].filter((m) => m !== tier)]
  }

  const tried = ladder.filter((m) => !isCooling(m))
  const finalLadder = tried.length > 0 ? tried : ladder

  let client: GoogleGenAI | null = null

  for (const model of finalLadder) {
    try {
      if (model === LIVE) {
        continue
      }

      if (!client) {
        client = new GoogleGenAI({
          apiKey: resolvedKey,
          httpOptions: { timeout: Math.max(timeoutMs, MIN_TIMEOUT_MS) },
        })
      }

      const response = await client.models.generateContent({
        model,
        contents,
        config: config || undefined,
      })
      onUsage?.(model, response.usageMetadata)
      return response
    } catch (e: any) {
      const msg = sanitizeApiKeyText(e, resolvedKey)
      if (config?.abortSignal?.aborted) {
        throw new Error('Gemini request was cancelled.', { cause: e })
      }
      if (msg.includes('400') || msg.toLowerCase().includes('invalid_argument')) {
        console.log(`[Gemini] ${model}: invalid request — stopping model fallback`)
        throw new Error(msg, { cause: e })
      }
      else if (isQuotaError(msg)) {
        cool(model, COOLDOWN_SECONDS)
        console.log(`[Gemini] ${model}: out of quota — skipping 5 min`)
      } else if (isGoneError(msg)) {
        cool(model, GONE_SECONDS)
        console.log(`[Gemini] ${model}: unavailable to this key`)
      } else if (isUnavailableError(msg)) {
        cool(model, UNAVAILABLE_SECONDS)
        console.log(`[Gemini] ${model}: not answering — resting 30 min`)
      } else {
        console.log(`[Gemini] ${model}: ${msg.slice(0, 140)}`)
      }
    }
  }

  return null
}

// ── Text Helper ────────────────────────────────────────────────────────────
export async function geminiText(
  contents: any,
  tier: string = FAST,
  config: any = null,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  key: string = '',
  defaultValue: string = '',
  onUsage?: (model: string, usage: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    totalTokenCount?: number
  } | undefined) => void,
): Promise<string> {
  const resp = await callGemini(contents, tier, config, timeoutMs, key, onUsage)
  if (!resp) return defaultValue
  const text = (resp.text || '').trim()
  return text || defaultValue
}

// ── JSON Helper ────────────────────────────────────────────────────────────
export async function geminiJson(
  contents: any,
  tier: string = FAST,
  config: any = null,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  key: string = '',
  defaultValue: any = null,
  onUsage?: (model: string, usage: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    totalTokenCount?: number
  } | undefined) => void,
): Promise<any> {
  let raw = await geminiText(contents, tier, config, timeoutMs, key, '', onUsage)
  if (!raw) return defaultValue

  // Strip markdown fences / prose
  if (raw.includes('{') && raw.includes('}')) {
    raw = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)
  } else if (raw.includes('[') && raw.includes(']')) {
    raw = raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1)
  }

  try {
    return JSON.parse(raw)
  } catch (e) {
    console.log('[Gemini] reply was not JSON:', e)
    return defaultValue
  }
}