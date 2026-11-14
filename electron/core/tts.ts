import { nowMillis } from '../../lib/date'
import { getGeminiKey, getVoice } from './configManager'

// ── Gemini TTS: Text → PCM Audio (24 kHz, 16-bit mono) ─────────────────────
export async function geminiTextToSpeech(
  text: string,
  voiceName?: string,
  timeoutMs: number = 30_000,
): Promise<string> {
  const key = getGeminiKey()
  if (!key) throw new Error('No Gemini API key configured')

  const voice = voiceName || getVoice() || 'Charon'
  const trimmed = (text || '').trim()
  if (!trimmed) throw new Error('Empty text')

  const { GoogleGenAI } = await import('@google/genai')
  const client = new GoogleGenAI({
    apiKey: key,
    httpOptions: { timeout: timeoutMs },
  })

  console.log(`[TTS] Generating speech (voice=${voice})…`)
  const start = nowMillis()

  let lastError: unknown
  for (const model of [
    'gemini-3.8-flash-tts',
    'gemini-3.1-flash-tts-preview',
    'gemini-2.5-flash-preview-tts',
  ]) {
    try {
      const response = await client.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [{ text: trimmed }],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice },
            },
          },
        },
      } as any)

      const candidate = response.candidates?.[0]
      const part = candidate?.content?.parts?.[0]
      const audioData = (part as any)?.inlineData?.data

      if (!audioData) throw new Error(`No audio data returned from TTS model ${model}.`)

      const elapsed = ((nowMillis() - start) / 1000).toFixed(1)
      console.log(`[TTS] Generated with ${model} in ${elapsed}s (${Math.round(audioData.length / 1024)} KB)`)

      return audioData as string
    } catch (error) {
      lastError = error
      console.warn(`[TTS] ${model} failed; trying the next supported TTS model.`)
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError || 'All Gemini TTS models failed.'))
}