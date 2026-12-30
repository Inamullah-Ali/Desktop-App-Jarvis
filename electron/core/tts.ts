export async function geminiTextToSpeech(): Promise<never> {
  throw new Error('Standalone text-to-speech is disabled. Gemini Live returns audio directly.')
}
