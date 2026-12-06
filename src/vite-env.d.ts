/// <reference types="vite/client" />
/// <reference types="vite-plugin-electron/electron-env" />

// ── JARVIS API Interface ──────────────────────────────────────────────────
interface JarvisAPI {
  getAutoStartSettings(): Promise<{
    enabled: boolean
    supported: boolean
    message: string
  }>
  setAutoStartEnabled(enabled: boolean): Promise<{
    enabled: boolean
    supported: boolean
    message: string
  }>

  toggleAiTerminal(visible: boolean): Promise<{
    visible: boolean
    entries: { id: number; time: string; stream: 'system' | 'stdout' | 'stderr'; text: string }[]
  }>
  startTerminal(cols: number, rows: number): Promise<void>
  sendTerminalKeystroke(data: string): void
  resizeTerminal(cols: number, rows: number): Promise<void>
  onTerminalIncomingData(callback: (data: string) => void): () => void
  onTerminalCommandState(callback: (busy: boolean) => void): () => void
  onTerminalExit(callback: (exit: { exitCode: number; signal: number }) => void): () => void
  getAiTerminalState(): Promise<{
    visible: boolean
    entries: { id: number; time: string; stream: 'system' | 'stdout' | 'stderr'; text: string }[]
  }>
  clearAiTerminal(): Promise<void>
  onAiTerminalData(callback: (entry: {
    id: number
    time: string
    stream: 'system' | 'stdout' | 'stderr'
    text: string
  }) => void): () => void
  onAiTerminalCleared(callback: () => void): () => void

  onElevationFailure(callback: (failure: { message: string; detail: string }) => void): () => void
  restartAsAdministrator(): Promise<{ ok: boolean; error?: string }>

  // Setup compatibility
  checkSetup(): Promise<boolean>

  // Config
  isConfigured(): Promise<boolean>
  saveKey(key: string): Promise<boolean>
  saveOpenAIKey(key: string): Promise<boolean>
  hasOpenAIApiKey(): Promise<boolean>
  listGeminiApiConfigurations(): Promise<{
    id: string
    label: string
    accountLabel: string
    projectLabel: string
    status: 'not_tested' | 'connected' | 'quota_exceeded' | 'unavailable' | 'timeout' | 'invalid_key' | 'permission_or_billing' | 'error'
    lastTestedAt: number | null
    lastError: string | null
    active: boolean
  }[]>
  addGeminiApiConfiguration(configuration: {
    apiKey: string
    label: string
    accountLabel?: string
    projectLabel?: string
  }): Promise<unknown>
  updateGeminiApiConfiguration(configuration: {
    id: string
    apiKey?: string
    label: string
    accountLabel?: string
    projectLabel?: string
  }): Promise<unknown>
  testGeminiApiConfiguration(id: string): Promise<{
    ok: boolean
    status: 'not_tested' | 'connected' | 'quota_exceeded' | 'unavailable' | 'timeout' | 'invalid_key' | 'permission_or_billing' | 'error'
    reply?: string
    error?: string
  }>
  activateGeminiApiConfiguration(id: string): Promise<unknown>
  removeGeminiApiConfiguration(id: string): Promise<boolean>
  getChatProvider(): Promise<'gemini' | 'openai' | null>
  getAssistantName(): Promise<string>
  getUserName(): Promise<string>
  saveAssistant(a: string, u: string): Promise<boolean>
  getVoice(): Promise<string>
  getVoices(): Promise<string[]>
  saveVoice(v: string): Promise<boolean>

  // TTS in text chat
  getTtsInTextChat(): Promise<boolean>
  saveTtsInTextChat(enabled: boolean): Promise<boolean>
  getDownloadHistory(): Promise<any[]>
  saveDownloadHistory(history: any[]): Promise<boolean>

  // Screen sharing
  getScreenSource(autoSelectPrimary?: boolean): Promise<string | null>
  getScreenCaptureFrame(): Promise<string>
  stopScreenCapture(): Promise<void>
  onWebRtcOffer(callback: (offer: RTCSessionDescriptionInit) => void): () => void
  onWebRtcIce(callback: (candidate: RTCIceCandidateInit) => void): () => void
  sendWebRtcAnswer(answer: RTCSessionDescriptionInit): Promise<boolean>
  sendWebRtcIce(candidate: RTCIceCandidateInit): Promise<boolean>

  // ✅ Command prefix
  getCommandPrefix(): Promise<string>
  saveCommandPrefix(prefix: string): Promise<boolean>
  onCommandPrefixChanged(callback: (prefix: string) => void): () => void

  // Gemini
  geminiText(contents: any, tier?: string): Promise<string>
  geminiJson(contents: any, tier?: string): Promise<any>
  geminiTest(): Promise<{ ok: boolean; reply?: string; error?: string }>

  // Local LLM
  llmProvider(): Promise<string>
  llmText(prompt: string, system?: string): Promise<string>
  llmChat(messages: any[], tools?: any[]): Promise<any>

  // System alerts
  onSystemAlert(callback: (data: { type: string; value: number; message: string }) => void): () => void

  // Authentication status
  userLoggedIn(userId: string): Promise<boolean>
  googleLoginWithSystemBrowser(clientId: string): Promise<{ accessToken: string }>
  testPushNotification(): Promise<string>

  // Memory
  memoryLoad(): Promise<any>
  memoryUpdate(update: Record<string, any>): Promise<any>
  memoryRemember(key: string, value: string, category?: string): Promise<string>
  memoryForget(key: string, category?: string): Promise<string>
  memorySearch(query: string, limit?: number): Promise<string>
  memoryAllEntries(): Promise<any[]>
  memorySaveSession(summary: string, language?: string): Promise<void>
  memoryPopSession(): Promise<any>
  memoryFormatPrompt(): Promise<string>
  memoryExportBackup(): Promise<string>
  memoryImportBackup(json: string): Promise<{ imported: boolean; chatMessages: number; cloudSynced: boolean }>

  // Chat
  onChatAcknowledgment(callback: (acknowledgment: { id: string; text: string; requiresPlayback: boolean }) => void): () => void
  onDesktopTaskProgress(callback: (progress: {
    taskId: string
    status: 'started' | 'running' | 'step' | 'restored'
    toolName?: string
    message: string
    request?: string
    employeeDone?: boolean
    employeeError?: boolean
    codePreview?: {
      filePath: string
      content: string
      truncated: boolean
    }
  }) => void): () => void
  getAgentStates(): Promise<{
    id: string
    name: string
    role: string
    status: 'idle' | 'working' | 'cancelling' | 'done' | 'error' | 'cancelled'
    currentTask: string | null
    progress: number
    taskId: string | null
    message: string
    updatedAt: number
  }[]>
  onAgentStateUpdate(callback: (state: {
    id: string
    name: string
    role: string
    status: 'idle' | 'working' | 'cancelling' | 'done' | 'error' | 'cancelled'
    currentTask: string | null
    progress: number
    taskId: string | null
    message: string
    updatedAt: number
  }) => void): () => void
  onAgentTaskCompleted(callback: (completion: {
    state: {
      id: string
      name: string
      role: string
      status: 'idle' | 'working' | 'cancelling' | 'done' | 'error' | 'cancelled'
      currentTask: string | null
      progress: number
      taskId: string | null
      message: string
      updatedAt: number
    }
    result?: string
    error?: string
  }) => void): () => void
  onSystemAgentCompleted(callback: (notification: {
    agentId: string
    name: string
    status: 'done' | 'error' | 'cancelled'
    message: string
  }) => void): () => void
  chatAcknowledgmentPlayed(id: string): void
  chatSend(message: string): Promise<any>
  chatSendVision(message: string, source: 'screen' | 'camera', imageBase64: string): Promise<any>
  chatHistory(): Promise<any[]>
  onChatHistoryRestored(callback: (history: any[]) => void): () => void
  chatClear(): Promise<boolean>
  chatSendVoice(): Promise<{ ok: boolean; error?: string }>
  chatStopVoice(): Promise<{ ok: boolean }>
  setVisionPermission(source: 'screen' | 'camera', enabled: boolean): Promise<void>
  resolveVisionRequest(requestId: string, source: 'screen' | 'camera', frames?: string[], error?: string): Promise<boolean>
  sendVoiceAudio(audio: ArrayBuffer): void
  sendVisionFrame(source: 'screen' | 'camera', imageBase64: string): Promise<void>
  onVoiceChatEvent(callback: (event:
    | { type: 'status'; status: 'connecting' | 'listening' | 'speaking' | 'fallback' | 'idle' }
    | { type: 'transcription'; role: 'user' | 'assistant'; text: string }
    | { type: 'audio'; data: string; sampleRate: number }
    | { type: 'vision-request'; requestId: string; source: 'screen' | 'camera' }
    | { type: 'interrupt' }
    | { type: 'error'; message: string }
  ) => void): () => void
  onDownloadProgress?(callback: (progress: {
    id: string
    state: 'downloading' | 'complete' | 'cancelled' | 'error'
    received: number
    total?: number
    percent?: number
    cancellable?: boolean
    error?: string
    path?: string
    title?: string
    type?: 'video' | 'audio' | 'file'
    timestamp?: number
    receivedMB?: string
    totalMB?: string
    speedMB?: string | null
  }) => void): () => void
  cancelDownload?(id: string): Promise<void>

  // Audio
  audioToTextStream(base64Audio: string, mimeType: string): Promise<{ ok: boolean; reply?: string; error?: string }>
  onAudioChunk(callback: (chunk: string) => void): () => void

  // TTS
  ttsSpeak(text: string, voice?: string): Promise<{ ok: boolean; audioBase64?: string; error?: string }>

  // Reminders
  onReminderFired(callback: (data: { id: string; text: string }) => void): () => void
  onReminderSpeak(callback: (data: { text: string }) => void): () => void

  // Wake word
  notifyWakeWord(keyword: string): Promise<boolean>
  onWakeWord(callback: (data: { keyword: string }) => void): () => void
    // ✅ Voice Profile (Speaker Verification)
  getVoiceProfile(): Promise<{ embedding: number[]; createdAt: number; sampleCount: number } | null>
  saveVoiceProfile(profile: { embedding: number[]; createdAt: number; sampleCount: number }): Promise<boolean>
  deleteVoiceProfile(): Promise<boolean>
  onVoiceProfileChanged(callback: (profile: any) => void): () => void
    // ✅ Streaming chat
  chatSendStream(message: string): Promise<any>
  onChatChunk(callback: (data: { chunk: string; done: boolean }) => void): () => void
}

declare global {
  interface Window {
    ipcRenderer: any
    jarvis: JarvisAPI
  }
}

export {}