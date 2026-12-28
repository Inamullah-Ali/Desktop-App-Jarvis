export const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite'

export const GEMINI_CHAT_FALLBACK_MODELS = [
  DEFAULT_GEMINI_MODEL,
  'gemini-3.8-flash',
  'gemini-3.1-pro-preview',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-2.5-flash',
] as const

export const GEMINI_FAST_MODELS = [
  DEFAULT_GEMINI_MODEL,
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.6-flash',
  'gemini-2.5-flash',
] as const

export const GEMINI_SMART_MODELS = [
  DEFAULT_GEMINI_MODEL,
  'gemini-3.8-flash',
  'gemini-3.1-pro-preview',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
] as const

export const GEMINI_SEARCH_MODELS = [
  DEFAULT_GEMINI_MODEL,
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
] as const

export const GEMINI_LIVE_MODELS = [
  'gemini-3.8-live',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
] as const

export const GEMINI_TRANSCRIPTION_MODELS = [
  'gemini-3.5-transcribe',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
] as const

export const GEMINI_TTS_MODELS = [
  'gemini-3.8-flash-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts',
] as const

export const WEB_AGENT_TEXT_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-4-neon',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-4-carbon',
] as const

export const WEB_AGENT_LIVE_MODELS = [
  'gemini-live-1',
  'gemini-4-live',
  'gemini-3.8-live',
] as const