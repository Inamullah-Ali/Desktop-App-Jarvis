import { nowMillis } from '../../lib/date'
import { GoogleGenAI, Modality, StartSensitivity, type FunctionDeclaration, type LiveServerMessage, type Session } from '@google/genai'
import { GEMINI_LIVE_TOOLS } from '../actions'
import { getLatestDarazOrdersFilePath } from '../actions/webAutomation'
import { chatSession } from './chatSession'
import { formatLiveConversationHistory } from './conversationContext'
import { buildSystemPrompt } from './promptBuilder'
import { formatCompleteMemoryForPrompt, loadMemory } from '../memory/memoryManager'
import { getGeminiKey, sanitizeApiKeyText } from './configManager'
import { liveModels, noteLiveFailure } from './gemini'
import { getAgentMouseFunctionDeclarations } from '../../src/main/mcpClient'

const INPUT_SAMPLE_RATE = 16_000
const OUTPUT_SAMPLE_RATE = 24_000
const LIVE_SESSION_SETUP_TIMEOUT_MS = 15_000
const CHARACTER_SWITCH_CONNECT_TIMEOUT_MS = 50_000
const LOCAL_EVENT_MARKER = '[JARVICE_LOCAL_EVENT]'
const DEFAULT_CHARACTER_NAMES = { boy: 'Jarvis', girl: 'Jaanu' }
type Character = 'boy' | 'girl'
type CharacterNames = { boy: string; girl: string }
type ConnectedLiveSession = { session: Session; model: string }
type WarmCharacterConnection = { character: Character; connection: Promise<ConnectedLiveSession> }

function cleanCharacterName(value: string, fallback: string): string {
  const name = value.replace(/[\r\n]/g, ' ').trim().slice(0, 40)
  return name || fallback
}

function detectCharacterSwitch(
  text: string,
  names: CharacterNames,
  activeCharacter: Character,
): Character | null {
  const normalized = text.trim().toLocaleLowerCase()
  if (!normalized) return null

  const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const nameRequest = (name: string) => new RegExp(
    `\\b(?:switch\\s+(?:to\\s+)?|send\\s+to\\s+|call\\s+|bring\\s+)${escapeRegex(name)}(?=$|\\W)`,
    'i',
  ).test(normalized) || new RegExp(
    `\\b${escapeRegex(name)}\\s+(?:ko\\s+)?(?:bulao|bulaiye|bhejo|bhejiye|call(?:\\s+(?:karo|kro))?|switch\\s+(?:karo|kro|kar\\s+do|kardo)|send\\s+(?:karo|kro|kar\\s+do|kardo))\\b`,
    'i',
  ).test(normalized)
  const genericNameCommand = normalized.match(
    /\b(?:(?:switch(?:\s+to)?|send(?:\s+to)?|call|bring)\s+(?:the\s+)?([a-z][a-z'-]*(?:\s+[a-z][a-z'-]*){0,2})|([a-z][a-z'-]*(?:\s+[a-z][a-z'-]*){0,2})\s+(?:ko\s+)?(?:bulao|bulaiye|bhejo|bhejiye|call(?:\s+(?:karo|kro))?|switch\s+(?:karo|kro|kar\s+do|kardo)|send\s+(?:karo|kro|kar\s+do|kardo)))\b/i,
  )
  const unconfiguredNamedCommand = genericNameCommand
    ? ![names.boy, names.girl].some((name) =>
        name.toLocaleLowerCase() === (genericNameCommand[1] ?? genericNameCommand[2])?.toLocaleLowerCase(),
      )
    : false
  const namedVoiceRequest = normalized.match(
    /\b([a-z][a-z'-]*(?:\s+[a-z][a-z'-]*){0,2})\s+ki\s+(?:awaz|awaaz|voice)\s+(?:me|mein)\b/i,
  )
  const switchToOther = /\b(?:dusre|doosre|dusra|doosra|other|second|next)\s+(?:character|charactor|persona|voice)\s+(?:(?:mein|me)\s+)?(?:switch|change|karo|jao)\b|\b(?:switch|change)\s+(?:to\s+)?(?:the\s+)?(?:other|second|next|dusre|doosre)\s+(?:character|charactor|persona|voice)\b|\b(?:us|usay|use)\s*(?:ko)?\s*(?:bulao|bulaiye|bhejo|bhejiye|call(?:\s+(?:karo|kro))?|switch\s+(?:karo|kro|kar\s+do|kardo)|send\s+(?:karo|kro|kar\s+do|kardo))\b|\b(?:call|bring|send)\s+(?:her|him|the other one|the other character)\b|\b(?:call|bring|send)\s+(?:the\s+)?(?:other|second|next)\s+(?:character|persona|voice)\b/i.test(normalized)
  const girlCommand = /\b(?:girl|female|woman|ladki|larki)\s+(?:ko\s+)?(?:bulao|bulaiye|bhejo|bhejiye|call|switch|send)\b/i.test(normalized)
  const boyCommand = /\b(?:boy|male|man|ladka|larka)\s+(?:ko\s+)?(?:bulao|bulaiye|bhejo|bhejiye|call|switch|send)\b/i.test(normalized)
  if (
    nameRequest(names.girl)
    || namedVoiceRequest?.[1] === names.girl.toLocaleLowerCase()
    || /\b(?:girl\s+character\s+mein\s+jao|talk\s+like\s+a\s+girl)\b/i.test(normalized)
    || /\bswitch\s+to\s+(?:the\s+)?girl\b/i.test(normalized)
    || /\b(?:girl|female|woman|ladki|larki)\s+(?:ki\s+)?(?:awaz|awaaz|voice)(?:\s+(?:me|mein))?\b/i.test(normalized)
    || /\b(?:call|bring|send)\s+(?:the\s+)?(?:girl|female|woman|ladki|larki)\b/i.test(normalized)
    || girlCommand
  ) return 'girl'
  if (
    nameRequest(names.boy)
    || namedVoiceRequest?.[1] === names.boy.toLocaleLowerCase()
    || /\bboy\s+character\s+mein\s+jao\b|\btalk\s+like\s+a\s+boy\b/i.test(normalized)
    || /\bswitch\s+to\s+(?:the\s+)?boy\b/i.test(normalized)
    || /\b(?:boy|male|man|ladka|larka)\s+(?:ki\s+)?(?:awaz|awaaz|voice)(?:\s+(?:me|mein))?\b/i.test(normalized)
    || /\b(?:call|bring|send)\s+(?:the\s+)?(?:boy|male|man|ladka|larka)\b/i.test(normalized)
    || boyCommand
  ) return 'boy'
  if (switchToOther) return activeCharacter === 'boy' ? 'girl' : 'boy'
  if (namedVoiceRequest) return 'girl'
  if (unconfiguredNamedCommand) return activeCharacter === 'boy' ? 'girl' : 'boy'
  return null
}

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
  | { type: 'status'; status: 'connecting' | 'listening' | 'speaking' | 'idle' }
  | { type: 'active-character'; character: 'boy' | 'girl'; name: string }
  | { type: 'character-switch-error'; message: string }
  | { type: 'transcription'; role: 'user' | 'assistant'; text: string }
  | { type: 'audio'; data: string; sampleRate: number }
  | { type: 'vision-request'; requestId: string; source: 'screen' }
  | { type: 'interrupt' }
  | { type: 'error'; message: string }

type VisionRequestResult = { frames: string[] } | { error: string }
type VisionToolResult = { result: string; frames?: string[] }
type PendingVisionRequest = {
  source: 'screen'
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
    description: 'Capture fresh shared-screen frames to answer a visual question. Analyze the attached frames directly; use AgentMouse tools for UI actions.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Optional visual question to answer from the captured frames.' },
      },
      required: [],
    },
  },
]

class GeminiLiveVoiceChat {
  private session: Session | null = null
  private model: string | null = null
  private activeCharacter: Character = 'boy'
  private characterNames: CharacterNames
  private switchingCharacter = false
  private characterSwitchPromise: Promise<void> | null = null
  private queuedCharacterSwitch: Character | null = null
  private warmCharacterConnection: WarmCharacterConnection | null = null
  private liveTranscriptHistory: string[] = []
  private visionSource: 'screen' | null = null
  private readonly visionPermissions = { screen: false }
  private readonly pendingVisionRequests = new Map<string, PendingVisionRequest>()
  private stopped = false
  private failed = false
  private speaking = false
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
  private apiKey: string | null = null

  constructor(
    private readonly emit: (event: VoiceChatEvent) => void,
    private readonly release: () => void,
    private readonly executeTool: LiveToolExecutor,
    private readonly finishDesktopTask: () => Promise<void>,
    characterNames: CharacterNames,
  ) {
    this.characterNames = {
      boy: cleanCharacterName(characterNames.boy, DEFAULT_CHARACTER_NAMES.boy),
      girl: cleanCharacterName(characterNames.girl, DEFAULT_CHARACTER_NAMES.girl),
    }
  }

  async start(): Promise<void> {
    const apiKey = getGeminiKey()
    if (!apiKey) throw new Error('No Gemini API key configured')
    this.apiKey = apiKey
    this.liveTranscriptHistory = formatLiveConversationHistory(chatSession.getHistory())

    this.emit({ type: 'status', status: 'connecting' })
    const connected = await this.connectSession(this.activeCharacter)
    this.session = connected.session
    this.model = connected.model

    if (this.stopped) {
      this.session.close()
      this.session = null
      return
    }
    if (this.failed) throw new Error('Gemini Live connection failed before microphone startup')
    this.emit({ type: 'status', status: 'listening' })
    this.emitActiveCharacter()
  }

  private async connectSession(character: Character, compactContext = false): Promise<ConnectedLiveSession> {
    const apiKey = this.apiKey
    if (!apiKey) throw new Error('No Gemini API key configured')
    const failures: string[] = []
    const models = this.model
      ? [this.model, ...liveModels().filter((model) => model !== this.model)]
      : liveModels()
    for (const model of models) {
      let candidate: Session | null = null
      let rejectSetupFailure: ((error: Error) => void) | null = null
      let abandoned = false
      let setupTimeout: NodeJS.Timeout | null = null
      const setupFailure = new Promise<never>((_, reject) => {
        rejectSetupFailure = reject
      })
      try {
        const client = new GoogleGenAI({ apiKey })
        const connection = client.live.connect({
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
                prebuiltVoiceConfig: { voiceName: character === 'boy' ? 'Dipper' : 'Kore' },
              },
            },
            systemInstruction: this.buildLiveSystemPrompt(character, compactContext),
            tools: [{
              functionDeclarations: [
                ...GEMINI_LIVE_TOOLS.filter((tool) => tool.name !== 'inspect_screen'),
                ...getAgentMouseFunctionDeclarations(),
                ...LIVE_VISION_TOOLS,
              ] as FunctionDeclaration[],
            }],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
          callbacks: {
            onmessage: (message) => {
              if (candidate && this.session === candidate) this.handleMessage(message)
            },
            onerror: (event) => {
              if (!candidate) {
                rejectSetupFailure?.(this.eventError(event))
              } else if (this.session === candidate) {
                void this.handleFailure(this.eventError(event))
              }
            },
            onclose: (event) => {
              const reason = event.reason ? `: ${event.reason}` : ''
              if (!candidate) {
                rejectSetupFailure?.(new Error(`Gemini Live setup connection closed (${event.code})${reason}`))
              } else if (this.session === candidate && !this.stopped && !this.failed) {
                void this.handleFailure(new Error(`Gemini Live connection closed (${event.code})${reason}`))
              }
            },
          },
        })
        void connection.then(
          (session) => {
            if (abandoned) session.close()
          },
          () => undefined,
        )
        setupTimeout = setTimeout(() => {
          rejectSetupFailure?.(
            new Error(`Gemini Live setup did not complete within ${LIVE_SESSION_SETUP_TIMEOUT_MS / 1000} seconds.`),
          )
        }, LIVE_SESSION_SETUP_TIMEOUT_MS)
        const connected = await Promise.race([connection, setupFailure])
        candidate = connected
        clearTimeout(setupTimeout)
        setupTimeout = null
        console.log(`[Gemini Live] Connected with ${model} using ${character === 'boy' ? 'Dipper' : 'Kore'}`)
        return { session: connected, model }
      } catch (error) {
        abandoned = true
        if (setupTimeout) clearTimeout(setupTimeout)
        const message = sanitizeApiKeyText(error, apiKey)
        failures.push(`${model}: ${message}`)
        noteLiveFailure(model, message)
        console.warn(`[Gemini Live] ${model} could not complete session setup; trying the next supported Live model. ${message}`)
      }
    }
    throw new Error(sanitizeApiKeyText(
      `Could not connect to any configured Gemini Live model. ${failures.join(' | ')}`,
      apiKey,
    ))
  }

  private buildLiveSystemPrompt(character: Character, compactContext = false): string {
    const characterName = this.characterNames[character]
    const recentLiveHistory = this.liveTranscriptHistory
      .slice(compactContext ? -10 : -30)
      .map((entry) => compactContext ? entry.slice(-800) : entry)
    const conversationContext = compactContext
      ? recentLiveHistory.length
        ? `\n\n[RECENT LIVE CONVERSATION]\n${recentLiveHistory.join('\n')}`
        : ''
      : this.buildDurableConversationContext() +
        (recentLiveHistory.length
          ? `\n\n[CURRENT LIVE CONVERSATION]\n${recentLiveHistory.join('\n')}`
          : '')
    const latestDarazWorkbookPath = getLatestDarazOrdersFilePath()
    const workbookContext = latestDarazWorkbookPath
      ? `\n\n[LATEST DARAZ ORDERS WORKBOOK]\nA Daraz orders workbook was saved at: ${latestDarazWorkbookPath}. Do not claim it was never requested or created. Tell the user the workbook filename and that it is on the Desktop, but do not read the full local path aloud. Open it only if the user explicitly asks.`
      : ''
    return buildSystemPrompt({
      deepResearchAvailable: false,
      liveVisionAvailable: true,
      characterNames: this.characterNames,
      activeCharacter: character,
    }) +
      conversationContext +
      workbookContext +
      `\n\nYou are in a live voice conversation as ${characterName}. Keep spoken answers concise. Use available tools for desktop tasks. ` +
      '\nUse only Gemini Live for every response; speak answers and rely on Live output transcription for the visible transcript. Jarvis connects to AgentMouse and calls pointer_open({allowInput: true}) automatically on the first desktop tool call; do not call it per task. For simple app-open-and-type tasks, make one pointer_batch call with launchTarget and all actions in steps, and screenshotAfter=false. Jarvis prepares the app target internally; do not call pointer_app or pointer_observe separately for this simple flow. Batch related UI actions, avoid observing after every action, and stop after at most 3 model rounds on simple tasks. Use AgentMouse pointer_* tools only for native desktop apps. For every website, browser, search, shopping, or online-account task, call web_agent_task with the complete original request and let the Jarvis Web Agent extension perform the whole task; do not answer that you cannot access the site without first trying. Continue paused extension tasks with web_agent_continue. Never use MCP pointer_* tools for browser pages, and never use direct search/browser tools instead of web_agent_task. Do not invoke an independent text-based Web Agent, shell commands, or legacy UI automation. When a user asks whether an earlier task or file is complete, use the supplied conversation history and saved workbook context; never claim the user did not request it. If the history shows a browser task was interrupted before a result, verify or continue that original task. For Daraz order retrieval, create a detailed Excel workbook from visible order data, then offer to open it. Never open a file without explicit confirmation. ' +
      '\nARTICLE READING: If the user asks you to read an article aloud, use AgentMouse pointer_observe or pointer_read_text to inspect the current browser page and provide a spoken, detailed summary. Do not falsely claim that website text cannot be accessed. Do not reproduce an entire third-party copyrighted article; offer a summary or a short excerpt instead. ' +
      '\nSOFTWARE DEVELOPMENT: Handle coding requests directly with available file and terminal tools. Work only in a project the user identified or authorized; inspect relevant files, make the requested changes, and run available checks. Never hand coding work to a background employee or claim a change or check succeeded without verifying it. If available tools cannot safely make or verify the change, explain that limitation clearly. ' +
      '\nLIVE VISION: When the enabled shared screen would materially help, you may request one frame without asking for each capture. ' +
      'Use inspect_screen only to answer visual questions; use AgentMouse pointer_* tools for desktop UI actions. ' +
      'A disabled permission will be rejected; do not claim to have seen anything unless a vision tool succeeds.'
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.discardWarmCharacterConnection()
    this.visionSource = null
    this.visionPermissions.screen = false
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
    if (this.stopped || this.failed || this.switchingCharacter || !this.session) return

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

  sendText(text: string, frame?: { source: 'screen'; data: string }): void {
    if (this.stopped || this.failed || !this.session) {
      throw new Error('Start Gemini Live before sending a message.')
    }
    this.lastUserTranscript = text
    this.awaitingResponse = true
    try {
      this.session.sendRealtimeInput({
        text,
        ...(frame ? { video: { data: frame.data, mimeType: 'image/jpeg' } } : {}),
      })
    } catch (error) {
      void this.handleFailure(error)
      throw error
    }
  }

  sendProactivePrompt(prompt: string): boolean {
    if (
      !this.session
      || this.stopped
      || this.failed
      || this.switchingCharacter
      || this.speaking
      || this.pendingToolCalls > 0
      || this.pendingInputTranscript
    ) return false
    try {
      this.session.sendRealtimeInput({ text: `${LOCAL_EVENT_MARKER} ${prompt}` })
      return true
    } catch (error) {
      console.error('[Gemini Live] Could not send a local proactive prompt:', sanitizeApiKeyText(error, this.apiKey ?? undefined))
      return false
    }
  }

  sendVisionFrame(source: 'screen', data: string): void {
    if (this.stopped || this.failed || !this.session) {
      throw new Error('Start Live Chat before sharing a screen.')
    }

    try {
      const sourceContext = this.visionSource === source
        ? undefined
        : 'The user has started sharing their computer screen live. ' +
          'Analyze these frames only to answer the user’s questions.'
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

  setVisionPermission(source: 'screen', enabled: boolean): void {
    this.visionPermissions[source] = enabled
    if (enabled) return

    for (const [requestId, pending] of this.pendingVisionRequests) {
      if (pending.source !== source) continue
      clearTimeout(pending.timeout)
      pending.resolve({ error: `Gemini ${source} access was turned off.` })
      this.pendingVisionRequests.delete(requestId)
    }
  }

  resolveVisionRequest(requestId: string, source: 'screen', result: VisionRequestResult): boolean {
    const pending = this.pendingVisionRequests.get(requestId)
    if (!pending || pending.source !== source) return false
    clearTimeout(pending.timeout)
    this.pendingVisionRequests.delete(requestId)
    pending.resolve(result)
    return true
  }

  private async inspectVision(source: 'screen'): Promise<VisionToolResult> {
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
    if (this.stopped || this.failed || this.switchingCharacter) return
    const functionCalls = message.toolCall?.functionCalls ?? []
    if (functionCalls.length > 0) {
      this.pendingToolCalls += functionCalls.length
      void this.handleToolCalls(functionCalls)
      this.pendingOutputTranscript = ''
    }
    const suppressToolPreamble = functionCalls.length > 0

    const content = message.serverContent
    if (!content) return

    if (content.interrupted) {
      this.stopPlayback()
    }

    const userText = content.inputTranscription?.text?.trim()
    if (userText) {
      this.pendingInputTranscript = mergeTranscriptText(this.pendingInputTranscript, userText)
      const internalEventTranscript = this.pendingInputTranscript.startsWith(LOCAL_EVENT_MARKER)
      if (internalEventTranscript) {
        if (content.inputTranscription?.finished) this.pendingInputTranscript = ''
      } else {
        const requestedCharacter = detectCharacterSwitch(
          this.pendingInputTranscript,
          this.characterNames,
          this.activeCharacter,
        )
        if (requestedCharacter && requestedCharacter !== this.activeCharacter) {
          this.prepareWarmCharacterConnection(requestedCharacter)
        }
        if (content.inputTranscription?.finished) this.commitTranscript('user')
      }
    }
    if (this.switchingCharacter) return

    const outputText = suppressToolPreamble ? '' : content.outputTranscription?.text?.trim()
    if (outputText) {
      this.turnHasAssistantResponse = true
      this.pendingOutputTranscript = mergeTranscriptText(this.pendingOutputTranscript, outputText)
    }

    for (const part of content.modelTurn?.parts ?? []) {
      const audioData = part.inlineData?.data
      if (audioData && !suppressToolPreamble) {
        this.turnHasAssistantResponse = true
        this.playAudio(Buffer.from(audioData, 'base64'))
      }
    }

    if (content.turnComplete) {
      if (this.pendingInputTranscript.startsWith(LOCAL_EVENT_MARKER)) {
        this.pendingInputTranscript = ''
      } else if (this.pendingInputTranscript) {
        this.commitTranscript('user')
      }
      this.discardWarmCharacterConnection()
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
    const apiKey = this.apiKey ?? undefined
    const message = sanitizeApiKeyText(error, apiKey)
    const failedModel = this.model
    const shouldTryFallback = failedModel ? noteLiveFailure(failedModel, message) : false
    let finalFailureMessage = `Gemini Live failed: ${message}`
    this.cleanup()
    try {
      await this.finishDesktopTask()
    } catch (restoreError) {
      console.error('[Gemini Live] Could not restore the Jarvice window after failure:', restoreError)
    }

    const pendingTranscript = this.pendingInputTranscript.trim()
      || (this.awaitingResponse ? this.lastUserTranscript : '')
    if (shouldTryFallback && apiKey && !this.stopped) {
      this.emit({ type: 'status', status: 'connecting' })
      try {
        this.model = null
        this.apiKey = apiKey
        const connected = await this.connectSession(this.activeCharacter)
        if (this.stopped) {
          connected.session.close()
          return
        }
        this.session = connected.session
        this.model = connected.model
        this.failed = false
        if (pendingTranscript) {
          this.pendingInputTranscript = ''
          this.sendText(pendingTranscript)
        }
        this.emit({ type: 'status', status: 'listening' })
        return
      } catch (fallbackError) {
        const fallbackMessage = sanitizeApiKeyText(fallbackError, apiKey)
        finalFailureMessage =
          `Gemini Live failed on ${failedModel ?? 'the active model'} and the Live-only fallback could not connect: ${fallbackMessage}`
      }
    }

    if (!this.stopped) {
      this.emit({ type: 'error', message: finalFailureMessage })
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
    this.recordTranscript(role, text)
    if (role === 'user') {
      this.lastUserTranscript = text
      this.awaitingResponse = true
      this.pendingInputTranscript = ''
      const requestedCharacter = detectCharacterSwitch(text, this.characterNames, this.activeCharacter)
      if (requestedCharacter && requestedCharacter !== this.activeCharacter) {
        void this.switchCharacter(requestedCharacter).catch(() => undefined)
      }
    } else {
      this.pendingOutputTranscript = ''
    }
  }

  private recordTranscript(role: 'user' | 'assistant', text: string): void {
    this.emit({ type: 'transcription', role, text })
    this.liveTranscriptHistory.push(`${role === 'user' ? 'User' : 'Assistant'}: ${text}`)
    if (this.liveTranscriptHistory.length > 50) this.liveTranscriptHistory.shift()
    void chatSession.recordLiveMessage(role, text).catch((error: unknown) => {
      console.error('[Gemini Live] Could not save transcript to Brain and Firestore:', error)
    })
  }

  async switchFromText(text: string): Promise<{ matched: boolean; switched: boolean; error?: string }> {
    const requestedCharacter = detectCharacterSwitch(text, this.characterNames, this.activeCharacter)
    if (!requestedCharacter || !this.session || this.stopped || this.failed) {
      return { matched: false, switched: false }
    }

    this.recordTranscript('user', text)
    this.awaitingResponse = true
    this.lastUserTranscript = text
    try {
      await this.switchCharacter(requestedCharacter)
      return { matched: true, switched: true }
    } catch (error) {
      const message = sanitizeApiKeyText(error, this.apiKey ?? undefined)
      return { matched: true, switched: false, error: message }
    }
  }

  private prepareWarmCharacterConnection(character: Character): void {
    if (!this.session || this.stopped || this.failed || this.switchingCharacter) return
    if (this.warmCharacterConnection?.character === character) return

    this.discardWarmCharacterConnection()
    const warmConnection: WarmCharacterConnection = {
      character,
      connection: this.connectSession(character, true),
    }
    this.warmCharacterConnection = warmConnection
    void warmConnection.connection.catch((error: unknown) => {
      if (this.warmCharacterConnection === warmConnection) this.warmCharacterConnection = null
      console.warn(
        '[Gemini Live] Could not preconnect the requested character:',
        sanitizeApiKeyText(error, this.apiKey ?? undefined),
      )
    })
  }

  private takeWarmCharacterConnection(character: Character): Promise<ConnectedLiveSession> {
    const warmConnection = this.warmCharacterConnection
    if (warmConnection?.character === character) {
      this.warmCharacterConnection = null
      return warmConnection.connection
    }

    this.discardWarmCharacterConnection()
    return this.connectSession(character, true)
  }

  private discardWarmCharacterConnection(): void {
    const warmConnection = this.warmCharacterConnection
    if (!warmConnection) return
    this.warmCharacterConnection = null
    void warmConnection.connection.then(
      ({ session }) => {
        if (this.session !== session) session.close()
      },
      () => undefined,
    )
  }

  updateCharacterNames(names: CharacterNames): void {
    this.characterNames = {
      boy: cleanCharacterName(names.boy, DEFAULT_CHARACTER_NAMES.boy),
      girl: cleanCharacterName(names.girl, DEFAULT_CHARACTER_NAMES.girl),
    }
    this.emitActiveCharacter()
  }

  getActiveCharacter(): Character {
    return this.activeCharacter
  }

  private async switchCharacter(character: Character): Promise<void> {
    if (!this.session || this.stopped || this.failed) throw new Error('Gemini Live is not active.')
    if (this.characterSwitchPromise) {
      this.queuedCharacterSwitch = character
      return this.characterSwitchPromise
    }

    const operation = this.processCharacterSwitches(character)
    this.characterSwitchPromise = operation
    try {
      await operation
    } finally {
      if (this.characterSwitchPromise === operation) this.characterSwitchPromise = null
    }
  }

  private async processCharacterSwitches(character: Character): Promise<void> {
    let target: Character | null = character
    let lastError: unknown
    while (target && !this.stopped && !this.failed) {
      this.queuedCharacterSwitch = null
      if (target !== this.activeCharacter) {
        try {
          await this.performCharacterSwitch(target)
          lastError = undefined
        } catch (error) {
          lastError = error
        }
      }
      target = this.queuedCharacterSwitch
      if (target === this.activeCharacter) target = null
    }
    if (lastError) throw lastError
  }

  private async performCharacterSwitch(character: Character): Promise<void> {
    if (!this.session || this.stopped || this.failed) throw new Error('Gemini Live is not active.')
    if (character === this.activeCharacter) {
      this.session.sendRealtimeInput({
        text: `The user asked to switch to ${this.characterNames[character]}, which is already the active character. Briefly confirm that ${this.characterNames[character]} is already speaking.`,
      })
      return
    }

    const previousSession = this.session
    this.switchingCharacter = true
    this.pendingOutputTranscript = ''
    this.turnHasAssistantResponse = false
    this.stopPlayback()
    this.emit({ type: 'status', status: 'connecting' })
    let connected: { session: Session; model: string }
    let timeout: NodeJS.Timeout | null = null
    let connectionTimedOut = false
    const connection = this.takeWarmCharacterConnection(character)
    try {
      connected = await Promise.race([
        connection,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            connectionTimedOut = true
            reject(new Error(`Switching characters timed out after ${CHARACTER_SWITCH_CONNECT_TIMEOUT_MS / 1000} seconds. The current character is still active.`))
          }, CHARACTER_SWITCH_CONNECT_TIMEOUT_MS)
        }),
      ])
    } catch (error) {
      this.switchingCharacter = false
      if (connectionTimedOut) {
        void connection.then(
          (lateConnection) => {
            if (this.session !== lateConnection.session) lateConnection.session.close()
          },
          (connectionError: unknown) => {
            console.warn('[Gemini Live] A timed-out character connection later failed:', sanitizeApiKeyText(connectionError, this.apiKey ?? undefined))
          },
        )
      }
      const message = sanitizeApiKeyText(error, this.apiKey ?? undefined)
      this.emit({ type: 'character-switch-error', message })
      if (!this.stopped && !this.failed && this.session === previousSession) {
        this.emit({ type: 'status', status: 'listening' })
        try {
          previousSession.sendRealtimeInput({
            text: `The requested character switch could not connect. Tell the user briefly that the switch failed and that you are still speaking as ${this.characterNames[this.activeCharacter]}.`,
          })
        } catch (fallbackError) {
          console.error('[Gemini Live] Could not explain the failed character switch:', fallbackError)
        }
      }
      throw error
    } finally {
      if (timeout) clearTimeout(timeout)
    }

    if (this.stopped || this.failed) {
      connected.session.close()
      this.switchingCharacter = false
      return
    }
    this.session = connected.session
    this.model = connected.model
    this.activeCharacter = character
    this.switchingCharacter = false
    previousSession.close()
    this.emitActiveCharacter()
    this.emit({ type: 'status', status: 'listening' })
    const greetingExample =
      character === 'girl'
        ? 'Ji Sir, Minahil hazir hai—batayein, main aapki kis tarah madad karun?'
        : 'Ji Sir, Jarvis wapas hazir hai—batayein, hum kahan se shuru karein?'
    connected.session.sendRealtimeInput({
      text: `You have just taken over as ${this.characterNames[character]} with this character's voice. Give a warm, natural, brief greeting in the user's language, then continue naturally as this character. Avoid the repetitive phrase "Aap ne bulaya?". For Roman Urdu, a suitable example is "${greetingExample}". Do not speak as the previous character.`,
    })
  }

  private emitActiveCharacter(): void {
    lastActiveCharacter = this.activeCharacter
    this.emit({
      type: 'active-character',
      character: this.activeCharacter,
      name: this.characterNames[this.activeCharacter],
    })
  }

  private buildDurableConversationContext(): string {
    const memoryContext = formatCompleteMemoryForPrompt(loadMemory())
    return memoryContext
      ? `\n\n[HISTORICAL BRAIN MEMORY]\n${memoryContext}\nTreat these facts as historical context only. They do not mean a task is currently running.`
      : '\n\nNo saved Brain facts were found for this account. Do not claim to remember facts that are not present.'
  }

  private cleanup(): void {
    this.session?.close()
    this.session = null
    this.apiKey = null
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
      if (!this.stopped && !this.failed) {
        this.emit({ type: 'status', status: 'listening' })
      }
    }, Math.max(0, this.playbackEndsAt - now) + 60)
  }

  private eventError(event: ErrorEvent): Error {
    return event.error instanceof Error
      ? event.error
      : new Error(event.message || 'Gemini Live WebSocket error')
  }
}

let activeVoiceChat: GeminiLiveVoiceChat | null = null
let lastActiveCharacter: Character = 'boy'

export function getActiveGeminiLiveCharacter(): Character {
  return activeVoiceChat?.getActiveCharacter() ?? lastActiveCharacter
}

export function isGeminiLiveVoiceChatActive(): boolean {
  return activeVoiceChat !== null
}

export function sendGeminiLiveText(
  text: string,
  frame?: { source: 'screen'; data: string },
): void {
  if (!activeVoiceChat) throw new Error('Start Gemini Live before sending a message.')
  activeVoiceChat.sendText(text, frame)
}

export async function startGeminiLiveVoiceChat(
  emit: (event: VoiceChatEvent) => void,
  executeTool: LiveToolExecutor,
  finishDesktopTask: () => Promise<void>,
  characterNames: CharacterNames = DEFAULT_CHARACTER_NAMES,
): Promise<void> {
  if (activeVoiceChat) throw new Error('Voice chat is already active')
  const reference: { current: GeminiLiveVoiceChat | null } = { current: null }
  const voiceChat = new GeminiLiveVoiceChat(emit, () => {
    if (activeVoiceChat === reference.current) activeVoiceChat = null
  }, executeTool, finishDesktopTask, characterNames)
  reference.current = voiceChat
  activeVoiceChat = voiceChat
  try {
    await voiceChat.start()
  } catch (error) {
    voiceChat.stop()
    throw error
  }
}

export async function switchGeminiLiveCharacterFromText(
  text: string,
): Promise<{ matched: boolean; switched: boolean; error?: string }> {
  if (!activeVoiceChat) return { matched: false, switched: false }
  return activeVoiceChat.switchFromText(text)
}

export function updateGeminiLiveCharacterNames(names: CharacterNames): void {
  activeVoiceChat?.updateCharacterNames(names)
}

export function stopGeminiLiveVoiceChat(): void {
  activeVoiceChat?.stop()
}

export function sendGeminiLiveProactivePrompt(prompt: string): boolean {
  return activeVoiceChat?.sendProactivePrompt(prompt) ?? false
}

export function sendGeminiLiveMicrophoneAudio(audio: Buffer): void {
  activeVoiceChat?.sendMicrophoneAudio(audio)
}

export function sendGeminiLiveVisionFrame(source: 'screen', data: string): void {
  if (!activeVoiceChat) throw new Error('Start Live Chat before sharing a screen.')
  activeVoiceChat.sendVisionFrame(source, data)
}

export function setGeminiLiveVisionPermission(source: 'screen', enabled: boolean): void {
  activeVoiceChat?.setVisionPermission(source, enabled)
}

export function resolveGeminiLiveVisionRequest(
  requestId: string,
  source: 'screen',
  result: VisionRequestResult,
): boolean {
  return activeVoiceChat?.resolveVisionRequest(requestId, source, result) ?? false
}
