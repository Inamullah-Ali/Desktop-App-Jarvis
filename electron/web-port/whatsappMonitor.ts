import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import type {
  WhatsAppMonitorState,
  WhatsAppNotification,
  WhatsAppNotificationAction
} from '../../src/shared/whatsapp'
import type { WhatsAppMessage, WhatsAppClientManager, WhatsAppRecipient } from './whatsappClient'

const STATE_FILE = 'whatsapp-monitor.bin'
const MAX_PROCESSED_MESSAGES = 3000
const MAX_PENDING_NOTIFICATIONS = 100
const MAX_MESSAGE_LENGTH = 20_000
const MAX_OUTGOING_MESSAGE_LENGTH = 4000
const CONTACT_SEND_INTERVAL_MS = 10_000

export type WhatsAppAnalysisInput = {
  sender: string
  chatName: string
  message: string
}

export type WhatsAppAnalysis = {
  isImportant: boolean
  needsReply: boolean
  isSpam: boolean
  draftReply: string
  skip?: boolean
}

type MonitorStorage = {
  enabled: boolean
  monitorGroups?: boolean
  monitorChannels?: boolean
  processedMessageIds: string[]
  notifications: WhatsAppNotification[]
  lastSentByContact: Record<string, number>
}

type MonitorDependencies = {
  getUserId: () => Promise<string>
  getClient: () => WhatsAppClientManager | null
  isConnected: () => boolean
  analyze: (message: WhatsAppAnalysisInput) => Promise<WhatsAppAnalysis>
  onState: (state: WhatsAppMonitorState) => void
}

async function scopedStateFile(userId: string): Promise<string> {
  const safeUserId = /^[a-z0-9_-]{1,128}$/i.test(userId) ? userId : 'local'
  const directory = join(app.getPath('userData'), 'accounts', safeUserId)
  await mkdir(directory, { recursive: true })
  return join(directory, STATE_FILE)
}

const EMPTY_STORAGE: MonitorStorage = {
  enabled: false,
  monitorGroups: false,
  monitorChannels: false,
  processedMessageIds: [],
  notifications: [],
  lastSentByContact: {}
}

export class WhatsAppMonitor {
  private readonly dependencies: MonitorDependencies
  private storage: MonitorStorage = { ...EMPTY_STORAGE }
  private processedIds = new Set<string>()
  private unreadMessageIds = new Set<string>()
  private inFlightIds = new Set<string>()
  private activeActions = new Set<string>()
  private autoAnalyzing = new Set<string>()
  private sendingContacts = new Set<string>()
  private sendingChats = new Set<string>()
  private locallySentMessageIds = new Set<string>()
  private outgoingMessageTimestampsByChat = new Map<string, number>()
  private unreadBackfillRunning = false
  private unreadBackfillRequested = false
  private unreadStateReady = false
  private creditOptimizationEnabled = false
  private loaded = false
  private connected = false
  private error: string | undefined
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(dependencies: MonitorDependencies) {
    this.dependencies = dependencies
  }

  async start(): Promise<void> {
    try {
      await this.load()
    } catch (error) {
      this.error = errorMessage(error)
    }
    await this.publish()
  }

  async getState(): Promise<WhatsAppMonitorState> {
    await this.load()
    return this.snapshot()
  }

  setCreditOptimizationEnabled(enabled: boolean): void {
    this.creditOptimizationEnabled = enabled
  }

  async setConnected(connected: boolean): Promise<void> {
    this.connected = connected
    this.unreadStateReady = false
    await this.publish()
    if (connected) await this.removeAnsweredNotifications()
    if (connected && this.storage.enabled) {
      await this.refreshUnreadMessages()
    }
  }

  async refreshUnreadMessages(): Promise<void> {
    await this.load()
    if (!this.connected || !this.storage.enabled) return
    if (this.unreadBackfillRunning) {
      this.unreadBackfillRequested = true
      return
    }
    await this.backfillUnreadMessages()
    await this.publish()
    await this.analyzePendingUnknownNotifications()
  }

  async sendResolvedMessage(
    recipient: WhatsAppRecipient,
    message: string,
    signal?: AbortSignal
  ): Promise<{ recipient: string }> {
    if (signal?.aborted) throw new Error('Task stopped before sending the WhatsApp message.')
    if (
      !recipient ||
      typeof recipient.chatId !== 'string' ||
      typeof recipient.senderId !== 'string' ||
      typeof recipient.name !== 'string' ||
      typeof recipient.number !== 'string'
    ) {
      throw new Error('Choose a valid WhatsApp recipient before sending.')
    }
    if (
      typeof message !== 'string' ||
      !message.trim() ||
      message.length > MAX_OUTGOING_MESSAGE_LENGTH
    ) {
      throw new Error(
        `The WhatsApp message must be between 1 and ${MAX_OUTGOING_MESSAGE_LENGTH} characters.`
      )
    }
    if (!this.dependencies.isConnected()) {
      throw new Error('Jarvis WhatsApp is not connected.')
    }

    await this.load()
    if (signal?.aborted) throw new Error('Task stopped before sending the WhatsApp message.')
    await this.sendRateLimited(recipient.senderId, recipient.chatId, message.trim(), signal)
    this.error = undefined
    await this.publish()
    return { recipient: `${recipient.name} (${recipient.number})` }
  }

  async setEnabled(enabled: boolean): Promise<WhatsAppMonitorState> {
    if (typeof enabled !== 'boolean') {
      throw new Error('Choose whether WhatsApp message monitoring is enabled.')
    }
    await this.load()
    if (enabled && !this.dependencies.isConnected()) {
      throw new Error('Connect WhatsApp before enabling its message monitor.')
    }
    if (enabled && !safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure WhatsApp monitor storage is unavailable on this system.')
    }
    this.storage.enabled = enabled
    this.error = undefined
    await this.persist()
    await this.publish()
    if (enabled && this.connected) {
      await this.refreshUnreadMessages()
    }
    return this.snapshot()
  }

  async setCategoryEnabled(
    category: 'groups' | 'channels',
    enabled: boolean
  ): Promise<WhatsAppMonitorState> {
    if ((category !== 'groups' && category !== 'channels') || typeof enabled !== 'boolean') {
      throw new Error('Choose a valid WhatsApp chat category and monitoring setting.')
    }
    await this.load()
    if (enabled && (!this.dependencies.isConnected() || !this.storage.enabled)) {
      throw new Error('Connect WhatsApp and enable its message monitor first.')
    }
    if (category === 'groups') this.storage.monitorGroups = enabled
    else this.storage.monitorChannels = enabled
    await this.persist()
    await this.publish()
    return this.snapshot()
  }

  async handleMessage(message: WhatsAppMessage): Promise<void> {
    if (
      !this.connected ||
      !this.storage.enabled ||
      message.fromMe ||
      message.isStatus ||
      message.broadcast ||
      message.from === 'status@broadcast'
    ) {
      return
    }
    const messageId = message.id?._serialized
    if (!messageId || this.processedIds.has(messageId) || this.inFlightIds.has(messageId)) {
      return
    }

    this.inFlightIds.add(messageId)
    try {
      await this.load()
      if (!this.connected || !this.storage.enabled || this.processedIds.has(messageId)) return
      this.unreadMessageIds.add(messageId)

      const sourceId = message.from.toLowerCase()
      const isGroup = sourceId.endsWith('@g.us')
      const isChannel = sourceId.endsWith('@newsletter')
      if (
        (isGroup && !this.storage.monitorGroups) ||
        (isChannel && !this.storage.monitorChannels)
      ) {
        return
      }

      const body = message.body.trim().slice(0, MAX_MESSAGE_LENGTH)
      if (!body) {
        await this.markProcessed(messageId)
        return
      }

      let contact: Awaited<ReturnType<WhatsAppMessage['getContact']>> | null = null
      let chat: Awaited<ReturnType<WhatsAppMessage['getChat']>> | null = null
      try {
        contact = await message.getContact()
      } catch {
        contact = null
      }
      try {
        chat = await message.getChat()
      } catch {
        chat = null
      }
      if (chat?.lastMessage?.fromMe && chat.lastMessage.timestamp > message.timestamp) {
        await this.markProcessed(messageId)
        return
      }
      const senderId = message.author || message.from
      const sender =
        contact?.name || contact?.pushname || contact?.number || senderId || 'Unknown contact'
      const chatName = chat?.name || sender
      if (contact?.isBlocked) {
        await this.markProcessed(messageId)
        return
      }



      const notification: WhatsAppNotification = {
        id: randomUUID(),
        messageId,
        chatId: message.from,
        senderId,
        sender,
        chatName,
        message: body,
        messageTimestamp: message.timestamp,
        isUnknown: contact?.isMyContact !== true,
        requiresConfirmation: false,
        analysisComplete: false
      }
      this.addNotification(notification)
      if (notification.isUnknown) this.autoAnalyzing.add(notification.id)

      try {
        if (notification.isUnknown) {
          await this.markProcessed(messageId)
        }
        await this.publish()
        await this.analyzeNotification(notification)
        if (!notification.isUnknown) await this.markProcessed(messageId)
      } catch (error) {
        notification.requiresConfirmation = false
        notification.analysisComplete = false
        notification.draftError = errorMessage(error)
        this.addNotification(notification)
        if (!notification.isUnknown) await this.markProcessed(messageId)
        await this.persist()
        await this.publish()
      } finally {
        if (notification.isUnknown) this.autoAnalyzing.delete(notification.id)
      }
    } catch (error) {
      this.error = `WhatsApp message monitoring failed: ${errorMessage(error)}`
      await this.publish()
    } finally {
      this.inFlightIds.delete(messageId)
    }
  }

  async handleOutgoingMessage(message: WhatsAppMessage): Promise<void> {
    if (!message.fromMe || !message.to) return
    if (
      this.sendingChats.has(message.to) ||
      this.locallySentMessageIds.delete(message.id._serialized)
    ) {
      return
    }
    this.outgoingMessageTimestampsByChat.set(message.to, message.timestamp)
    const before = this.storage.notifications.length
    this.storage.notifications = this.storage.notifications.filter(
      (notification) =>
        notification.chatId !== message.to ||
        (notification.messageTimestamp !== undefined &&
          notification.messageTimestamp > message.timestamp)
    )
    if (this.storage.notifications.length === before) return
    await this.persist()
    await this.publish()
  }

  async handleAction(
    notificationId: string,
    action: WhatsAppNotificationAction,
    editedReply?: string
  ): Promise<WhatsAppMonitorState> {
    if (typeof notificationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(notificationId)) {
      throw new Error('The WhatsApp notification identifier is invalid.')
    }
    if (!['analyze', 'confirm', 'send', 'ignore'].includes(action)) {
      throw new Error('Choose Analyze, Confirm, Send, or Ignore for this WhatsApp message.')
    }
    if (
      editedReply !== undefined &&
      (typeof editedReply !== 'string' || editedReply.length > MAX_MESSAGE_LENGTH)
    ) {
      throw new Error('The edited WhatsApp reply is too long.')
    }
    if (this.activeActions.has(notificationId)) {
      throw new Error('An action is already running for this WhatsApp message.')
    }

    await this.load()
    const notification = this.storage.notifications.find((item) => item.id === notificationId)
    if (!notification) throw new Error('This WhatsApp notification is no longer available.')

    this.activeActions.add(notificationId)
    try {
      if (action === 'ignore') {
        this.removeNotification(notificationId)
      } else if (action === 'analyze') {
        if (
          (!notification.requiresConfirmation || notification.analysisComplete) &&
          !notification.draftError
        ) {
          throw new Error('This WhatsApp message is not waiting for analysis confirmation.')
        }
        if (!this.dependencies.isConnected() || !this.storage.enabled) {
          throw new Error('Reconnect WhatsApp and enable message monitoring before analysis.')
        }
        notification.draftError = undefined
        await this.analyzeNotification(notification)
      } else if (action === 'confirm') {
        if (!notification.requiresConfirmation || !notification.analysisComplete) {
          throw new Error('This WhatsApp message is not waiting for review confirmation.')
        }
        notification.requiresConfirmation = false
        await this.persist()
      } else {
        if (!this.dependencies.isConnected()) {
          throw new Error('Reconnect WhatsApp before sending this reply.')
        }
        if (notification.requiresConfirmation) {
          throw new Error('Confirm this sender or potential spam message before replying.')
        }
        if (!notification.draftReply?.trim()) {
          throw new Error('There is no WhatsApp reply draft to send.')
        }
        if (this.sendingContacts.has(notification.senderId)) {
          throw new Error('A WhatsApp reply to this contact is already being sent.')
        }
        const reply = editedReply ?? notification.draftReply
        if (!reply.trim()) throw new Error('The WhatsApp reply draft cannot be empty.')
        await this.sendRateLimited(notification.senderId, notification.chatId, reply)
        this.removeNotification(notificationId)
      }

      this.error = undefined
      await this.persist()
      await this.publish()
      return this.snapshot()
    } catch (error) {
      notification.draftError = errorMessage(error)
      this.error = undefined
      await this.persist()
      await this.publish()
      throw error
    } finally {
      this.activeActions.delete(notificationId)
    }
  }

  private async analyzeNotification(notification: WhatsAppNotification): Promise<void> {
    const analysis = await this.dependencies.analyze({
      sender: notification.sender,
      chatName: notification.chatName,
      message: notification.message
    })
    if (
      analysis.skip ||
      (this.creditOptimizationEnabled && !analysis.isImportant && !analysis.needsReply)
    ) {
      this.removeNotification(notification.id)
      await this.markProcessed(notification.messageId)
      await this.publish()
      return
    }
    if (!this.unreadMessageIds.has(notification.messageId)) {
      this.removeNotification(notification.id)
      await this.markProcessed(notification.messageId)
      await this.publish()
      return
    }
    if (await this.wasAnswered(notification)) {
      this.removeNotification(notification.id)
      await this.persist()
      await this.publish()
      return
    }
    notification.isSpam = analysis.isSpam
    notification.isImportant = analysis.isImportant
    notification.needsReply = this.creditOptimizationEnabled ? analysis.needsReply : true
    notification.analysisComplete = true
    notification.requiresConfirmation = analysis.isSpam
    notification.draftReply =
      this.creditOptimizationEnabled && !analysis.needsReply ? '' : analysis.draftReply.trim()
    notification.draftError =
      (!this.creditOptimizationEnabled || analysis.needsReply) && !notification.draftReply
        ? 'Jarvis could not generate a reply draft for this message.'
        : undefined

    this.addNotification(notification)
    await this.persist()
    await this.publish()
  }

  private async backfillUnreadMessages(): Promise<void> {
    if (!this.connected || !this.storage.enabled) return
    if (this.unreadBackfillRunning) {
      this.unreadBackfillRequested = true
      return
    }
    const client = this.dependencies.getClient()
    if (!client) return

    this.unreadBackfillRunning = true
    try {
      do {
        this.unreadBackfillRequested = false
        const messages = await client.getUnreadMessages(
          this.storage.monitorGroups ?? false,
          this.storage.monitorChannels ?? false
        )
        const unreadIds = new Set(
          messages
            .map((message) => message.id?._serialized)
            .filter((id): id is string => typeof id === 'string')
        )
        this.unreadMessageIds = unreadIds
        this.unreadStateReady = true

        const hasReadNotifications = this.storage.notifications.some(
          (notification) => !unreadIds.has(notification.messageId)
        )
        if (hasReadNotifications) {
          this.storage.notifications = this.storage.notifications.filter((notification) =>
            unreadIds.has(notification.messageId)
          )
          await this.persist()
          await this.publish()
        }

        for (const message of messages) await this.handleMessage(message)
      } while (this.unreadBackfillRequested && this.connected && this.storage.enabled)
    } catch (error) {
      this.error = `Could not scan unread WhatsApp messages: ${errorMessage(error)}`
      await this.publish()
      throw error
    } finally {
      this.unreadBackfillRunning = false
    }
  }

  private async wasAnswered(notification: WhatsAppNotification): Promise<boolean> {
    const outgoingTimestamp = this.outgoingMessageTimestampsByChat.get(notification.chatId)
    if (
      outgoingTimestamp !== undefined &&
      (notification.messageTimestamp === undefined ||
        outgoingTimestamp >= notification.messageTimestamp)
    ) {
      return true
    }
    const client = this.dependencies.getClient()
    if (!client || notification.messageTimestamp === undefined) return false
    try {
      const outgoingTimestamp = await client.getLatestOutgoingMessageTimestamp(notification.chatId)
      return outgoingTimestamp !== null && outgoingTimestamp >= notification.messageTimestamp
    } catch (error) {
      this.error = `Could not check whether a WhatsApp reply was already sent: ${errorMessage(error)}`
      return false
    }
  }

  private async analyzePendingUnknownNotifications(): Promise<void> {
    for (const notification of [...this.storage.notifications]) {
      if (
        !notification.isUnknown ||
        notification.analysisComplete ||
        notification.draftError ||
        !this.unreadMessageIds.has(notification.messageId) ||
        this.autoAnalyzing.has(notification.id)
      ) {
        continue
      }

      this.autoAnalyzing.add(notification.id)
      try {
        if (!this.dependencies.isConnected() || !this.storage.enabled) return
        await this.analyzeNotification(notification)
      } catch (error) {
        notification.analysisComplete = false
        notification.draftError = errorMessage(error)
        this.error = `WhatsApp message analysis failed: ${errorMessage(error)}`
        await this.persist()
        await this.publish()
      } finally {
        this.autoAnalyzing.delete(notification.id)
      }
    }
  }

  private async removeAnsweredNotifications(): Promise<void> {
    const client = this.dependencies.getClient()
    if (!client || !this.storage.notifications.length) return

    const checksByChat = new Map<string, Promise<number | null>>()
    const answeredIds: string[] = []
    let lookupFailed = false
    for (const notification of this.storage.notifications) {
      let check = checksByChat.get(notification.chatId)
      if (!check) {
        check = client.getLatestOutgoingMessageTimestamp(notification.chatId)
        checksByChat.set(notification.chatId, check)
      }
      try {
        const outgoingTimestamp = await check
        if (
          outgoingTimestamp !== null &&
          (notification.messageTimestamp === undefined ||
            outgoingTimestamp >= notification.messageTimestamp)
        ) {
          answeredIds.push(notification.id)
        }
      } catch (error) {
        lookupFailed = true
        this.error = `Could not check whether a WhatsApp reply was already sent: ${errorMessage(error)}`
      }
    }
    if (!answeredIds.length) {
      if (lookupFailed) await this.publish()
      return
    }
    const answered = new Set(answeredIds)
    this.storage.notifications = this.storage.notifications.filter(
      (notification) => !answered.has(notification.id)
    )
    await this.persist()
    await this.publish()
  }

  private addNotification(notification: WhatsAppNotification): void {
    this.storage.notifications = [
      ...this.storage.notifications.filter((item) => item.id !== notification.id),
      notification
    ].slice(-MAX_PENDING_NOTIFICATIONS)
  }

  private removeNotification(notificationId: string): void {
    this.storage.notifications = this.storage.notifications.filter(
      (item) => item.id !== notificationId
    )
  }

  private async sendRateLimited(
    senderId: string,
    chatId: string,
    message: string,
    signal?: AbortSignal
  ): Promise<void> {
    if (signal?.aborted) throw new Error('Task stopped before sending the WhatsApp message.')
    if (this.sendingContacts.has(senderId)) {
      throw new Error('A WhatsApp reply to this contact is already being sent.')
    }
    if (this.sendingChats.has(chatId)) {
      throw new Error('A WhatsApp message to this chat is already being sent.')
    }
    const lastSentAt = this.storage.lastSentByContact[senderId] ?? 0
    const waitMs = CONTACT_SEND_INTERVAL_MS - (Date.now() - lastSentAt)
    if (waitMs > 0) {
      throw new Error(
        `Jarvis sent a WhatsApp message to this contact recently. Try again in ${Math.ceil(waitMs / 1000)} seconds.`
      )
    }
    const client = this.dependencies.getClient()
    if (!client) throw new Error('The WhatsApp client is not available.')

    this.sendingContacts.add(senderId)
    this.sendingChats.add(chatId)
    const previousSentAt = this.storage.lastSentByContact[senderId]
    const reservedAt = Date.now()
    try {
      this.storage.lastSentByContact[senderId] = reservedAt
      await this.persist()
      if (signal?.aborted) throw new Error('Task stopped before sending the WhatsApp message.')
      const sentMessage = await client.sendMessage(chatId, message)
      this.locallySentMessageIds.add(sentMessage.id._serialized)
      while (this.locallySentMessageIds.size > MAX_PROCESSED_MESSAGES) {
        const oldestId = this.locallySentMessageIds.values().next().value
        if (!oldestId) break
        this.locallySentMessageIds.delete(oldestId)
      }
    } catch (sendError) {
      if (this.storage.lastSentByContact[senderId] === reservedAt) {
        if (previousSentAt === undefined) delete this.storage.lastSentByContact[senderId]
        else this.storage.lastSentByContact[senderId] = previousSentAt
        try {
          await this.persist()
        } catch (rollbackError) {
          throw new Error(
            `WhatsApp message was not confirmed as sent: ${errorMessage(sendError)}. Could not restore the send limit: ${errorMessage(rollbackError)}`,
            { cause: rollbackError }
          )
        }
      }
      throw sendError
    } finally {
      this.sendingContacts.delete(senderId)
      this.sendingChats.delete(chatId)
    }
  }

  private async markProcessed(messageId: string): Promise<void> {
    this.processedIds.add(messageId)
    this.storage.processedMessageIds = [...this.processedIds].slice(-MAX_PROCESSED_MESSAGES)
    await this.persist()
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    const stateFile = await scopedStateFile(await this.dependencies.getUserId())
    let encrypted: Buffer
    try {
      encrypted = await readFile(stateFile)
    } catch (error) {
      if (isMissingFile(error)) {
        this.loaded = true
        return
      }
      throw error
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure WhatsApp monitor storage is unavailable on this system.')
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(safeStorage.decryptString(encrypted))
    } catch {
      throw new Error('Saved WhatsApp monitor data could not be decrypted or parsed.')
    }
    if (!isMonitorStorage(parsed)) {
      throw new Error('Saved WhatsApp monitor data has an invalid format.')
    }
    this.storage = parsed
    this.storage.monitorGroups ??= false
    this.storage.monitorChannels ??= false
    let updatedNotifications = false
    for (const notification of this.storage.notifications) {
      if (notification.isUnknown && !notification.isSpam && notification.requiresConfirmation) {
        notification.requiresConfirmation = false
        updatedNotifications = true
      }
    }
    this.processedIds = new Set(parsed.processedMessageIds)
    this.loaded = true
    if (updatedNotifications) await this.persist()
  }

  private async persist(): Promise<void> {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure WhatsApp monitor storage is unavailable on this system.')
    }
    this.storage.processedMessageIds = [...this.processedIds].slice(-MAX_PROCESSED_MESSAGES)
    const now = Date.now() - CONTACT_SEND_INTERVAL_MS
    this.storage.lastSentByContact = Object.fromEntries(
      Object.entries(this.storage.lastSentByContact)
        .filter(([, sentAt]) => sentAt >= now)
        .slice(-MAX_PROCESSED_MESSAGES)
    )
    const snapshot = JSON.stringify(this.storage)
    const stateFile = await scopedStateFile(await this.dependencies.getUserId())
    const operation = this.writeQueue.then(() =>
      writeFile(stateFile, safeStorage.encryptString(snapshot))
    )
    this.writeQueue = operation.catch(() => {})
    await operation
  }

  private snapshot(): WhatsAppMonitorState {
    return {
      enabled: this.connected && this.storage.enabled,
      groupsEnabled: this.storage.monitorGroups ?? false,
      channelsEnabled: this.storage.monitorChannels ?? false,
      notifications: this.unreadStateReady ? [...this.storage.notifications] : [],
      ...(this.error ? { error: this.error } : {})
    }
  }

  private async publish(): Promise<void> {
    try {
      this.dependencies.onState(this.snapshot())
    } catch (error) {
      this.error = errorMessage(error)
    }
  }
}

function isMonitorStorage(value: unknown): value is MonitorStorage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const state = value as Record<string, unknown>
  return (
    typeof state.enabled === 'boolean' &&
    (state.monitorGroups === undefined || typeof state.monitorGroups === 'boolean') &&
    (state.monitorChannels === undefined || typeof state.monitorChannels === 'boolean') &&
    Array.isArray(state.processedMessageIds) &&
    state.processedMessageIds.every((id) => typeof id === 'string') &&
    Array.isArray(state.notifications) &&
    state.notifications.every(isNotification) &&
    !!state.lastSentByContact &&
    typeof state.lastSentByContact === 'object' &&
    !Array.isArray(state.lastSentByContact) &&
    Object.values(state.lastSentByContact).every(
      (sentAt) => typeof sentAt === 'number' && Number.isFinite(sentAt)
    )
  )
}

function isNotification(value: unknown): value is WhatsAppNotification {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const notification = value as Record<string, unknown>
  return (
    typeof notification.id === 'string' &&
    typeof notification.messageId === 'string' &&
    typeof notification.chatId === 'string' &&
    typeof notification.senderId === 'string' &&
    typeof notification.sender === 'string' &&
    typeof notification.chatName === 'string' &&
    typeof notification.message === 'string' &&
    (notification.messageTimestamp === undefined ||
      (typeof notification.messageTimestamp === 'number' &&
        Number.isFinite(notification.messageTimestamp))) &&
    (notification.isUnknown === undefined || typeof notification.isUnknown === 'boolean') &&
    (notification.isSpam === undefined || typeof notification.isSpam === 'boolean') &&
    (notification.isImportant === undefined || typeof notification.isImportant === 'boolean') &&
    (notification.needsReply === undefined || typeof notification.needsReply === 'boolean') &&
    (notification.requiresConfirmation === undefined ||
      typeof notification.requiresConfirmation === 'boolean') &&
    (notification.analysisComplete === undefined ||
      typeof notification.analysisComplete === 'boolean') &&
    (notification.draftReply === undefined || typeof notification.draftReply === 'string') &&
    (notification.draftError === undefined || typeof notification.draftError === 'string')
  )
}

function isMissingFile(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
