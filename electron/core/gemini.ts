import { GoogleGenAI, Modality } from '@google/genai'
import { nowMillis } from '../../lib/date'
import { GEMINI_LIVE_MODELS } from './modelCatalog'
import { getGeminiApiConfigurationId } from './configManager'

export const FAST = 'fast'
export const SMART = 'smart'
export const SEARCH = 'search'
export const LIVE = 'live'

const COOLDOWN_SECONDS = 300
const GONE_SECONDS = 6 * 60 * 60
const UNAVAILABLE_SECONDS = 30 * 60
const cooldown = new Map<string, number>()

export function resetGeminiModelCooldowns(): void {
  cooldown.clear()
}

function cooldownKey(model: string): string {
  return `${getGeminiApiConfigurationId() ?? 'unselected'}:${model}`
}

function cool(model: string, seconds: number): void {
  cooldown.set(cooldownKey(model), nowMillis() + seconds * 1000)
}

function isCooling(model: string): boolean {
  const key = cooldownKey(model)
  const until = cooldown.get(key)
  if (until && nowMillis() < until) return true
  cooldown.delete(key)
  return false
}

export function isQuotaError(error: string): boolean {
  return error.includes('429') || error.includes('RESOURCE_EXHAUSTED')
}

export function isUnavailableError(error: string): boolean {
  const lower = error.toLowerCase()
  return error.includes('503') || error.includes('504')
    || lower.includes('unavailable') || lower.includes('deadline_exceeded')
}

export function isGoneError(error: string): boolean {
  const lower = error.toLowerCase()
  return error.includes('404') || lower.includes('not found')
    || lower.includes('is not supported') || lower.includes('permission')
    || error.includes('403')
}

export function liveModels(): string[] {
  const available = GEMINI_LIVE_MODELS.filter((model) => !isCooling(model))
  return available.length ? available : [...GEMINI_LIVE_MODELS]
}

export function liveModel(): string {
  return liveModels()[0]
}

export function noteLiveFailure(model: string, error: string): boolean {
  if (isQuotaError(error)) {
    cool(model, COOLDOWN_SECONDS)
    console.warn(`[Gemini Live] ${model} is out of quota; trying the Live fallback.`)
    return true
  }
  if (isGoneError(error)) {
    cool(model, GONE_SECONDS)
    console.warn(`[Gemini Live] ${model} is unavailable to this key.`)
    return true
  }
  if (isUnavailableError(error)) {
    cool(model, UNAVAILABLE_SECONDS)
    console.warn(`[Gemini Live] ${model} is temporarily unavailable; trying the Live fallback.`)
    return true
  }
  return false
}

export async function testGeminiApiKey(apiKey: string): Promise<string> {
  const client = new GoogleGenAI({ apiKey, httpOptions: { timeout: 10_000 } })
  const failures: string[] = []
  for (const model of liveModels()) {
    let session: Awaited<ReturnType<typeof client.live.connect>> | undefined
    try {
      session = await client.live.connect({
        model,
        config: { responseModalities: [Modality.AUDIO] },
        callbacks: {
          onmessage: () => {},
          onerror: () => {},
          onclose: () => {},
        },
      })
      return `Gemini Live connection successful using ${model}.`
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      failures.push(`${model}: ${message}`)
      noteLiveFailure(model, message)
    } finally {
      session?.close()
    }
  }
  throw new Error(`Could not connect to a Gemini Live model. ${failures.join(' | ')}`)
}

const liveOnlyError = (): Error =>
  new Error('Text generation is disabled. Send this request through the Gemini Live session.')

export async function callGemini(..._args: unknown[]): Promise<never> {
  void _args
  throw liveOnlyError()
}

export async function geminiText(..._args: unknown[]): Promise<never> {
  void _args
  throw liveOnlyError()
}

export async function geminiJson(..._args: unknown[]): Promise<never> {
  void _args
  throw liveOnlyError()
}
