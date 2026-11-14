import { nowMillis } from '../../lib/date'
import { GoogleGenAI, Modality, StartSensitivity, type FunctionDeclaration, type LiveServerMessage, type Session } from '@google/genai'
import { ALL_TOOLS } from '../actions'
import { chatSession } from './chatSession'
import { buildSystemPrompt } from './promptBuilder'
import { formatCompleteMemoryForPrompt, loadMemory } from '../memory/memoryManager'
import { getGeminiKey, getVoice } from './configManager'
import { geminiTextToSpeech } from './tts'
import { liveModels, noteLiveFailure } from './gemini'

const INPUT_SAMPLE_RATE = 16_000
const OUTPUT_SAMPLE_RATE = 24_000

function mergeTranscriptText(current: string, incoming: string): string {
  if (!current) return incoming
  if (incoming.startsWith(current)) return incoming
  if (current.endsWith(incoming)) return current
  if (current.includes(incoming)) return current
  if (incoming.includes(current)) return incoming
  const separator = /\s$/.test(current) || /^\s/.test(incoming) ? '' : ' '
  return `${current}${separator}${incoming}`
}

export type VoiceChatEvent =
  | { type: 'status'; status: 'connecting' | 'listening' | 'speaking' | 'fallback' | 'idle' }
  | { type: 'transcription'; role: 'user' | 'assistant'; text: string }
  | { type: 'audio'; data: string; sampleRate: number }
  | { type: 'vision-request'; requestId: string; source: 'screen' | 'camera' }
  | { type: 'interrupt' }
  | { type: 'error'; message: string }

type VisionRequestResult = { frames: string[] } | { error: string }
type VisionToolResult = { result: string; frames?: string[] }
type PendingVisionRequest = {
  source: 'screen' | 'camera'
  resolve: (result: VisionRequestResult) => void
  timeout: NodeJS.Timeout
}
type LiveToolExecutor = (
  toolName: string,
  args: Record<string, unknown>,
  userMessage: string,
) => Promise<string>

const LIVE_VISION_TOOLS = [
  {
    name: 'inspect_screen',
    description: 'Capture fresh screen frames when the user asks you to look at the screen or when needed to verify a desktop action. Inspect the returned images and tell the user what is visible; do not ask them to show it again if the images arrived.',
    parameters: { type: 'OBJECT', properties: {}, required: [] },
  },
  {
    name: 'inspect_camera',
    description: 'Capture fresh camera frames when the user asks you to look at something or visual context is needed. Inspect the returned images and answer what is visible; do not ask them to show it again if the images arrived.',
    parameters: { type: 'OBJECT', properties: {}, required: [] },
  },
]

class GeminiLiveVoiceChat {
  private session: Session | null = null
  private visionSource: 'screen' | 'camera' | null = null
  private readonly visionPermissions = { screen: false, camera: false }
  private readonly pendingVisionRequests = new Map<string, PendingVisionRequest>()
  private stopped = false
  private failed = false
  private speaking = false
  private fallbackActive = false
  private playbackEndsAt = 0
  private playbackTimer: NodeJS.Timeout | null = null
  private pendingInputTranscript = ''
  private pendingOutputTranscript = ''
  private readonly committedInputTranscripts = new Set<string>()
  private readonly committedOutputTranscripts = new Set<string>()
  private lastUserTranscript = ''
  private awaitingResponse = false
  private pendingToolCalls = 0
  private turnHasAssistantResponse = false

  constructor(
    private readonly emit: (event: VoiceChatEvent) => void,
    private readonly release: () => void,
    private readonly executeTool: LiveToolExecutor,
    private readonly finishDesktopTask: () => Promise<void>,
  ) {}

  async start(): Promise<void> {
    const apiKey = getGeminiKey()
    if (!apiKey) throw new Error('No Gemini API key configured')

    this.emit({ type: 'status', status: 'connecting' })
    const failures: string[] = []
    for (const model of liveModels()) {
      try {
        const client = new GoogleGenAI({ apiKey })
        this.session = await client.live.connect({
          model,
          config: {
            responseModalities: [Modality.AUDIO],
            realtimeInputConfig: {
              automaticActivityDetection: {
                startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
                prefixPaddingMs: 300,
              },
            },
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: getVoice() },
              },
            },
            systemInstruction: buildSystemPrompt({ deepResearchAvailable: false, liveVisionAvailable: true }) +
              this.buildDurableConversationContext() +
              '\nLIVE VISION: When an enabled screen or camera would materially help, you may request one frame without asking for each capture. ' +
              'Use inspect_screen to verify relevant desktop actions after performing them. You may use inspect_camera proactively when the situation clearly calls for visual context, but do not monitor continuously or take repeated frames without a reason. ' +
              'Tell the user when camera context is being used if it is not already obvious from the conversation. ' +
              'A disabled permission will be rejected; do not claim to have seen anything unless a vision tool succeeds.',
            tools: [{ functionDeclarations: [...ALL_TOOLS, ...LIVE_VISION_TOOLS] as FunctionDeclaration[] }],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
          callbacks: {
            onmessage: (message) => this.handleMessage(message),
            onerror: (event) => {
              void this.handleFailure(this.eventError(event))
            },
            onclose: (event) => {
              if (!this.stopped && !this.failed) {
                void this.handleFailure(new Error(`Gemini Live connection closed (${event.code})`))
              }
            },
          },
        })
        console.log(`[Gemini Live] Connected with ${model}`)
        break
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        failures.push(`${model}: ${message}`)
        noteLiveFailure(model, message)
        console.warn(`[Gemini Live] ${model} could not connect; trying the next supported Live model.`)
      }
    }
    if (!this.session) {
      throw new Error(`Could not connect to any configured Gemini Live model. ${failures.join(' | ')}`)
    }

    if (this.stopped) {
      this.session.close()
      this.session = null
      return
    }
    if (this.failed) throw new Error('Gemini Live connection failed before microphone startup')
    this.emit({ type: 'status', status: 'listening' })
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.visionSource = null
    this.fallbackActive = false
    this.visionPermissions.screen = false
    this.visionPermissions.camera = false
    for (const [requestId, pending] of this.pendingVisionRequests) {
      clearTimeout(pending.timeout)
      pending.resolve({ error: 'Live Chat ended before the frame was captured.' })
      this.pendingVisionRequests.delete(requestId)
    }
    this.cleanup()
    void this.finishDesktopTask().catch((error: unknown) => {
      console.error('[Gemini Live] Could not restore the Jarvice window after stopping:', error)
    })
    this.emit({ type: 'status', status: 'idle' })
    this.release()
  }

  private sendAudio(chunk: Buffer): void {
    if (this.stopped || this.failed || !this.session) return

    try {
      this.session.sendRealtimeInput({
        audio: {
          data: chunk.toString('base64'),
          mimeType: `audio/pcm;rate=${INPUT_SAMPLE_RATE}`,
        },
      })
    } catch (error) {
      void this.handleFailure(error)
    }
  }

  sendMicrophoneAudio(audio: Buffer): void {
    this.sendAudio(audio)
  }

  sendVisionFrame(source: 'screen' | 'camera', data: string): void {
    if (this.stopped || this.failed || !this.session) {
      throw new Error('Start Live Chat before sharing a screen or camera.')
    }

    try {
      const sourceContext = this.visionSource === source
        ? undefined
        : `The user has started sharing their ${source === 'screen' ? 'computer screen' : 'camera'} live. ` +
          `Analyze these frames only to answer the user's questions, and distinguish the screen from the camera.`
      this.visionSource = source
      this.session.sendRealtimeInput({
        ...(sourceContext ? { text: sourceContext } : {}),
        video: { data, mimeType: 'image/jpeg' },
      })
    } catch (error) {
      void this.handleFailure(error)
      throw error
    }
  }

  setVisionPermission(source: 'screen' | 'camera', enabled: boolean): void {
    this.visionPermissions[source] = enabled
    if (enabled) return

    for (const [requestId, pending] of this.pendingVisionRequests) {
      if (pending.source !== source) continue
      clearTimeout(pending.timeout)
      pending.resolve({ error: `Gemini ${source} access was turned off.` })
      this.pendingVisionRequests.delete(requestId)
    }
  }

  resolveVisionRequest(requestId: string, source: 'screen' | 'camera', result: VisionRequestResult): boolean {
    const pending = this.pendingVisionRequests.get(requestId)
    if (!pending || pending.source !== source) return false
    clearTimeout(pending.timeout)
    this.pendingVisionRequests.delete(requestId)
    pending.resolve(result)
    return true
  }

  private async inspectVision(source: 'screen' | 'camera'): Promise<VisionToolResult> {
    if (!this.visionPermissions[source]) {
      return { result: `Gemini ${source} access is off. Ask the user to enable its Live Chat toggle before trying again.` }
    }

    const requestId = `${source}_${nowMillis()}_${Math.random().toString(36).slice(2)}`
    const result = await new Promise<VisionRequestResult>((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingVisionRequests.delete(requestId)
        resolve({ error: `Timed out while capturing the ${source}.` })
      }, 30_000)
      this.pendingVisionRequests.set(requestId, { source, resolve, timeout })
      this.emit({ type: 'vision-request', requestId, source })
    })
    if ('error' in result) return { result: `Could not inspect ${source}: ${result.error}` }
    return {
      result: `The user asked you to look at the ${source}. Inspect the ${result.frames.length} attached fresh frames and directly describe what is visibly present. If they do not show enough detail, explain specifically what is unclear instead of asking the user to show it again.`,
      frames: result.frames,
    }
  }

  private handleMessage(message: LiveServerMessage): void {
    if (this.stopped || this.failed) return
    const functionCalls = message.toolCall?.functionCalls ?? []
    if (functionCalls.length > 0) {
      this.pendingToolCalls += functionCalls.length
      void this.handleToolCalls(functionCalls)
    }

    const content = message.serverContent
    if (!content) return

    if (content.interrupted) {
      this.stopPlayback()
    }

    const userText = content.inputTranscription?.text?.trim()
    if (userText) {
      this.pendingInputTranscript = userText
      if (content.inputTranscription?.finished) this.commitTranscript('user')
    }

    const outputText = content.outputTranscription?.text?.trim()
    if (outputText) {
      this.turnHasAssistantResponse = true
      this.pendingOutputTranscript = mergeTranscriptText(this.pendingOutputTranscript, outputText)
    }

    for (const part of content.modelTurn?.parts ?? []) {
      const audioData = part.inlineData?.data
      if (audioData) {
        this.turnHasAssistantResponse = true
        this.playAudio(Buffer.from(audioData, 'base64'))
      }
    }

    if (content.turnComplete) {
      if (this.pendingInputTranscript) this.commitTranscript('user')
      if (this.pendingOutputTranscript) this.commitTranscript('assistant')
      this.committedInputTranscripts.clear()
      this.committedOutputTranscripts.clear()
      const assistantResponded = this.turnHasAssistantResponse
      this.turnHasAssistantResponse = false
      if (functionCalls.length === 0 && this.pendingToolCalls === 0 && assistantResponded) {
        this.awaitingResponse = false
        void this.finishDesktopTask().catch((error: unknown) => {
          void this.handleFailure(error)
        })
      }
      if (!this.speaking) this.emit({ type: 'status', status: 'listening' })
    }
  }

  private async handleToolCalls(
    functionCalls: NonNullable<LiveServerMessage['toolCall']>['functionCalls'],
  ): Promise<void> {
    const session = this.session
    if (!session || this.stopped || this.failed) {
      this.pendingToolCalls = Math.max(0, this.pendingToolCalls - (functionCalls?.length ?? 0))
      return
    }

    try {
      const functionResponses = []
      for (const call of functionCalls ?? []) {
        if (!call.name) throw new Error('Gemini Live returned a tool call without a name')
        const visionResult = call.name === 'inspect_screen'
          ? await this.inspectVision('screen')
          : call.name === 'inspect_camera'
            ? await this.inspectVision('camera')
            : null
        const result = visionResult
          ? visionResult.result
          : await this.executeTool(
                call.name,
                call.args ?? {},
                this.pendingInputTranscript || this.lastUserTranscript,
              )
        functionResponses.push({
          id: call.id,
          name: call.name,
          response: { result },
          ...(visionResult?.frames
            ? {
                parts: visionResult.frames.map((data) => ({
                  inlineData: { data, mimeType: 'image/jpeg' },
                })),
              }
            : {}),
        })
      }

      if (functionResponses.length === 0 || this.stopped || this.failed || this.session !== session) return
      await session.sendToolResponse({ functionResponses })
    } catch (error) {
      void this.handleFailure(error)
    } finally {
      this.pendingToolCalls = Math.max(0, this.pendingToolCalls - (functionCalls?.length ?? 0))
    }
  }

  private playAudio(audio: Buffer): void {
    if (this.stopped || !audio.length) return
    this.speaking = true
    this.emit({ type: 'status', status: 'speaking' })
    this.emit({
      type: 'audio',
      data: audio.toString('base64'),
      sampleRate: OUTPUT_SAMPLE_RATE,
    })
    this.schedulePlaybackEnd(audio.length / (2 * OUTPUT_SAMPLE_RATE) * 1000)
  }

  private async handleFailure(error: unknown): Promise<void> {
    if (this.stopped || this.failed) return
    this.failed = true
    const message = error instanceof Error ? error.message : String(error)
    this.cleanup()
    try {
      await this.finishDesktopTask()
    } catch (restoreError) {
      console.error('[Gemini Live] Could not restore the Jarvice window after failure:', restoreError)
    }

    const pendingTranscript = this.pendingInputTranscript.trim()
    const transcript = pendingTranscript || (this.awaitingResponse ? this.lastUserTranscript : '')
    if (transcript) {
      this.fallbackActive = true
      this.emit({ type: 'status', status: 'fallback' })
      try {
        if (pendingTranscript) {
          this.emit({ type: 'transcription', role: 'user', text: pendingTranscript })
        }
        const reply = await chatSession.send(transcript)
        const replyText = reply.text.trim()
        if (replyText && !this.stopped) {
          this.emit({ type: 'transcription', role: 'assistant', text: replyText })
          const audioBase64 = await geminiTextToSpeech(replyText, getVoice())
          if (!this.stopped) {
            this.playAudio(Buffer.from(audioBase64, 'base64'))
            if (this.speaking) return
          }
        }
      } catch (fallbackError) {
        const fallbackMessage = fallbackError instanceof Error
          ? fallbackError.message
          : String(fallbackError)
        this.emit({ type: 'error', message: `Voice fallback failed: ${fallbackMessage}` })
      }
    } else {
      this.emit({ type: 'error', message: `Gemini Live failed: ${message}` })
    }

    if (!this.stopped) {
      this.fallbackActive = false
      this.emit({ type: 'status', status: 'idle' })
    }
    this.release()
  }

  private commitTranscript(role: 'user' | 'assistant'): void {
    const text = role === 'user' ? this.pendingInputTranscript : this.pendingOutputTranscript
    if (!text) return
    const committedTranscripts = role === 'user'
      ? this.committedInputTranscripts
      : this.committedOutputTranscripts
    if (committedTranscripts.has(text)) {
      if (role === 'user') this.pendingInputTranscript = ''
      else this.pendingOutputTranscript = ''
      return
    }
    committedTranscripts.add(text)
    this.emit({ type: 'transcription', role, text })
    void chatSession.recordLiveMessage(role, text).catch((error: unknown) => {
      console.error('[Gemini Live] Could not save transcript to Brain and Firestore:', error)
    })
    if (role === 'user') {
      this.lastUserTranscript = text
      this.awaitingResponse = true
      this.pendingInputTranscript = ''
    } else {
      this.pendingOutputTranscript = ''
    }
  }

  private buildDurableConversationContext(): string {
    const memoryContext = formatCompleteMemoryForPrompt(loadMemory())
    const history = chatSession.getHistory()
    const historyContext = history.length > 0
      ? `[PREVIOUS CONVERSATION HISTORY — use this when the user refers to earlier chats]\n${history
        .map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.content}`)
        .join('\n')}`
      : ''
    const savedContext = [memoryContext, historyContext].filter(Boolean).join('\n\n')
    return savedContext
      ? `\n\n${savedContext}\n\nDo not claim you only know what the user said in this Live Chat. Use the saved Brain memory and prior conversation above when asked what you remember.`
      : '\n\nNo saved Brain facts or prior chat history were found for this account. Do not claim to remember facts that are not present.'
  }

  private cleanup(): void {
    this.session?.close()
    this.session = null
    this.stopPlayback()
  }

  private stopPlayback(): void {
    this.speaking = false
    this.playbackEndsAt = 0
    if (this.playbackTimer) clearTimeout(this.playbackTimer)
    this.playbackTimer = null
    this.emit({ type: 'interrupt' })
  }

  private schedulePlaybackEnd(durationMs: number): void {
    const now = nowMillis()
    this.playbackEndsAt = Math.max(now, this.playbackEndsAt) + durationMs
    if (this.playbackTimer) clearTimeout(this.playbackTimer)
    this.playbackTimer = setTimeout(() => {
      this.playbackTimer = null
      if (nowMillis() < this.playbackEndsAt) {
        this.schedulePlaybackEnd(0)
        return
      }
      this.speaking = false
      if (this.fallbackActive) this.finishFallback()
      else if (!this.stopped && !this.failed) this.emit({ type: 'status', status: 'listening' })
    }, Math.max(0, this.playbackEndsAt - now) + 60)
  }

  private finishFallback(): void {
    if (!this.fallbackActive) return
    this.fallbackActive = false
    if (!this.stopped) this.emit({ type: 'status', status: 'idle' })
    this.release()
  }

  private eventError(event: ErrorEvent): Error {
    return event.error instanceof Error
      ? event.error
      : new Error(event.message || 'Gemini Live WebSocket error')
  }
}

let activeVoiceChat: GeminiLiveVoiceChat | null = null

export async function startGeminiLiveVoiceChat(
  emit: (event: VoiceChatEvent) => void,
  executeTool: LiveToolExecutor,
  finishDesktopTask: () => Promise<void>,
): Promise<void> {
  if (activeVoiceChat) throw new Error('Voice chat is already active')
  const reference: { current: GeminiLiveVoiceChat | null } = { current: null }
  const voiceChat = new GeminiLiveVoiceChat(emit, () => {
    if (activeVoiceChat === reference.current) activeVoiceChat = null
  }, executeTool, finishDesktopTask)
  reference.current = voiceChat
  activeVoiceChat = voiceChat
  try {
    await voiceChat.start()
  } catch (error) {
    voiceChat.stop()
    throw error
  }
}

export function stopGeminiLiveVoiceChat(): void {
  activeVoiceChat?.stop()
}

export function sendGeminiLiveMicrophoneAudio(audio: Buffer): void {
  activeVoiceChat?.sendMicrophoneAudio(audio)
}

export function sendGeminiLiveVisionFrame(source: 'screen' | 'camera', data: string): void {
  if (!activeVoiceChat) throw new Error('Start Live Chat before sharing a screen or camera.')
  activeVoiceChat.sendVisionFrame(source, data)
}

export function setGeminiLiveVisionPermission(source: 'screen' | 'camera', enabled: boolean): void {
  activeVoiceChat?.setVisionPermission(source, enabled)
}

export function resolveGeminiLiveVisionRequest(
  requestId: string,
  source: 'screen' | 'camera',
  result: VisionRequestResult,
): boolean {
  return activeVoiceChat?.resolveVisionRequest(requestId, source, result) ?? false
}
