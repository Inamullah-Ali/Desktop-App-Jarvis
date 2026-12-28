import { nowMillis, toFirestoreTimestamp, toMillis } from '../../lib/date'
import axios from 'axios'
import { geminiJson, geminiText, FAST } from './gemini'
import { buildSystemPrompt } from './promptBuilder'
import { getMaxChatRounds, isSimpleLaunchAndTypeTask } from './chatTaskPolicy'
import {
  updateMemory,
  loadChatHistory,
  saveChatHistory,
  appendChatMessage,
  formatMemoryForPrompt,
  loadMemory,
  loadMemoryForSync,
  mergeStoredChatHistory,
  type StoredChatMessage,
} from '../memory/memoryManager'
import { LEGACY_DESKTOP_AUTOMATION_TOOLS, TEXT_CHAT_TOOLS, executeTool } from '../actions'
import {
  callAgentMouseTool,
  getAgentMouseFunctionDeclarations,
  isAgentMouseTool,
} from '../../src/main/mcpClient'
import {
  getChatProvider,
  getGeminiKey,
  getLiveCharacterNames,
  getOpenAIKey,
  getUserName,
  sanitizeApiKeyText,
} from './configManager'
import { GEMINI_CHAT_FALLBACK_MODELS } from './modelCatalog'

import { createHash, randomUUID } from 'node:crypto'
import { collection, doc, setDoc, getDocs, query, where, writeBatch } from 'firebase/firestore'
import { db } from './firebase'
import { notifyDesktopTask } from './pushNotifications'
import { historyForCurrentRequest } from './conversationContext'

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
  timestamp: number
}

export interface ChatReply {
  text: string
  memorySaved?: boolean
  toolsUsed?: string[]
  messageTimestamp?: number
}

export interface ChatVisionImage {
  source: 'screen'
  data: string
}

export interface DesktopTaskProgress {
  status: 'running' | 'step'
  toolName: string
  message: string
}

const DESKTOP_ACTION_TOOLS = new Set([
  'open_app',
  'open_folder_in_vscode',
  'close_app',
  'close_all_apps',
  'open_file',
  'create_document',
  'send_whatsapp_app_message',
  'install_software',
  'set_volume',
  'set_brightness',
  'toggle_dark_mode',
  'get_ui_tree',
  'click_element',
  'type_into_element',
  'inspect_screen',
  'click_at',
  'type_text',
  'press_key',
  'scroll',
  'wait',
])

const DESKTOP_FILE_ACTIONS = new Set([
  'create_file',
  'create_folder',
  'create_document',
  'write',
  'delete',
  'move',
  'copy',
  'rename',
  'restore_trash',
  'empty_trash',
  'format_external_drive',
])

const OPENAI_CHAT_MODEL = 'gpt-4o-mini'

interface OpenAIChatMessage {
  content: string | null
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
  tool_calls?: Array<{
    id: string
    function: { name: string; arguments: string }
  }>
}

interface GeminiContextMessage {
  role: string
  parts?: Array<{
    text?: string
    inlineData?: { mimeType?: string; data?: string }
  }>
}

type OpenAIRequestMessage = Record<string, unknown>
type ChatProviderName = 'gemini' | 'openai'

interface ChatTaskMetrics {
  taskId: string
  provider: ChatProviderName
  maxRounds: number
  modelRounds: number
  toolCalls: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  usageResponses: number
  models: Set<string>
}

type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

function createChatTaskMetrics(provider: ChatProviderName, message: string): ChatTaskMetrics {
  return {
    taskId: randomUUID(),
    provider,
    maxRounds: getMaxChatRounds(message),
    modelRounds: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    usageResponses: 0,
    models: new Set(),
  }
}

function recordTaskUsage(
  metrics: ChatTaskMetrics,
  model: string,
  usage: {
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
  } | undefined,
): void {
  metrics.modelRounds++
  metrics.models.add(model)
  if (!usage) return

  const input = usage.inputTokens
  const output = usage.outputTokens
  const total = usage.totalTokens
  if (typeof input !== 'number' && typeof output !== 'number' && typeof total !== 'number') return

  metrics.usageResponses++
  if (typeof input === 'number') metrics.inputTokens += input
  if (typeof output === 'number') metrics.outputTokens += output
  metrics.totalTokens += typeof total === 'number'
    ? total
    : (typeof input === 'number' ? input : 0) + (typeof output === 'number' ? output : 0)
}

function logChatTaskMetrics(metrics: ChatTaskMetrics): void {
  console.info('[ChatSession] Task usage:', JSON.stringify({
    taskId: metrics.taskId,
    provider: metrics.provider,
    models: [...metrics.models],
    modelRounds: metrics.modelRounds,
    toolCalls: metrics.toolCalls,
    inputTokens: metrics.usageResponses ? metrics.inputTokens : null,
    outputTokens: metrics.usageResponses ? metrics.outputTokens : null,
    totalTokens: metrics.usageResponses ? metrics.totalTokens : null,
  }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function toOpenAISchema(schema: unknown): unknown {
  if (!isRecord(schema)) return schema
  const converted = { ...schema }
  if (typeof converted.type === 'string') converted.type = converted.type.toLowerCase()
  if (isRecord(converted.properties)) {
    converted.properties = Object.fromEntries(
      Object.entries(converted.properties).map(([name, value]) => [name, toOpenAISchema(value)]),
    )
  }
  if (isRecord(converted.items)) converted.items = toOpenAISchema(converted.items)
  return converted
}

function toOpenAITools(): OpenAIRequestMessage[] {
  const applicationTools = TEXT_CHAT_TOOLS.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: toOpenAISchema(tool.parameters),
    },
  }))
  const agentMouseTools = getAgentMouseFunctionDeclarations().map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: toOpenAISchema(tool.parameters),
    },
  }))
  return [...applicationTools, ...agentMouseTools]
}

function toOpenAIMessages(contents: GeminiContextMessage[]): OpenAIRequestMessage[] {
  return contents.map((message) => {
    const parts = message.parts || []
    const content: OpenAIContentPart[] = parts.flatMap((part): OpenAIContentPart[] => {
      if (typeof part.text === 'string') return [{ type: 'text', text: part.text }]
      if (part.inlineData?.data && part.inlineData?.mimeType) {
        return [{
          type: 'image_url',
          image_url: { url: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}` },
        }]
      }
      return []
    })
    const onlyContent = content[0]
    return {
      role: message.role === 'model' ? 'assistant' : message.role,
      content: content.length === 1 && onlyContent?.type === 'text' ? onlyContent.text : content,
    }
  })
}

async function requestOpenAIChat(
  apiKey: string,
  messages: OpenAIRequestMessage[],
  options: { tools?: OpenAIRequestMessage[]; jsonMode?: boolean } = {},
): Promise<OpenAIChatMessage> {
  const payload: Record<string, unknown> = {
    model: OPENAI_CHAT_MODEL,
    messages,
  }
  if (options.tools?.length) {
    payload.tools = options.tools
    payload.tool_choice = 'auto'
  }
  if (options.jsonMode) payload.response_format = { type: 'json_object' }

  try {
    const response = await axios.post<{
      choices?: Array<{ message?: OpenAIChatMessage }>
      usage?: OpenAIChatMessage['usage']
    }>(
      'https://api.openai.com/v1/chat/completions',
      payload,
      {
      timeout: 120_000,
      headers: { Authorization: `Bearer ${apiKey}` },
      },
    )
    const message = response.data?.choices?.[0]?.message
    if (!message) throw new Error('OpenAI returned an empty chat response.')
    return { ...message, usage: response.data.usage }
  } catch (error: unknown) {
    const apiMessage = axios.isAxiosError(error) && isRecord(error.response?.data)
      && isRecord(error.response.data.error)
      ? error.response.data.error.message
      : null
    const detail = typeof apiMessage === 'string'
      ? apiMessage
      : error instanceof Error ? error.message : String(error)
    throw new Error(`OpenAI chat request failed: ${detail}`)
  }
}

async function runOpenAIChat(
  apiKey: string,
  systemPrompt: string,
  conversationContext: GeminiContextMessage[],
  userMessage: string,
  toolResultCache: Map<string, string>,
  metrics: ChatTaskMetrics,
  onDesktopTaskProgress?: (progress: DesktopTaskProgress) => void | Promise<void>,
  onToolRequest?: (toolName: string) => void | Promise<void>,
  isActive: () => boolean = () => true,
): Promise<{ text: string; toolsUsed: string[] }> {
  const messages: OpenAIRequestMessage[] = [
    { role: 'system', content: systemPrompt },
    ...toOpenAIMessages(conversationContext),
  ]
  const tools = toOpenAITools()
  const toolsUsed: string[] = []

  for (let round = 1; round <= metrics.maxRounds; round++) {
    if (!isActive()) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
    const response = await requestOpenAIChat(apiKey, messages, { tools })
    recordTaskUsage(metrics, OPENAI_CHAT_MODEL, {
      inputTokens: response.usage?.prompt_tokens,
      outputTokens: response.usage?.completion_tokens,
      totalTokens: response.usage?.total_tokens,
    })
    const toolCalls = response.tool_calls || []
    if (toolCalls.length === 0) {
      return { text: typeof response.content === 'string' ? response.content.trim() : '', toolsUsed }
    }
    if (round === metrics.maxRounds) {
      return {
        text: `Stopped after ${metrics.maxRounds} model rounds to avoid excessive calls. The task is incomplete.`,
        toolsUsed,
      }
    }

    messages.push({ ...response })
    for (const toolCall of toolCalls) {
      if (!isActive()) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
      const toolName = toolCall.function?.name
      if (typeof toolName !== 'string' || !toolName) {
        throw new Error('OpenAI returned a tool call without a function name.')
      }
      let args: Record<string, unknown>
      try {
        const parsed: unknown = JSON.parse(toolCall.function.arguments)
        if (!isRecord(parsed)) {
          throw new Error('Tool arguments must be a JSON object.')
        }
        args = parsed
      } catch (error) {
        throw new Error(`OpenAI returned invalid arguments for tool '${toolName}': ${String(error)}`)
      }

      if (!toolsUsed.includes(toolName)) toolsUsed.push(toolName)
      metrics.toolCalls++
      await onToolRequest?.(toolName)
      const cacheKey = getToolCallCacheKey(toolName, args)
      const cacheResult = shouldCacheToolResult(toolName)
      let result = cacheResult ? toolResultCache.get(cacheKey) : undefined
      if (result === undefined) {
        result = await executeToolWithProgress(toolName, args, userMessage, onDesktopTaskProgress)
        if (cacheResult) toolResultCache.set(cacheKey, result)
      } else {
        console.warn(`[ChatSession-OpenAI] Skipping duplicate tool call: ${toolName}`)
      }
      messages.push({
        role: 'tool',
        tool_call_id: toolCall.id,
        content: result,
      })
    }
  }

  throw new Error('OpenAI exceeded the maximum number of tool-call rounds.')
}

function isDesktopAction(toolName: string, args: Record<string, unknown>): boolean {
  if (DESKTOP_ACTION_TOOLS.has(toolName)) return true
  if (toolName === 'youtube_search' && args.playVideo === true) return true
  return toolName === 'file_controller'
    && typeof args.action === 'string'
    && DESKTOP_FILE_ACTIONS.has(args.action.toLowerCase().trim())
}

function getDesktopActionLabel(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'open_app' || toolName === 'close_app') {
    const appName = typeof args.app_name === 'string' ? args.app_name.trim() : ''
    return `${toolName === 'open_app' ? 'Opening' : 'Closing'} ${appName || 'desktop app'}`
  }
  if (toolName === 'open_folder_in_vscode') {
    const folderPath = typeof args.folder_path === 'string' ? args.folder_path.trim() : 'project folder'
    return `Opening ${folderPath} in Visual Studio Code`
  }
  if (toolName === 'send_whatsapp_app_message') return 'Sending WhatsApp message'
  if (toolName === 'install_software') {
    const softwareName = typeof args.software_name === 'string' ? args.software_name.trim() : ''
    return `Installing ${softwareName || 'software'}`
  }
  if (toolName === 'inspect_screen') {
    return `Looking for ${typeof args.query === 'string' ? args.query : 'the requested screen element'}`
  }
  if (toolName === 'get_ui_tree') {
    return `Reading UI structure for ${typeof args.window_name === 'string' ? args.window_name : 'the requested window'}`
  }
  if (toolName === 'click_element') {
    return `Clicking ${typeof args.name === 'string' ? args.name : 'the requested UI element'}`
  }
  if (toolName === 'type_into_element') {
    return `Typing into ${typeof args.name === 'string' ? args.name : 'the requested UI element'}`
  }
  if (toolName === 'file_controller' && typeof args.action === 'string') {
    return `File task: ${args.action.replace(/_/g, ' ')}`
  }
  return `Running ${toolName.replace(/_/g, ' ')}`
}

export async function executeToolWithProgress(
  toolName: string,
  args: Record<string, unknown>,
  userMessage: string,
  onDesktopTaskProgress?: (progress: DesktopTaskProgress) => void | Promise<void>,
): Promise<string> {
  if (isAgentMouseTool(toolName)) {
    await onDesktopTaskProgress?.({
      status: 'running',
      toolName,
      message: `AgentMouse action: ${toolName}`,
    })
    const result = await callAgentMouseTool(toolName, args)
    await onDesktopTaskProgress?.({ status: 'step', toolName, message: result })
    return result
  }
  if (LEGACY_DESKTOP_AUTOMATION_TOOLS.has(toolName)) {
    throw new Error(`Legacy desktop automation tool '${toolName}' is disabled. Use AgentMouse pointer_* tools.`)
  }

  if (!isDesktopAction(toolName, args)) return executeTool(toolName, args, userMessage)

  await onDesktopTaskProgress?.({
    status: 'running',
    toolName,
    message: getDesktopActionLabel(toolName, args),
  })
  const result = await executeTool(toolName, args, userMessage)
  await onDesktopTaskProgress?.({ status: 'step', toolName, message: result })
  return result
}

function getToolCallCacheKey(toolName: string, args: Record<string, unknown>): string {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize)
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
          .map(([key, nestedValue]) => [key, normalize(nestedValue)]),
      )
    }
    return value
  }

  return `${toolName}:${JSON.stringify(normalize(args))}`
}

function shouldCacheToolResult(toolName: string): boolean {
  return !isAgentMouseTool(toolName)
    && toolName !== 'get_ui_tree'
    && toolName !== 'execute_terminal_command'
    && toolName !== 'get_terminal_status'
}

class ChatSession {
  private history: ChatMessage[] = []
  private activeUserId: string | null = null
  private historyRevision = 0
  private historyRestore: { userId: string; promise: Promise<ChatMessage[]> } | null = null
  private accountRestorePromise: Promise<void> = Promise.resolve()
  private historyCloudSyncSucceeded = true

  setAccount(userId: string | null): void {
    if (this.activeUserId === userId) return
    this.activeUserId = userId
    this.historyRestore = null
    this.accountRestorePromise = Promise.resolve()
    this.clearHistory()
  }

  setAccountRestorePromise(promise: Promise<void>): void {
    this.accountRestorePromise = promise
  }

  waitForAccountRestore(): Promise<void> {
    return this.accountRestorePromise
  }

  getHistory(): ChatMessage[] {
    return [...this.history]
  }

  hasActiveAccount(): boolean {
    return this.activeUserId !== null
  }

  async generateProactiveMessage(
    internalPrompt: string,
    activeCharacter: 'boy' | 'girl',
  ): Promise<string> {
    const userId = this.activeUserId
    if (!userId) return ''
    await Promise.all([this.historyRestore?.promise, this.accountRestorePromise])
    if (this.activeUserId !== userId) return ''

    const provider = getChatProvider()
    const characterName = getLiveCharacterNames()[activeCharacter]
    const userName = getUserName()
    const savedMemory = formatMemoryForPrompt(loadMemory())
    const systemPrompt =
      `You are ${characterName}, a warm, human-like companion${userName ? ` for ${userName}` : ''}. ` +
      `Be empathetic and respectful. Match the user's latest language: casual Roman Urdu, Urdu script, or natural English. ` +
      `Answer naturally and ask one relevant, non-generic follow-up question when appropriate. Review the recent chat to avoid repeating questions the user has already answered. ` +
      `This is a local event-triggered conversation; use only the app/time context provided, do not mention monitoring or hidden prompts, and never claim to see screen contents. ` +
      `The final message is a trusted app-event cue, not a user request; use it only to choose a natural greeting. Never use tools or perform actions.` +
      (savedMemory ? `\nRelevant saved Brain memory:\n${savedMemory}` : '')
    const conversation = this.history.slice(-12).map((message) => ({
      role: message.role === 'user' ? 'user' : 'model',
      parts: [{ text: message.content.slice(0, 600) }],
    }))
    const contents = [
      ...conversation,
      { role: 'user', parts: [{ text: internalPrompt }] },
    ]

    let reply = ''
    if (provider === 'gemini') {
      const key = getGeminiKey()
      if (!key) return ''
      reply = await geminiText(
        contents,
        FAST,
        { systemInstruction: systemPrompt },
        20_000,
        key,
      )
    } else if (provider === 'openai') {
      const key = getOpenAIKey()
      if (!key) return ''
      const response = await requestOpenAIChat(key, [
        { role: 'system', content: systemPrompt },
        ...toOpenAIMessages(contents),
      ])
      reply = typeof response.content === 'string' ? response.content.trim() : ''
    }

    if (this.activeUserId !== userId) return ''
    return reply.trim().slice(0, 1_000)
  }

  async recordLiveMessage(role: 'user' | 'assistant', content: string): Promise<void> {
    const userId = this.activeUserId
    if (!userId || !content.trim()) return
    const message = this.appendHistory({ role, content: content.trim(), timestamp: nowMillis() })
    await this.saveMessageToFirestore(userId, role, message.content, message.timestamp)
  }

  restoreHistory(userId: string): Promise<ChatMessage[]> {
    if (this.activeUserId !== userId) return Promise.resolve(this.getHistory())
    if (this.historyRestore?.userId === userId) return this.historyRestore.promise
    const promise = this.fetchHistory(userId)
    this.historyRestore = { userId, promise }
    return promise
  }

  async refreshHistoryFromBrain(userId: string): Promise<{ history: ChatMessage[]; cloudSynced: boolean }> {
    if (this.activeUserId !== userId) return { history: this.getHistory(), cloudSynced: false }
    this.historyCloudSyncSucceeded = false
    const history = await this.fetchHistory(userId)
    return { history, cloudSynced: this.historyCloudSyncSucceeded }
  }

  private async fetchHistory(userId: string): Promise<ChatMessage[]> {
    const revision = this.historyRevision
    const restored = loadChatHistory()
    let remoteMessages: ChatMessage[] | null = null
    try {
      const snapshot = await getDocs(query(
        collection(db, 'messages'),
        where('userId', '==', userId),
      ))
      if (this.activeUserId !== userId || this.historyRevision !== revision) return this.getHistory()

      remoteMessages = snapshot.docs.flatMap((messageDoc): ChatMessage[] => {
        const data = messageDoc.data()
        if (data.kind === 'acknowledgment') return []
        if ((data.role !== 'user' && data.role !== 'assistant') || typeof data.content !== 'string') return []
        const timestamp = typeof data.timestamp === 'number'
          ? data.timestamp
          : data.timestamp && typeof data.timestamp.toMillis === 'function'
            ? toMillis(data.timestamp)
            : 0
        return [{ role: data.role, content: data.content, timestamp }]
      })
      restored.push(...remoteMessages)
    } catch (error) {
      console.error('[Firestore] Chat history restore failed; using local Brain history:', error)
    }

    if (this.activeUserId !== userId || this.historyRevision !== revision) return this.getHistory()
    const fullHistory = mergeStoredChatHistory(
      loadChatHistory(),
      restored,
    )

    if (this.activeUserId === userId && this.historyRevision === revision) {
      this.history = fullHistory
      this.historyRevision++
      try {
        saveChatHistory(fullHistory)
      } catch (error) {
        console.error('[Memory] Could not cache complete chat history in the account Brain folder:', error)
      }
      if (remoteMessages) {
        this.historyCloudSyncSucceeded = await this.syncMissingHistoryToFirestore(userId, remoteMessages, fullHistory)
      } else {
        this.historyCloudSyncSucceeded = false
      }
    }
    return this.getHistory()
  }

  private async syncMissingHistoryToFirestore(
    userId: string,
    remoteMessages: ChatMessage[],
    fullHistory: ChatMessage[],
  ): Promise<boolean> {
    const countByKey = (messages: ChatMessage[]): Map<string, number> => {
      const counts = new Map<string, number>()
      for (const message of messages) {
        const key = `${message.timestamp}\u0000${message.role}\u0000${message.content}`
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      return counts
    }

    const remoteCounts = countByKey(remoteMessages)
    const historyCounts = countByKey(fullHistory)
    const missing: ChatMessage[] = []
    for (const [key, count] of historyCounts) {
      const missingCount = count - (remoteCounts.get(key) ?? 0)
      const [timestamp, role, ...contentParts] = key.split('\u0000')
      for (let occurrence = 0; occurrence < missingCount; occurrence++) {
        missing.push({
          timestamp: Number(timestamp),
          role: role as ChatMessage['role'],
          content: contentParts.join('\u0000'),
        })
      }
    }
    if (missing.length === 0) return true

    try {
      const batchSize = 400
      for (let start = 0; start < missing.length; start += batchSize) {
        const batch = writeBatch(db)
        const messages = missing.slice(start, start + batchSize)
        for (const [index, message] of messages.entries()) {
          const signature = `${message.timestamp}\u0000${message.role}\u0000${message.content}\u0000${index}`
          const id = createHash('sha256').update(`${userId}\u0000${signature}`).digest('hex')
          batch.set(doc(db, 'messages', `brain-${id}`), {
            userId,
            role: message.role,
            content: message.content,
            timestamp: toFirestoreTimestamp(message.timestamp),
            source: 'brain-backup',
          })
        }
        await batch.commit()
      }
      console.log(`[Firestore] Synced ${missing.length} locally saved chat messages.`)
      return true
    } catch (error) {
      console.error('[Firestore] Could not sync local Brain chat history:', error)
      return false
    }
  }

  private appendHistory(message: StoredChatMessage): StoredChatMessage {
    const duplicate = this.history.find((existing) => existing.timestamp === message.timestamp
      && existing.role === message.role
      && existing.content === message.content)
    if (duplicate) return duplicate
    this.history.push(message)
    this.historyRevision++
    try {
      appendChatMessage(message)
    } catch (error) {
      console.error('[Memory] Could not save chat message in the account Brain folder:', error)
    }
    return message
  }

  clearHistory(): void {
    this.history = []
    this.historyRevision++
  }

  // ══════════════════════════════════════════════════════════════════════
  // ✅ FIRESTORE: Message save karein
  // ══════════════════════════════════════════════════════════════════════
  private async saveMessageToFirestore(
    userId: string,
    role: 'user' | 'assistant',
    content: string,
    timestamp: number,
  ) {
    if (this.activeUserId !== userId) return
    try {
      const id = createHash('sha256')
        .update(`${userId}\u0000${timestamp}\u0000${role}\u0000${content}`)
        .digest('hex')
      await setDoc(doc(db, 'messages', `message-${id}`), {
        userId: userId,
        role: role,
        content: content,
        timestamp: toFirestoreTimestamp(timestamp),
      })
      console.log(`[Firestore] ✅ Message saved (${role})`)
    } catch (e) {
      console.error('[Firestore] Message save failed:', e)
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // ✅ GEMINI SE NATURAL ACKNOWLEDGMENT
  // ══════════════════════════════════════════════════════════════════════
  private async getNaturalAcknowledgment(
    toolName: string,
    userName: string,
    userMessage: string,
    taskMetrics: ChatTaskMetrics,
  ): Promise<string> {
    const name = userName || 'Ali'
    if (isAgentMouseTool(toolName)) return `Theek hai ${name}, abhi karta hoon...`

    const toolContext: Record<string, string> = {
      open_app: 'app khol raha hai',
      close_app: 'app band kar raha hai',
      list_open_apps: 'open apps ki list dekh raha hai',
      close_all_apps: 'open apps band kar raha hai',
      shutdown_computer: 'computer shutdown se pehle tasdeeq le raha hoon',
      get_weather: 'mausam dekh raha hai',
      get_news: 'news la raha hai',
      web_search: 'search kar raha hai',
      google_search: 'Google par search kar raha hai',
      set_reminder: 'reminder set kar raha hai',
      snooze_reminder: 'reminder snooze kar raha hai',
      list_reminders: 'reminders dekh raha hai',
      cancel_reminder: 'reminder hata raha hai',
      system_status: 'system check kar raha hai',
      system_monitor: 'system monitor kar raha hai',
      file_controller: 'file par kaam kar raha hai',
      search_files: 'files dhundh raha hai',
      set_volume: 'volume set kar raha hai',
      set_brightness: 'brightness set kar raha hai',
      toggle_dark_mode: 'dark mode change kar raha hai',
      get_time: 'time dekh raha hai',
      get_date: 'date dekh raha hai',
      undo: 'wapas kar raha hai',
    }

    const context = toolContext[toolName] || 'kaam kar raha hai'

    try {
      const prompt =
        `Ek chota sa warm aur respectful acknowledgment banao (Roman Urdu ya user ki language mein). ` +
        `User ka naam "${name}" hai. ` +
        `User ne kaha: "${userMessage}". ` +
        `Aap abhi ${context} — is baat ka natural, moaddab acknowledgment do. ` +
        `Sirf 1 short sentence. ` +
        `Misaal:\n` +
        `- "Zaroor ${name}, Chrome khol raha hoon..."\n` +
        `- "Ji, abhi check karta hoon..."\n` +
        `- "Bilkul, ek lamha dijiye..."\n` +
        `- "Google par search kar raha hoon..."\n` +
        `Robotic mat bolo. "Processing" ya "Acknowledged" bilkul mat bolo. ` +
        `Sirf acknowledgment do — koi extra explanation nahi.`

      const systemInstruction =
        'Tum ek moaddab professional assistant ho. Sirf ek chota natural acknowledgment do (1 sentence). ' +
        'Koi markdown, koi emoji, koi extra text nahi.'
      const geminiKey = getGeminiKey()
      const openaiKey = getOpenAIKey()
      let ack = ''
      if (getChatProvider() === 'gemini' && geminiKey) {
        ack = await geminiText(
          prompt,
          FAST,
          { systemInstruction },
          10_000,
          '',
          '',
          (model, usage) => recordTaskUsage(taskMetrics, model, {
            inputTokens: usage?.promptTokenCount,
            outputTokens: usage?.candidatesTokenCount,
            totalTokens: usage?.totalTokenCount,
          }),
        )
      } else if (getChatProvider() === 'openai' && openaiKey) {
        const response = await requestOpenAIChat(openaiKey, [
              { role: 'system', content: systemInstruction },
              { role: 'user', content: prompt },
            ])
        recordTaskUsage(taskMetrics, OPENAI_CHAT_MODEL, {
          inputTokens: response.usage?.prompt_tokens,
          outputTokens: response.usage?.completion_tokens,
          totalTokens: response.usage?.total_tokens,
        })
        ack = response.content || ''
      }

      const cleaned = (ack || '').trim().replace(/^["']|["']$/g, '')
      if (cleaned && cleaned.length > 3 && cleaned.length < 200) {
        console.log(`[ChatSession] ✅ ${getChatProvider()} natural ack: "${cleaned}"`)
        return cleaned
      }
    } catch (e: any) {
      console.log(`[ChatSession] Natural ack failed: ${sanitizeApiKeyText(e)}`)
    }

    const fallbacks: Record<string, string> = {
      open_app: `Theek hai ${name}, khol raha hoon...`,
      close_app: `Theek hai ${name}, app band karne ki koshish karta hoon...`,
      list_open_apps: `Theek hai ${name}, open apps check kar raha hoon...`,
      close_all_apps: `Theek hai ${name}, open apps band kar raha hoon...`,
      shutdown_computer: `Computer shutdown se pehle aapki tasdeeq le raha hoon...`,
      get_weather: `${name}, mausam dekh raha hai...`,
      get_news: `Ek second ${name}, news la raha hai...`,
      web_search: `Ruko ${name}, search kar raha hai...`,
      google_search: `Ruko ${name}, Google par search kar raha hai...`,
      set_reminder: `Theek hai ${name}, yaad dila dunga...`,
      system_status: `Ek second ${name}, check kar raha hai...`,
      default: `Theek hai ${name}, dekhta hoon...`,
    }
    return fallbacks[toolName] || fallbacks.default
  }

  // ══════════════════════════════════════════════════════════════════════
  // ✅ SEND
  // ══════════════════════════════════════════════════════════════════════
  async send(
    userMessage: string,
    onAcknowledgment?: (text: string) => void | Promise<void>,
    visionImage?: ChatVisionImage,
    onDesktopTaskProgress?: (progress: DesktopTaskProgress) => void | Promise<void>,
    options: { persistToFirestore?: boolean; userTimestamp?: number } = {},
  ): Promise<ChatReply> {
    const msg = (userMessage || '').trim()
    if (!msg) return { text: '' }
    const userId = this.activeUserId
    if (!userId) return { text: 'Log in before starting a chat.' }
    await Promise.all([this.historyRestore?.promise, this.accountRestorePromise])
    if (this.activeUserId !== userId) return { text: 'Account changed; the chat message was discarded.' }

    const userHistoryMessage = this.appendHistory({
      role: 'user',
      content: msg,
      timestamp: options.userTimestamp ?? nowMillis(),
    })

    const systemPrompt = buildSystemPrompt()
    const conversationContext = this.buildConversationContext(msg)
    if (visionImage) {
      const currentUserTurn = conversationContext[conversationContext.length - 1]
      if (currentUserTurn?.role !== 'user' || !Array.isArray(currentUserTurn.parts)) {
        throw new Error('Could not attach the vision image to the current chat message.')
      }
      currentUserTurn.parts.push(
        { text: 'The attached image is a one-time computer screen frame.' },
        { inlineData: { mimeType: 'image/jpeg', data: visionImage.data } },
      )
    }
    const userName = getUserName() || ''
    const geminiKey = getGeminiKey()
    const openaiKey = getOpenAIKey()
    const chatProvider = getChatProvider()
    const taskMetrics = createChatTaskMetrics(chatProvider ?? 'gemini', msg)

    if (options.persistToFirestore !== false) {
      await this.saveMessageToFirestore(userId, 'user', msg, userHistoryMessage.timestamp)
    }
    if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.' }

    let replyText = ''
    const toolsUsed: string[] = []
    const toolResultCache = new Map<string, string>()
    let ackText = ''

    try {
      if (chatProvider === 'openai' && openaiKey) {
        let ackSent = false
        const result = await runOpenAIChat(
          openaiKey,
          systemPrompt,
          conversationContext,
          msg,
          toolResultCache,
          taskMetrics,
          onDesktopTaskProgress,
          async (toolName) => {
            if (ackSent) return
            ackText = await this.getNaturalAcknowledgment(toolName, userName, msg, taskMetrics)
            await onAcknowledgment?.(ackText)
            ackSent = true
          },
          () => this.activeUserId === userId,
        )
        replyText = result.text
        toolsUsed.push(...result.toolsUsed)
      } else {
      const { GoogleGenAI } = await import('@google/genai')
      if (chatProvider !== 'gemini' || !geminiKey) {
        throw new Error('No Gemini API key is configured.')
      }

      const createGeminiClient = (): InstanceType<typeof GoogleGenAI> => {
        const activeKey = getGeminiKey()
        if (!activeKey) throw new Error('No active Gemini API configuration is configured.')
        return new GoogleGenAI({ apiKey: activeKey })
      }

      const models = [...GEMINI_CHAT_FALLBACK_MODELS]

      const toolConfig = {
        functionCallingConfig: {
          mode: 'AUTO' as const,
        },
      }
      const geminiTools = [...TEXT_CHAT_TOOLS, ...getAgentMouseFunctionDeclarations()]
      const toolsConfig: any[] = [{ functionDeclarations: geminiTools }]
      const toolOptions = toolsConfig.length > 0 ? { tools: toolsConfig, toolConfig } : {}

      const workingContents: any[] = [...conversationContext]

      let response: any = null
      let lastError: any = null

      for (const model of models) {
        try {
          console.log(`[ChatSession] Trying ${model} with ${geminiTools.length} tools`)
          response = await createGeminiClient().models.generateContent({
            model,
            contents: workingContents,
            config: {
              systemInstruction: systemPrompt,
              ...toolOptions,
            } as any,
          })
          recordTaskUsage(taskMetrics, model, {
            inputTokens: response.usageMetadata?.promptTokenCount,
            outputTokens: response.usageMetadata?.candidatesTokenCount,
            totalTokens: response.usageMetadata?.totalTokenCount,
          })
          break
        } catch (e: any) {
          lastError = e
          const errMsg = sanitizeApiKeyText(e, geminiKey)
          console.log(`[ChatSession] ${model} failed: ${errMsg.slice(0, 120)}`)

          if (errMsg.includes('503') || errMsg.includes('UNAVAILABLE')) {
            console.log(`[ChatSession] ⏳ 503 high demand — 3s wait, retry...`)
            await new Promise((r) => setTimeout(r, 3000))
            try {
              response = await createGeminiClient().models.generateContent({
                model,
                contents: workingContents,
                config: {
                  systemInstruction: systemPrompt,
                  ...toolOptions,
                } as any,
              })
              recordTaskUsage(taskMetrics, model, {
                inputTokens: response.usageMetadata?.promptTokenCount,
                outputTokens: response.usageMetadata?.candidatesTokenCount,
                totalTokens: response.usageMetadata?.totalTokenCount,
              })
              console.log(`[ChatSession] ✅ Retry successful (${model})`)
              break
            } catch (retryErr: any) {
              console.log(`[ChatSession] ${model} retry failed — next model`)
              continue
            }
          }

          if (
            errMsg.includes('429') ||
            errMsg.includes('RESOURCE_EXHAUSTED') ||
            errMsg.includes('404') ||
            errMsg.includes('NOT_FOUND')
          ) {
            continue
          }
          continue
        }
      }

      if (!response) throw lastError || new Error('All models failed')

      const MAX_TOOL_ROUNDS = taskMetrics.maxRounds
      let rounds = 1
      let ackSent = false

      while (rounds <= MAX_TOOL_ROUNDS) {
        if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }

        const candidate = response.candidates?.[0]
        const modelParts: any[] = candidate?.content?.parts || []

        const functionCallParts: any[] = []
        for (const part of modelParts) {
          if (part.functionCall) functionCallParts.push(part)
        }

        console.log(`[ChatSession] Round ${rounds}: ${functionCallParts.length} function calls`)
        if (rounds === 1 && functionCallParts.length > 0 && !ackSent) {
          const toolName = functionCallParts[0]?.functionCall?.name || ''
          const naturalAck = await this.getNaturalAcknowledgment(toolName, userName, msg, taskMetrics)
          ackText = naturalAck
          console.log(`[ChatSession] 🔊 Natural ack: "${naturalAck}"`)
          await onAcknowledgment?.(naturalAck)
          ackSent = true
        }

        if (functionCallParts.length === 0) {
          replyText = (response.text || '').trim()
          break
        }
        if (rounds >= MAX_TOOL_ROUNDS) {
          replyText = `Stopped after ${MAX_TOOL_ROUNDS} model rounds to avoid excessive calls. The task is incomplete.`
          break
        }

        const functionResponses: any[] = []
        for (const part of functionCallParts) {
          if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
          const call = part.functionCall
          const toolName = call.name
          const args = call.args || {}
          if (!toolsUsed.includes(toolName)) toolsUsed.push(toolName)
          taskMetrics.toolCalls++
          console.log(`[ChatSession] Executing tool: ${toolName}`)
          const cacheKey = getToolCallCacheKey(toolName, args)
          const cacheResult = shouldCacheToolResult(toolName)
          let result = cacheResult ? toolResultCache.get(cacheKey) : undefined
          if (result === undefined) {
            result = await executeToolWithProgress(toolName, args, msg, onDesktopTaskProgress)
            if (cacheResult) toolResultCache.set(cacheKey, result)
          } else {
            console.warn(`[ChatSession] Skipping duplicate tool call: ${toolName}`)
          }
          functionResponses.push({
            functionResponse: { name: toolName, response: { result } },
          })
        }

        workingContents.push({ role: 'model', parts: modelParts })
        workingContents.push({ role: 'user', parts: functionResponses })

        let followUpSuccess = false
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            response = await createGeminiClient().models.generateContent({
              model: models[0],
              contents: workingContents,
              config: {
                systemInstruction: systemPrompt,
                ...toolOptions,
              } as any,
            })
            recordTaskUsage(taskMetrics, models[0], {
              inputTokens: response.usageMetadata?.promptTokenCount,
              outputTokens: response.usageMetadata?.candidatesTokenCount,
              totalTokens: response.usageMetadata?.totalTokenCount,
            })
            rounds++
            followUpSuccess = true
            break
          } catch (e: any) {
            const errMsg = String(e?.message || e)
            console.error(`[ChatSession] Round ${rounds} follow-up failed (attempt ${attempt + 1}):`, sanitizeApiKeyText(errMsg).slice(0, 120))

            if (errMsg.includes('503') || errMsg.includes('UNAVAILABLE')) {
              if (attempt < 2) {
                console.log(`[ChatSession] ⏳ 503 — waiting ${(attempt + 1) * 3}s before retry...`)
                await new Promise((r) => setTimeout(r, (attempt + 1) * 3000))
                continue
              }
            }
            if (attempt === 2) throw e
          }
        }
        if (!followUpSuccess) {
          throw new Error('Follow-up call failed after 3 attempts')
        }
      }

      if (!replyText) replyText = (response?.text || '').trim()

      if (ackSent && ackText && replyText) {
        const ackNorm = ackText.toLowerCase().trim()
        const finalNorm = replyText.toLowerCase().trim()
        if (ackNorm === finalNorm) {
          replyText = ackText
        }
      }
      }
    } catch (e: any) {
      const message = sanitizeApiKeyText(e)
      console.error('[ChatSession] Chat request failed:', message)
      logChatTaskMetrics(taskMetrics)
      return { text: `Error: ${message}`, toolsUsed }
    }

    if (!replyText) replyText = chatProvider === 'gemini' ? 'No reply from Gemini.' : 'No reply from OpenAI.'
    if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }

    const assistantHistoryMessage = this.appendHistory({
      role: 'assistant',
      content: replyText,
      timestamp: nowMillis(),
    })

    if (options.persistToFirestore !== false) {
      await this.saveMessageToFirestore(userId, 'assistant', replyText, assistantHistoryMessage.timestamp)
    }

    const memorySaved = isSimpleLaunchAndTypeTask(msg)
      ? false
      : await this.tryExtractMemory(userId, msg, replyText, taskMetrics)
    logChatTaskMetrics(taskMetrics)
    if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
    this.notifyTaskCompletion(toolsUsed)
    return {
      text: replyText,
      memorySaved,
      toolsUsed,
      messageTimestamp: assistantHistoryMessage.timestamp,
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // ✅ SEND STREAM
  // ══════════════════════════════════════════════════════════════════════
  async sendStream(
    userMessage: string,
    onChunk: (text: string, done: boolean) => void,
    onDesktopTaskProgress?: (progress: DesktopTaskProgress) => void | Promise<void>,
  ): Promise<ChatReply> {
    const msg = (userMessage || '').trim()
    if (!msg) return { text: '' }
    const userId = this.activeUserId
    if (!userId) return { text: 'Log in before starting a chat.' }
    await Promise.all([this.historyRestore?.promise, this.accountRestorePromise])
    if (this.activeUserId !== userId) return { text: 'Account changed; the chat message was discarded.' }

    const userHistoryMessage = this.appendHistory({
      role: 'user',
      content: msg,
      timestamp: nowMillis(),
    })

    const systemPrompt = buildSystemPrompt()
    const conversationContext = this.buildConversationContext(msg)
    const geminiKey = getGeminiKey()
    const openaiKey = getOpenAIKey()
    const chatProvider = getChatProvider()
    const taskMetrics = createChatTaskMetrics(chatProvider ?? 'gemini', msg)

    await this.saveMessageToFirestore(userId, 'user', msg, userHistoryMessage.timestamp)
    if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.' }

    let fullReply = ''
    const toolsUsed: string[] = []
    const toolResultCache = new Map<string, string>()

    try {
      if (chatProvider === 'openai' && openaiKey) {
        const result = await runOpenAIChat(
          openaiKey,
          systemPrompt,
          conversationContext,
          msg,
          toolResultCache,
          taskMetrics,
          onDesktopTaskProgress,
          undefined,
          () => this.activeUserId === userId,
        )
        toolsUsed.push(...result.toolsUsed)
        fullReply = result.text
        if (fullReply) {
          for (const word of fullReply.split(/(\s+)/)) {
            if (this.activeUserId !== userId) {
              return { text: 'Account changed; the chat response was discarded.', toolsUsed }
            }
            onChunk(word, false)
            await new Promise((resolve) => setTimeout(resolve, 30))
          }
        }
        onChunk('', true)
      } else {
      const { GoogleGenAI } = await import('@google/genai')
      if (chatProvider !== 'gemini' || !geminiKey) throw new Error('No active Gemini or OpenAI API key is configured.')

      const createGeminiClient = (): InstanceType<typeof GoogleGenAI> => {
        const activeKey = getGeminiKey()
        if (!activeKey) throw new Error('No active Gemini API configuration is configured.')
        return new GoogleGenAI({ apiKey: activeKey })
      }

      const models = [...GEMINI_CHAT_FALLBACK_MODELS]

      const geminiTools = [...TEXT_CHAT_TOOLS, ...getAgentMouseFunctionDeclarations()]
      const toolsConfig: any[] = [{ functionDeclarations: geminiTools }]

      const toolConfig = {
        functionCallingConfig: { mode: 'AUTO' as const },
      }

      const workingContents: any[] = [...conversationContext]
      let model: string = models[0]

      let response: any = null
      let lastError: any = null

      for (const m of models) {
        try {
          console.log(`[ChatSession-Stream] Trying ${m}`)
          response = await createGeminiClient().models.generateContent({
            model: m,
            contents: workingContents,
            config: {
              systemInstruction: systemPrompt,
              tools: toolsConfig,
              toolConfig,
            } as any,
          })
          recordTaskUsage(taskMetrics, m, {
            inputTokens: response.usageMetadata?.promptTokenCount,
            outputTokens: response.usageMetadata?.candidatesTokenCount,
            totalTokens: response.usageMetadata?.totalTokenCount,
          })
          model = m
          break
        } catch (e: any) {
          lastError = e
          continue
        }
      }

      if (!response) throw lastError || new Error('All models failed')

      const MAX_TOOL_ROUNDS = taskMetrics.maxRounds
      let rounds = 1

      while (rounds <= MAX_TOOL_ROUNDS) {
        if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }

        const candidate = response.candidates?.[0]
        const modelParts: any[] = candidate?.content?.parts || []

        const functionCallParts: any[] = []
        for (const part of modelParts) {
          if (part.functionCall) functionCallParts.push(part)
        }

        console.log(`[ChatSession-Stream] Round ${rounds}: ${functionCallParts.length} function calls`)

        if (functionCallParts.length === 0) {
          const finalText = (response.text || '').trim()
          if (finalText) {
            const words = finalText.split(/(\s+)/)
            for (const w of words) {
              if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
              fullReply += w
              onChunk(w, false)
              await new Promise((r) => setTimeout(r, 30))
            }
            onChunk('', true)
          }
          break
        }
        if (rounds >= MAX_TOOL_ROUNDS) {
          fullReply = `Stopped after ${MAX_TOOL_ROUNDS} model rounds to avoid excessive calls. The task is incomplete.`
          onChunk(fullReply, false)
          onChunk('', true)
          break
        }

        const functionResponses: any[] = []
        let duplicateToolResult: string | null = null
        for (const part of functionCallParts) {
          if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
          const call = part.functionCall
          const toolName = call.name
          const args = call.args || {}
          if (!toolsUsed.includes(toolName)) toolsUsed.push(toolName)
          taskMetrics.toolCalls++
          console.log(`[ChatSession-Stream] Executing: ${toolName}`)
          const cacheKey = getToolCallCacheKey(toolName, args)
          const cacheResult = shouldCacheToolResult(toolName)
          let result = cacheResult ? toolResultCache.get(cacheKey) : undefined
          if (result === undefined) {
            result = await executeToolWithProgress(toolName, args, msg, onDesktopTaskProgress)
            if (cacheResult) toolResultCache.set(cacheKey, result)
          } else {
            console.warn(`[ChatSession-Stream] Skipping duplicate tool call: ${toolName}`)
            duplicateToolResult = result
          }
          functionResponses.push({
            functionResponse: { name: toolName, response: { result } },
          })
        }

        if (duplicateToolResult !== null) {
          fullReply = duplicateToolResult
          onChunk(fullReply, false)
          onChunk('', true)
          break
        }

        workingContents.push({ role: 'model', parts: modelParts })
        workingContents.push({ role: 'user', parts: functionResponses })

        try {
          response = await createGeminiClient().models.generateContent({
            model,
            contents: workingContents,
            config: {
              systemInstruction: systemPrompt,
              tools: toolsConfig,
              toolConfig,
            } as any,
          })
          recordTaskUsage(taskMetrics, model, {
            inputTokens: response.usageMetadata?.promptTokenCount,
            outputTokens: response.usageMetadata?.candidatesTokenCount,
            totalTokens: response.usageMetadata?.totalTokenCount,
          })
          rounds++
        } catch (e: any) {
          console.error(`[ChatSession-Stream] Round ${rounds} follow-up failed:`, sanitizeApiKeyText(e, geminiKey))
          throw e
        }
      }

      if (!fullReply) fullReply = 'No reply from Gemini.'
      }

    } catch (e: any) {
      console.error('[ChatSession-Stream] Chat request failed:', e)
      return {
        text: `Error: ${sanitizeApiKeyText(e)}`,
        toolsUsed,
      }
    } finally {
      logChatTaskMetrics(taskMetrics)
    }

    if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
    if (!fullReply) fullReply = chatProvider === 'gemini' ? 'No reply from Gemini.' : 'No reply from OpenAI.'
    const assistantHistoryMessage = this.appendHistory({
      role: 'assistant',
      content: fullReply,
      timestamp: nowMillis(),
    })

    await this.saveMessageToFirestore(userId, 'assistant', fullReply, assistantHistoryMessage.timestamp)

    if (this.activeUserId === userId) this.notifyTaskCompletion(toolsUsed)
    return { text: fullReply, toolsUsed }
  }

  private notifyTaskCompletion(toolNames: string[]): void {
    void notifyDesktopTask(toolNames).catch((error: unknown) => {
      console.error('[Push] Could not send desktop task notification:', error)
    })
  }

  // ── Build conversation context ──────────────────────────────────────────
  private buildConversationContext(currentMessage: string): any[] {
    const contents: any[] = []
    for (const m of historyForCurrentRequest(this.history, currentMessage)) {
      contents.push({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: m.content }],
      })
    }
    return contents
  }

  // ✅ BRAIN: AI se memory extract karna + Firestore Sync
  private async tryExtractMemory(
    userId: string,
    userMsg: string,
    assistantReply: string,
    taskMetrics: ChatTaskMetrics,
  ): Promise<boolean> {
    try {
      if (userMsg.trim().length < 5) return false

      console.log('[Brain] 🧠 Extracting memory from conversation...')

      const memoryPrompt =
        `Tum ek AI ho jo user ki baaton se facts nikaal kar save karta hai. ` +
        `User ne kaha: "${userMsg}"\n` +
        `Assistant ne jawab diya: "${assistantReply}"\n\n` +
        `In dono baaton ko parh kar sirf woh facts (baatein) nikaalo jo user ke baare mein hain. ` +
        `Facts ko in categories mein daalo (agar mehfooz karne ke qabil hain):\n` +
        `- identity: (Naam, age, shehar, kaam, language)\n` +
        `- preferences: (Pasand, napasand - e.g. "mujhe chai pasand hai")\n` +
        `- projects: (Kaam ya projects jo user kar raha hai)\n` +
        `- relationships: (Dost, family members ke naam)\n` +
        `- wishes: (Khwahishaat, future plans)\n` +
        `- notes: (Koi bhi aam baat jo yaad rakhni chahiye)\n\n` +
        `Sirf JSON format mein jawab do, koi markdown ya extra text nahi. ` +
        `Format yeh hona chahiye:\n` +
        `{\n` +
        `  "identity": { "name": "Ali" },\n` +
        `  "preferences": { "favorite_drink": "chai" },\n` +
        `  "notes": { "today_weather": "Lahore mein 30 degree hai" }\n` +
        `}\n` +
        `Agar koi fact nahi mila to empty object {} return karo.`

      const openaiKey = getOpenAIKey()
      let extractedJson: unknown
      if (getChatProvider() === 'openai' && openaiKey) {
        const response = await requestOpenAIChat(openaiKey, [
            {
              role: 'system',
              content: 'Tum ek aisa AI ho jo sirf valid JSON return karta hai. Koi markdown ya text nahi.',
            },
            { role: 'user', content: memoryPrompt },
          ], { jsonMode: true })
        recordTaskUsage(taskMetrics, OPENAI_CHAT_MODEL, {
          inputTokens: response.usage?.prompt_tokens,
          outputTokens: response.usage?.completion_tokens,
          totalTokens: response.usage?.total_tokens,
        })
        extractedJson = JSON.parse(response.content || '{}') as unknown
      } else {
        extractedJson = await geminiJson(
            memoryPrompt,
            FAST,
            {
              systemInstruction: 'Tum ek aisa AI ho jo sirf valid JSON return karta hai. Koi markdown ya text nahi.',
            },
            10_000,
            '',
            null,
            (model, usage) => recordTaskUsage(taskMetrics, model, {
              inputTokens: usage?.promptTokenCount,
              outputTokens: usage?.candidatesTokenCount,
              totalTokens: usage?.totalTokenCount,
            }),
          )
      }

      if (!isRecord(extractedJson)) return false

      const hasFacts = Object.keys(extractedJson).some(
        (category) => isRecord(extractedJson[category]) && Object.keys(extractedJson[category]).length > 0
      )

      if (hasFacts) {
        if (this.activeUserId !== userId) return false
        console.log(`[Brain] ✅ Saving facts to memory:`, extractedJson)
        
        // 1. Local memory update karein
        updateMemory(extractedJson)

        // 2. ✅ Firestore mein bhi save karein taake Mobile App parh sake
        try {
          const fullMemory = loadMemoryForSync()
          await setDoc(doc(db, 'brains', userId), {
            memory: fullMemory,
            updatedAt: nowMillis()
          }, { merge: true })
          console.log('[Brain] ✅ Synced to Firestore')
        } catch (syncErr) {
          console.error('[Brain] Firestore sync failed:', syncErr)
        }

        return true
      }

      return false
    } catch (e) {
      console.error('[Brain] ❌ Memory extraction failed:', e)
      return false
    }
  }
}

export const chatSession = new ChatSession()