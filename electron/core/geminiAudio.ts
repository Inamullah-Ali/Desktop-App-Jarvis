export async function geminiAudioToTextStream(): Promise<never> {
  throw new Error('Standalone transcription is disabled. Send microphone audio through Gemini Live.')
}
