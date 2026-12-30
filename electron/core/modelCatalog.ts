export const GEMINI_LIVE_MODELS = [
  'gemini-3.8-live',
  'gemini-4-live',
] as const

export const GEMINI_CHAT_FALLBACK_MODELS = GEMINI_LIVE_MODELS
export const WEB_AGENT_LIVE_MODELS = GEMINI_LIVE_MODELS
export const WEB_AGENT_TEXT_MODELS: readonly string[] = []