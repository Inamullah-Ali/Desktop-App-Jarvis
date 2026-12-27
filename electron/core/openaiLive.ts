import WebSocket from 'ws'
import { ALL_TOOLS } from '../actions'
import { isWebAgentRoutedToolName, LIVE_WEB_AGENT_TOOLS } from './liveWebAgent'
import { chatSession } from './chatSession'
import { formatCompleteMemoryForPrompt, loadMemory } from '../memory/memoryManager'
import { buildSystemPrompt } from './promptBuilder'
import type { VoiceChatEvent } from './geminiLive'

type VisionSource = 'screen'
type VisionResult = { frames: string[] } | { error: string }
type PendingVisionRequest = {
  source: VisionSource
  resolve: (result: VisionResult) => void
  timeout: NodeJS.Timeout
}
type LiveToolExecutor = (
  toolName: string,
  args: Record<string, unknown>,
  userMessage: string,
) => Promise<string>

const INPUT_SAMPLE_RATE = 16_000
const OUTPUT_SAMPLE_RATE = 16_000
const STARTUP_TIMEOUT_MS = 30_000
const LOCAL_EVENT_MARKER = '[JARVICE_LOCAL_EVENT]'

const LIVE_VISION_TOOLS = [
  {
    name: 'inspect_screen',
    description: 'Inspect shared screen frames for visual questions. Targeted coordinate lookup is an emergency fallback only after get_ui_tree explicitly returns an empty tree.',
    parameters: {
      type: 'OBJECT',
      properties: {
        window_name: { type: 'STRING', description: 'Window name whose get_ui_tree result was explicitly empty.' },
        query: { type: 'STRING', description: 'Visible UI element to locate in the emergency fallback.' },
      },
      required: [],
    },
  },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function toOpenAISchema(value: unknown): unknown {
  if (!isRecord(value)) return value
  const schema = { ...value }
  if (typeof schema.type === 'string') schema.type = schema.type.toLowerCase()
  if (isRecord(schema.properties)) {
    schema.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, child]) => [key, toOpenAISchema(child)]),
    )
  }
  if (isRecord(schema.items)) schema.items = toOpenAISchema(schema.items)
  return schema
}

function getToolDefinitions(): Record<string, unknown>[] {
  return [
    ...ALL_TOOLS.filter(
      (tool) =>
        !isWebAgentRoutedToolName(tool.name) &&
        tool.name !== 'inspect_screen' &&
        tool.name !== 'export_daraz_orders_to_excel' &&
        tool.name !== 'export_visible_web_data_to_excel',
    ),
    ...LIVE_WEB_AGENT_TOOLS,
    ...LIVE_VISION_TOOLS,
  ].map((tool) => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: toOpenAISchema(tool.parameters),
    strict: false,
  }))
}

function getLiveInstructions(): string {
  const memory = formatCompleteMemoryForPrompt(loadMemory())
  const history = chatSession.getHistory()
  const historyContext = history.length
    ? `[PREVIOUS CONVERSATION HISTORY]\n${history
      .map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.content}`)
      .join('\n')}`
    : ''
  const savedContext = [memory, historyContext].filter(Boolean).join('\n\n')
  return buildSystemPrompt({ deepResearchAvailable: false, liveVisionAvailable: true })
    + (savedContext
      ? `\n\n${savedContext}\n\nUse saved Brain memory and previous conversation when relevant.`
      : '\n\nNo saved Brain facts or prior chat history were found for this account.')
    + '\n\nYou are in a live voice conversation. Keep spoken answers concise. Use available tools for desktop tasks. '
    + 'Only inspect the screen when the user asks or it is needed, and only if screen sharing is enabled.'
    + '\n\nWEB AGENT: For every request involving a website, browser page, account, order, browser tab, or web data, you MUST call web_agent_task with the complete original request. This runs the same step-by-step Web Agent used by Text Chat. Do not use desktop tools for website tasks. After a manual browser handoff, never ask the user to speak a password or one-time code; ask them to enter it directly in the browser or secure Jarvis card, then call web_agent_continue after they say it is done. Use the on-screen Jarvis prompt for approvals and never approve on the user\'s behalf.'
}

class OpenAILiveVoiceChat {
  private socket: WebSocket | null = null
  private stopped = false
  private failed = false
  private started = false
  private responseInProgress = false
  private pendingInputTranscript = ''
  private pendingOutputTranscript = ''
  private lastUserTranscript = ''
  private readonly permissions: Record<VisionSource, boolean> = { screen: false }
  private readonly pendingVisionRequests = new Map<string, PendingVisionRequest>()

  constructor(
    private readonly apiKey: string,
    private readonly emit: (event: VoiceChatEvent) => void,
    private readonly executeTool: LiveToolExecutor,
    private readonly finishDesktopTask: () => Promise<void>,
    private readonly release: () => void,
  ) {}

  start(): Promise<void> {
    this.emit({ type: 'status', status: 'connecting' })
    return new Promise((resolve, reject) => {
      let settled = false
      const startupTimer = setTimeout(() => {
        failStartup(new Error('OpenAI Live connection timed out.'))
      }, STARTUP_TIMEOUT_MS)
      const failStartup = (error: Error) => {
        if (settled) return
        settled = true
        clearTimeout(startupTimer)
        reject(error)
      }

      const socket = new WebSocket('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1', {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        handshakeTimeout: STARTUP_TIMEOUT_MS,
      })
      this.socket = socket

      socket.on('open', () => {
        this.send({
          type: 'session.update',
          session: {
            type: 'realtime',
            model: 'gpt-realtime-2.1',
            output_modalities: ['audio'],
            instructions: getLiveInstructions(),
            tools: getToolDefinitions(),
            tool_choice: 'auto',
            audio: {
              input: {
                format: { type: 'audio/pcm', rate: INPUT_SAMPLE_RATE },
                transcription: { model: 'gpt-4o-mini-transcribe' },
                turn_detection: { type: 'semantic_vad' },
              },
              output: {
                format: { type: 'audio/pcm', rate: OUTPUT_SAMPLE_RATE },
                voice: 'marin',
              },
            },
          },
        })
      })
      socket.on('message', (data) => {
        try {
          const event: unknown = JSON.parse(data.toString())
          if (!isRecord(event) || typeof event.type !== 'string') return
          if (event.type === 'error' && !settled) {
            const message = isRecord(event.error) && typeof event.error.message === 'string'
              ? event.error.message
              : 'OpenAI Live rejected the session configuration.'
            failStartup(new Error(message))
            return
          }
          if (event.type === 'session.updated' && !settled) {
            settled = true
            clearTimeout(startupTimer)
            this.started = true
            this.emit({ type: 'status', status: 'listening' })
            resolve()
          }
          void this.handleEvent(event).catch((error: unknown) => this.handleFailure(error))
        } catch (error) {
          this.handleFailure(error)
        }
      })
      socket.on('error', (error) => {
        if (!settled) failStartup(error)
        else this.handleFailure(error)
      })
      socket.on('close', (code, reason) => {
        if (!settled) {
          failStartup(new Error(`OpenAI Live connection closed during startup (${code}): ${reason.toString()}`))
        } else if (!this.stopped && !this.failed) {
          this.handleFailure(new Error(`OpenAI Live connection closed (${code}).`))
        }
      })
    })
  }

  sendMicrophoneAudio(audio: Buffer): void {
    if (!this.started || this.stopped || this.failed || audio.length === 0) return
    if (audio.length % 2 !== 0) {
      this.handleFailure(new Error('Microphone audio must contain complete 16-bit PCM samples.'))
      return
    }
    this.send({
      type: 'input_audio_buffer.append',
      audio: audio.toString('base64'),
    })
  }

  sendProactivePrompt(prompt: string): boolean {
    if (
      !this.started
      || this.stopped
      || this.failed
      || this.responseInProgress
      || this.pendingInputTranscript
      || this.socket?.readyState !== WebSocket.OPEN
    ) return false
    this.send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: `${LOCAL_EVENT_MARKER} ${prompt}` }],
      },
    })
    this.send({ type: 'response.create' })
    return true
  }

  sendVisionFrame(source: VisionSource, data: string): void {
    if (!this.started || this.stopped || this.failed) {
      throw new Error('Start Live Chat before sharing a screen.')
    }
    if (!this.permissions[source]) throw new Error(`OpenAI ${source} access is off.`)
    this.send({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_image', image_url: `data:image/jpeg;base64,${data}` }],
      },
    })
  }

  setVisionPermission(source: VisionSource, enabled: boolean): void {
    this.permissions[source] = enabled
    if (enabled) return
    for (const [requestId, pending] of this.pendingVisionRequests) {
      if (pending.source !== source) continue
      clearTimeout(pending.timeout)
      pending.resolve({ error: `OpenAI ${source} access was turned off.` })
      this.pendingVisionRequests.delete(requestId)
    }
  }

  resolveVisionRequest(requestId: string, source: VisionSource, result: VisionResult): boolean {
    const pending = this.pendingVisionRequests.get(requestId)
    if (!pending || pending.source !== source) return false
    clearTimeout(pending.timeout)
    this.pendingVisionRequests.delete(requestId)
    pending.resolve(result)
    return true
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    for (const pending of this.pendingVisionRequests.values()) {
      clearTimeout(pending.timeout)
      pending.resolve({ error: 'Live Chat ended before the frame was captured.' })
    }
    this.pendingVisionRequests.clear()
    this.closeSocket()
    void this.finishDesktopTask().catch((error: unknown) => {
      console.error('[OpenAI Live] Could not restore the Jarvice window after stopping:', error)
    })
    this.emit({ type: 'interrupt' })
    this.emit({ type: 'status', status: 'idle' })
    this.release()
  }

  private send(event: Record<string, unknown>): void {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      if (!this.stopped && !this.failed) this.handleFailure(new Error('OpenAI Live connection is not ready.'))
      return
    }
    socket.send(JSON.stringify(event), (error) => {
      if (error) this.handleFailure(error)
    })
  }

  private async handleEvent(event: Record<string, unknown>): Promise<void> {
    if (this.stopped || this.failed) return
    if (event.type === 'error') {
      const message = isRecord(event.error) && typeof event.error.message === 'string'
        ? event.error.message
        : 'OpenAI Live returned an error.'
      this.handleFailure(new Error(message))
      return
    }
    if (event.type === 'input_audio_buffer.speech_started') {
      this.responseInProgress = false
      this.emit({ type: 'interrupt' })
      this.emit({ type: 'status', status: 'listening' })
      return
    }
    if (event.type === 'conversation.item.input_audio_transcription.completed') {
      const transcript = typeof event.transcript === 'string' ? event.transcript.trim() : ''
      if (transcript) {
        this.pendingInputTranscript = transcript
        this.lastUserTranscript = transcript
        this.emit({ type: 'transcription', role: 'user', text: transcript })
        void chatSession.recordLiveMessage('user', transcript).catch((error: unknown) => {
          console.error('[OpenAI Live] Could not save user transcript:', error)
        })
      }
      return
    }
    if (event.type === 'response.output_audio_transcript.delta') {
      if (typeof event.delta === 'string') this.pendingOutputTranscript += event.delta
      return
    }
    if (event.type === 'response.output_audio_transcript.done') {
      const transcript = typeof event.transcript === 'string'
        ? event.transcript.trim()
        : this.pendingOutputTranscript.trim()
      this.pendingOutputTranscript = ''
      if (transcript) {
        this.emit({ type: 'transcription', role: 'assistant', text: transcript })
        void chatSession.recordLiveMessage('assistant', transcript).catch((error: unknown) => {
          console.error('[OpenAI Live] Could not save assistant transcript:', error)
        })
      }
      return
    }
    if (event.type === 'response.output_audio.delta' && typeof event.delta === 'string') {
      this.emit({ type: 'status', status: 'speaking' })
      this.emit({ type: 'audio', data: event.delta, sampleRate: OUTPUT_SAMPLE_RATE })
      return
    }
    if (event.type === 'response.created') {
      this.responseInProgress = true
      return
    }
    if (event.type === 'response.done') {
      this.responseInProgress = false
      const response = isRecord(event.response) ? event.response : null
      if (response && response.status !== 'completed') {
        const statusDetails = isRecord(response.status_details) ? response.status_details : null
        const detailError = statusDetails && isRecord(statusDetails.error) ? statusDetails.error : null
        const message = detailError && typeof detailError.message === 'string'
          ? detailError.message
          : `OpenAI response ended with status '${String(response.status)}'.`
        this.handleFailure(new Error(message))
        return
      }
      const output = response && Array.isArray(response.output) ? response.output : []
      const calls = output.filter((item): item is Record<string, unknown> =>
        isRecord(item) && item.type === 'function_call',
      )
      if (calls.length > 0) {
        await this.handleToolCalls(calls)
      } else {
        this.pendingInputTranscript = ''
        this.pendingOutputTranscript = ''
        await this.finishDesktopTask()
        if (!this.stopped && !this.failed) this.emit({ type: 'status', status: 'listening' })
      }
      return
    }
  }

  private async handleToolCalls(calls: Record<string, unknown>[]): Promise<void> {
    const visionFrames: string[] = []
    try {
      for (const call of calls) {
        if (this.stopped || this.failed) return
        const name = typeof call.name === 'string' ? call.name : ''
        const callId = typeof call.call_id === 'string' ? call.call_id : ''
        if (!name || !callId) throw new Error('OpenAI Live returned an invalid function call.')
        const rawArgs = typeof call.arguments === 'string' ? call.arguments : '{}'
        let args: Record<string, unknown>
        try {
          const parsed: unknown = JSON.parse(rawArgs)
          if (!isRecord(parsed)) throw new Error('Tool arguments must be a JSON object.')
          args = parsed
        } catch (error) {
          throw new Error(`OpenAI Live returned invalid arguments for '${name}': ${String(error)}`)
        }

        const source = name === 'inspect_screen' && typeof args.query !== 'string' ? 'screen' : null
        let result: string
        if (source) {
          const visionResult = await this.inspectVision(source)
          result = visionResult.result
          visionFrames.push(...(visionResult.frames || []))
        } else {
          result = await this.executeTool(
            name,
            args,
            this.pendingInputTranscript || this.lastUserTranscript,
          )
        }
        this.send({
          type: 'conversation.item.create',
          item: { type: 'function_call_output', call_id: callId, output: result },
        })
      }

      if (visionFrames.length > 0) {
        this.send({
          type: 'conversation.item.create',
          item: {
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_text', text: 'Inspect the authorized screen frames and answer the user.' },
              ...visionFrames.map((data) => ({
                type: 'input_image',
                image_url: `data:image/jpeg;base64,${data}`,
              })),
            ],
          },
        })
      }
      this.send({ type: 'response.create' })
    } catch (error) {
      this.handleFailure(error)
    }
  }

  private async inspectVision(source: VisionSource): Promise<{ result: string; frames?: string[] }> {
    if (!this.permissions[source]) {
      return { result: `OpenAI ${source} access is off. Ask the user to enable Live Chat access before trying again.` }
    }
    const requestId = `${source}_${Date.now()}_${Math.random().toString(36).slice(2)}`
    const result = await new Promise<VisionResult>((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingVisionRequests.delete(requestId)
        resolve({ error: `Timed out while capturing the ${source}.` })
      }, 30_000)
      this.pendingVisionRequests.set(requestId, { source, resolve, timeout })
      this.emit({ type: 'vision-request', requestId, source })
    })
    if ('error' in result) return { result: `Could not inspect ${source}: ${result.error}` }
    return {
      result: `Captured ${result.frames.length} fresh ${source} frame(s). Inspect them and describe what is visible.`,
      frames: result.frames,
    }
  }

  private closeSocket(): void {
    const socket = this.socket
    this.socket = null
    if (!socket) return
    if (socket.readyState === WebSocket.OPEN) socket.close(1000, 'Live Chat stopped')
    else if (socket.readyState === WebSocket.CONNECTING) socket.terminate()
  }

  private handleFailure(error: unknown): void {
    if (this.stopped || this.failed) return
    this.failed = true
    const message = error instanceof Error ? error.message : String(error)
    this.closeSocket()
    for (const pending of this.pendingVisionRequests.values()) {
      clearTimeout(pending.timeout)
      pending.resolve({ error: 'OpenAI Live connection failed.' })
    }
    this.pendingVisionRequests.clear()
    this.emit({ type: 'error', message: `OpenAI Live failed: ${message}` })
    void this.finishDesktopTask().catch((restoreError: unknown) => {
      console.error('[OpenAI Live] Could not restore the Jarvice window after failure:', restoreError)
    }).finally(() => {
      if (this.failed && !this.stopped) {
        this.emit({ type: 'status', status: 'idle' })
        this.release()
      }
    })
  }
}

let activeVoiceChat: OpenAILiveVoiceChat | null = null

export async function startOpenAILiveVoiceChat(
  apiKey: string,
  emit: (event: VoiceChatEvent) => void,
  executeTool: LiveToolExecutor,
  finishDesktopTask: () => Promise<void>,
): Promise<void> {
  if (activeVoiceChat) throw new Error('Voice chat is already active')
  const reference: { current: OpenAILiveVoiceChat | null } = { current: null }
  const voiceChat = new OpenAILiveVoiceChat(apiKey, emit, executeTool, finishDesktopTask, () => {
    if (activeVoiceChat === reference.current) activeVoiceChat = null
  })
  reference.current = voiceChat
  activeVoiceChat = voiceChat
  try {
    await voiceChat.start()
  } catch (error) {
    voiceChat.stop()
    throw error
  }
}

export function stopOpenAILiveVoiceChat(): void {
  activeVoiceChat?.stop()
}

export function sendOpenAILiveMicrophoneAudio(audio: Buffer): void {
  activeVoiceChat?.sendMicrophoneAudio(audio)
}

export function sendOpenAILiveProactivePrompt(prompt: string): boolean {
  return activeVoiceChat?.sendProactivePrompt(prompt) ?? false
}

export function sendOpenAILiveVisionFrame(source: VisionSource, data: string): void {
  if (!activeVoiceChat) throw new Error('Start Live Chat before sharing a screen.')
  activeVoiceChat.sendVisionFrame(source, data)
}

export function setOpenAILiveVisionPermission(source: VisionSource, enabled: boolean): void {
  activeVoiceChat?.setVisionPermission(source, enabled)
}

export function resolveOpenAILiveVisionRequest(
  requestId: string,
  source: VisionSource,
  result: VisionResult,
): boolean {
  return activeVoiceChat?.resolveVisionRequest(requestId, source, result) ?? false
}