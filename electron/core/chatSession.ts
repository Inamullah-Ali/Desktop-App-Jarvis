import { nowMillis, toFirestoreTimestamp, toMillis } from '../../lib/date'
import { geminiJson, geminiText, FAST } from './gemini'
import { buildSystemPrompt } from './promptBuilder'
import {
  updateMemory,
  loadChatHistory,
  saveChatHistory,
  appendChatMessage,
  loadMemoryForSync,
  mergeStoredChatHistory,
  type StoredChatMessage,
} from '../memory/memoryManager'
import { TEXT_CHAT_TOOLS, executeTool } from '../actions'
import { getGeminiKey, getUserName } from './configManager'
import { createHash } from 'node:crypto'
import { collection, doc, setDoc, getDocs, query, where, writeBatch } from 'firebase/firestore'
import { db } from './firebase'
import { notifyDesktopTask } from './pushNotifications'
import { keepJarvisMinimizedForMedia } from './windowState'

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
  source: 'screen' | 'camera'
  data: string
}

export interface DesktopTaskProgress {
  status: 'running' | 'step'
  toolName: string
  message: string
}

const DESKTOP_ACTION_TOOLS = new Set([
  'open_app',
  'close_app',
  'close_all_apps',
  'open_file',
  'create_document',
  'send_whatsapp_app_message',
  'set_volume',
  'set_brightness',
  'toggle_dark_mode',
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
  if (toolName === 'send_whatsapp_app_message') return 'Sending WhatsApp message'
  if (toolName === 'file_controller' && typeof args.action === 'string') {
    return `File task: ${args.action.replace(/_/g, ' ')}`
  }
  return `Running ${toolName.replace(/_/g, ' ')}`
}

function shouldKeepMinimizedForMedia(toolName: string, args: Record<string, unknown>): boolean {
  if (toolName === 'youtube_search') return args.playVideo === true
  if (toolName !== 'open_file' && toolName !== 'open_app') return false

  const filePath = typeof args.path === 'string'
    ? args.path
    : typeof args.app_name === 'string' ? args.app_name : ''
  return /\.(?:mp4|m4v|mov|avi|mkv|webm|wmv|mpg|mpeg|mp3|wav|flac|aac|ogg|jpg|jpeg|png|gif|bmp|webp|tif|tiff)$/i
    .test(filePath.trim())
}

export async function executeToolWithProgress(
  toolName: string,
  args: Record<string, unknown>,
  userMessage: string,
  onDesktopTaskProgress?: (progress: DesktopTaskProgress) => void | Promise<void>,
): Promise<string> {
  if (!isDesktopAction(toolName, args)) return executeTool(toolName, args, userMessage)

  await onDesktopTaskProgress?.({
    status: 'running',
    toolName,
    message: getDesktopActionLabel(toolName, args),
  })
  const result = await executeTool(toolName, args, userMessage)
  if (shouldKeepMinimizedForMedia(toolName, args)
    && !/could not|failed|not found|nahi mili|nahi ho saki/i.test(result)) {
    keepJarvisMinimizedForMedia()
  }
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
  ): Promise<string> {
    const name = userName || 'Ali'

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

      const ack = await geminiText(
        prompt,
        FAST,
        {
          systemInstruction:
            'Tum ek moaddab professional assistant ho. Sirf ek chota natural acknowledgment do (1 sentence). ' +
            'Koi markdown, koi emoji, koi extra text nahi.',
        },
        10_000,
      )

      const cleaned = (ack || '').trim().replace(/^["']|["']$/g, '')
      if (cleaned && cleaned.length > 3 && cleaned.length < 200) {
        console.log(`[ChatSession] ✅ Gemini natural ack: "${cleaned}"`)
        return cleaned
      }
    } catch (e: any) {
      console.log(`[ChatSession] Natural ack failed: ${e?.message || String(e)}`)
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
    const conversationContext = this.buildConversationContext()
    if (visionImage) {
      const currentUserTurn = conversationContext[conversationContext.length - 1]
      if (currentUserTurn?.role !== 'user' || !Array.isArray(currentUserTurn.parts)) {
        throw new Error('Could not attach the vision image to the current chat message.')
      }
      currentUserTurn.parts.push(
        { text: `The attached image is a one-time ${visionImage.source === 'screen' ? 'computer screen' : 'camera'} frame.` },
        { inlineData: { mimeType: 'image/jpeg', data: visionImage.data } },
      )
    }
    const userName = getUserName() || ''
    const key = getGeminiKey()

    if (options.persistToFirestore !== false) {
      await this.saveMessageToFirestore(userId, 'user', msg, userHistoryMessage.timestamp)
    }
    if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.' }

    let replyText = ''
    const toolsUsed: string[] = []
    const toolResultCache = new Map<string, string>()
    let ackText = ''

    try {
      const { GoogleGenAI } = await import('@google/genai')
      if (!key) throw new Error('No Gemini API key')

      const client = new GoogleGenAI({ apiKey: key })

      const models = [
        'gemini-3.8-flash',
        'gemini-3.1-pro-preview',
        'gemini-3.6-flash',
        'gemini-3.5-flash-lite',
        'gemini-3.1-flash-lite',
        'gemini-3.5-flash',
        'gemini-2.5-flash',
      ]

      const toolsConfig: any[] = [
        { functionDeclarations: TEXT_CHAT_TOOLS },
      ]

      const toolConfig = {
        functionCallingConfig: {
          mode: 'AUTO' as const,
        },
      }

      const workingContents: any[] = [...conversationContext]

      let response: any = null
      let lastError: any = null

      for (const model of models) {
        try {
          console.log(
            `[ChatSession] Trying ${model} with ${TEXT_CHAT_TOOLS.length} tools`,
          )
          response = await client.models.generateContent({
            model,
            contents: workingContents,
            config: {
              systemInstruction: systemPrompt,
              tools: toolsConfig,
              toolConfig,
            } as any,
          })
          break
        } catch (e: any) {
          lastError = e
          const errMsg = String(e?.message || e)
          console.log(`[ChatSession] ${model} failed: ${errMsg.slice(0, 120)}`)

          if (errMsg.includes('503') || errMsg.includes('UNAVAILABLE')) {
            console.log(`[ChatSession] ⏳ 503 high demand — 3s wait, retry...`)
            await new Promise((r) => setTimeout(r, 3000))
            try {
              response = await client.models.generateContent({
                model,
                contents: workingContents,
                config: {
                  systemInstruction: systemPrompt,
                  tools: toolsConfig,
                  toolConfig,
                } as any,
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

      const MAX_TOOL_ROUNDS = 5
      let rounds = 0
      let ackSent = false

      while (rounds < MAX_TOOL_ROUNDS) {
        if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
        rounds++

        const candidate = response.candidates?.[0]
        const modelParts: any[] = candidate?.content?.parts || []

        const functionCallParts: any[] = []
        for (const part of modelParts) {
          if (part.functionCall) functionCallParts.push(part)
        }

        console.log(`[ChatSession] Round ${rounds}: ${functionCallParts.length} function calls`)

        if (rounds === 1 && functionCallParts.length > 0 && !ackSent) {
          const toolName = functionCallParts[0]?.functionCall?.name || ''
          const naturalAck = await this.getNaturalAcknowledgment(toolName, userName, msg)
          ackText = naturalAck
          console.log(`[ChatSession] 🔊 Natural ack: "${naturalAck}"`)
          await onAcknowledgment?.(naturalAck)
          ackSent = true
        }

        if (functionCallParts.length === 0) {
          replyText = (response.text || '').trim()
          break
        }

        const functionResponses: any[] = []
        for (const part of functionCallParts) {
          if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
          const call = part.functionCall
          const toolName = call.name
          const args = call.args || {}
          if (!toolsUsed.includes(toolName)) toolsUsed.push(toolName)
          console.log(`[ChatSession] Executing tool: ${toolName}`)
          const cacheKey = getToolCallCacheKey(toolName, args)
          let result = toolResultCache.get(cacheKey)
          if (result === undefined) {
            result = await executeToolWithProgress(toolName, args, msg, onDesktopTaskProgress)
            toolResultCache.set(cacheKey, result)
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
            response = await client.models.generateContent({
              model: models[0],
              contents: workingContents,
              config: {
                systemInstruction: systemPrompt,
                tools: toolsConfig,
                toolConfig,
              } as any,
            })
            followUpSuccess = true
            break
          } catch (e: any) {
            const errMsg = String(e?.message || e)
            console.error(`[ChatSession] Round ${rounds} follow-up failed (attempt ${attempt + 1}):`, errMsg.slice(0, 120))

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
    } catch (e: any) {
      console.error('[ChatSession] Gemini call failed:', e)
      return { text: `Error: ${e?.message || String(e)}`, toolsUsed }
    }

    if (!replyText) replyText = 'No reply from Gemini.'
    if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }

    const assistantHistoryMessage = this.appendHistory({
      role: 'assistant',
      content: replyText,
      timestamp: nowMillis(),
    })

    if (options.persistToFirestore !== false) {
      await this.saveMessageToFirestore(userId, 'assistant', replyText, assistantHistoryMessage.timestamp)
    }

    const memorySaved = await this.tryExtractMemory(userId, msg, replyText)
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
    const conversationContext = this.buildConversationContext()
    const key = getGeminiKey()

    await this.saveMessageToFirestore(userId, 'user', msg, userHistoryMessage.timestamp)
    if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.' }

    let fullReply = ''
    const toolsUsed: string[] = []
    const toolResultCache = new Map<string, string>()

    try {
      const { GoogleGenAI } = await import('@google/genai')
      if (!key) throw new Error('No Gemini API key')

      const client = new GoogleGenAI({ apiKey: key })

      const models = [
        'gemini-3.8-flash',
        'gemini-3.1-pro-preview',
        'gemini-3.6-flash',
        'gemini-3.5-flash-lite',
        'gemini-3.1-flash-lite',
        'gemini-3.5-flash',
        'gemini-2.5-flash',
      ]

      const toolsConfig: any[] = [
        { functionDeclarations: TEXT_CHAT_TOOLS },
      ]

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
          response = await client.models.generateContent({
            model: m,
            contents: workingContents,
            config: {
              systemInstruction: systemPrompt,
              tools: toolsConfig,
              toolConfig,
            } as any,
          })
          model = m
          break
        } catch (e: any) {
          lastError = e
          continue
        }
      }

      if (!response) throw lastError || new Error('All models failed')

      const MAX_TOOL_ROUNDS = 5
      let rounds = 0

      while (rounds < MAX_TOOL_ROUNDS) {
        if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
        rounds++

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

        const functionResponses: any[] = []
        let duplicateToolResult: string | null = null
        for (const part of functionCallParts) {
          if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
          const call = part.functionCall
          const toolName = call.name
          const args = call.args || {}
          if (!toolsUsed.includes(toolName)) toolsUsed.push(toolName)
          console.log(`[ChatSession-Stream] Executing: ${toolName}`)
          const cacheKey = getToolCallCacheKey(toolName, args)
          let result = toolResultCache.get(cacheKey)
          if (result === undefined) {
            result = await executeToolWithProgress(toolName, args, msg, onDesktopTaskProgress)
            toolResultCache.set(cacheKey, result)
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
          response = await client.models.generateContent({
            model,
            contents: workingContents,
            config: {
              systemInstruction: systemPrompt,
              tools: toolsConfig,
              toolConfig,
            } as any,
          })
        } catch (e: any) {
          console.error(`[ChatSession-Stream] Round ${rounds} follow-up failed:`, e)
          throw e
        }
      }

      if (!fullReply) fullReply = 'No reply from Gemini.'

    } catch (e: any) {
      console.error('[ChatSession-Stream] Error:', e)
      return {
        text: `Error: ${e?.message || String(e)}`,
        toolsUsed,
      }
    }

    if (this.activeUserId !== userId) return { text: 'Account changed; the chat response was discarded.', toolsUsed }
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
  private buildConversationContext(): any[] {
    const contents: any[] = []
    for (const m of this.history) {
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

      const extractedJson = await geminiJson(
        memoryPrompt,
        FAST,
        {
          systemInstruction: 'Tum ek aisa AI ho jo sirf valid JSON return karta hai. Koi markdown ya text nahi.',
        },
        10_000
      )

      if (!extractedJson || typeof extractedJson !== 'object') {
        return false
      }

      const hasFacts = Object.keys(extractedJson).some(
        (cat) => extractedJson[cat] && Object.keys(extractedJson[cat]).length > 0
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