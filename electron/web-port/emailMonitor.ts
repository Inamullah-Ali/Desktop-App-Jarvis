import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import type { EmailMonitorNotification, EmailMonitorState } from '../../src/shared/emailMonitor'
import type { UnreadEmail } from './gmailTools'

const STATE_FILE = 'email-monitor.bin'
const POLL_INTERVAL_MS = 30_000
const MAX_PROCESSED_EMAILS = 3000
const MAX_PENDING_NOTIFICATIONS = 100

type EmailContent = UnreadEmail & {
  to: string
  date: string
  threadId: string
  body: string
}
type ReadEmail = Omit<EmailContent, 'snippet'>

type MonitorStorage = {
  enabledOverride: boolean | null
  gmailAccount: string | null
  processedEmailIds: string[]
  notifications: EmailMonitorNotification[]
  lastCheckedAt: number | null
}

type EmailAnalysis = {
  isImportant: boolean
  needsReply: boolean
  draftReply: string
}

type MonitorDependencies = {
  getUserId: () => Promise<string>
  getConnectedEmail: (userId: string) => Promise<string | null>
  listUnread: (userId: string, maxResults: number) => Promise<UnreadEmail[]>
  readMessage: (userId: string, messageId: string) => Promise<ReadEmail>
  markRead: (userId: string, messageId: string) => Promise<void>
  createDraft: (
    userId: string,
    to: string,
    subject: string,
    body: string,
    threadId?: string
  ) => Promise<{ draftId: string; threadId: string }>
  updateDraft: (
    userId: string,
    draftId: string,
    to: string,
    subject: string,
    body: string,
    threadId?: string
  ) => Promise<void>
  sendDraft: (userId: string, draftId: string) => Promise<unknown>
  analyze: (email: EmailContent) => Promise<EmailAnalysis>
  extractOtp: (content: string) => string | null
  autoFillOtp: (messageId: string, otp: string) => Promise<boolean>
  onState: (state: EmailMonitorState) => void
}

async function scopedStateFile(userId: string): Promise<string> {
  const safeUserId = /^[a-z0-9_-]{1,128}$/i.test(userId) ? userId : 'local'
  const directory = join(app.getPath('userData'), 'accounts', safeUserId)
  await mkdir(directory, { recursive: true })
  return join(directory, STATE_FILE)
}

const EMPTY_STORAGE: MonitorStorage = {
  enabledOverride: null,
  gmailAccount: null,
  processedEmailIds: [],
  notifications: [],
  lastCheckedAt: null
}

export class EmailMonitor {
  private readonly dependencies: MonitorDependencies
  private storage: MonitorStorage = { ...EMPTY_STORAGE }
  private processedIds = new Set<string>()
  private loaded = false
  private running = false
  private connected = false
  private connectedEmail: string | null = null
  private timer: NodeJS.Timeout | null = null
  private error: string | undefined
  private readonly activeActions = new Set<string>()
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(dependencies: MonitorDependencies) {
    this.dependencies = dependencies
  }

  async start(): Promise<void> {
    if (this.timer) return
    try {
      await this.load()
    } catch (error) {
      this.error = errorMessage(error)
      await this.publish()
    }
    this.timer = setInterval(() => {
      void this.poll()
    }, POLL_INTERVAL_MS)
    void this.poll()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async checkNow(): Promise<void> {
    await this.poll()
  }

  async getState(): Promise<EmailMonitorState> {
    await this.load()
    this.connectedEmail = await this.dependencies.getConnectedEmail(
      await this.dependencies.getUserId()
    )
    this.connected = this.connectedEmail !== null
    return this.snapshot()
  }

  async setEnabled(enabled: boolean): Promise<EmailMonitorState> {
    if (typeof enabled !== 'boolean') throw new Error('Choose whether email monitoring is enabled.')
    await this.load()
    const userId = await this.dependencies.getUserId()
    this.connectedEmail = await this.dependencies.getConnectedEmail(userId)
    this.connected = this.connectedEmail !== null
    if (enabled && !this.connected) {
      throw new Error('Connect Gmail before enabling the email monitor.')
    }
    this.storage.enabledOverride = enabled
    this.error = undefined
    await this.persist()
    await this.publish()
    if (enabled) void this.poll()
    return this.snapshot()
  }

  async handleAction(
    notificationId: string,
    action: 'send' | 'ignore',
    editedReply?: string
  ): Promise<EmailMonitorState> {
    if (typeof notificationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(notificationId)) {
      throw new Error('The email notification identifier is invalid.')
    }
    if (action !== 'send' && action !== 'ignore') {
      throw new Error('Choose Send or Ignore for this email.')
    }
    if (
      editedReply !== undefined &&
      (typeof editedReply !== 'string' || editedReply.length > 100_000)
    ) {
      throw new Error('The edited reply is too long.')
    }
    if (this.activeActions.has(notificationId)) {
      throw new Error('An action is already running for this email.')
    }
    await this.load()
    const notification = this.storage.notifications.find((item) => item.id === notificationId)
    if (!notification) throw new Error('This email notification is no longer available.')

    this.activeActions.add(notificationId)
    try {
      const userId = await this.dependencies.getUserId()
      const currentAccount = await this.dependencies.getConnectedEmail(userId)
      if (!currentAccount || currentAccount !== notification.gmailAccount) {
        throw new Error('Reconnect the Gmail account that received this email before acting on it.')
      }
      if (action === 'ignore') {
        await this.dependencies.markRead(userId, notification.emailId)
      } else {
        if (!notification.draftId || !notification.recipient || !notification.draftReply) {
          throw new Error('There is no reply draft to send for this email.')
        }
        const reply = editedReply ?? notification.draftReply
        if (!reply.trim()) throw new Error('The reply draft cannot be empty.')
        if (editedReply !== undefined) {
          await this.dependencies.updateDraft(
            userId,
            notification.draftId,
            notification.recipient,
            notification.subject,
            reply,
            notification.threadId
          )
          notification.draftReply = reply
          await this.persist()
        }
        if (!notification.isSpam) {
          await this.dependencies.markRead(userId, notification.emailId)
        }
        await this.dependencies.sendDraft(userId, notification.draftId)
      }

      this.storage.notifications = this.storage.notifications.filter(
        (item) => item.id !== notificationId
      )
      await this.persist()
      this.error = undefined
      await this.publish()
      return this.snapshot()
    } catch (error) {
      this.error = errorMessage(error)
      await this.publish()
      throw error
    } finally {
      this.activeActions.delete(notificationId)
    }
  }

  private async poll(): Promise<void> {
    if (this.running) return
    this.running = true
    let attemptedCheck = false
    try {
      await this.load()
      const userId = await this.dependencies.getUserId()
      this.connectedEmail = await this.dependencies.getConnectedEmail(userId)
      this.connected = this.connectedEmail !== null
      if (this.connectedEmail && this.storage.gmailAccount !== this.connectedEmail) {
        if (this.storage.gmailAccount) {
          this.processedIds.clear()
          this.storage.processedEmailIds = []
          if (this.storage.notifications.length > 0) {
            this.storage.notifications = []
            this.error =
              'Gmail account changed; pending cards from the previous account were cleared.'
          }
        }
        this.storage.gmailAccount = this.connectedEmail
      }
      if (!this.connected || !(this.storage.enabledOverride ?? true)) return

      attemptedCheck = true
      const unread = await this.dependencies.listUnread(userId, 10)
      for (const summary of unread) {
        if (this.processedIds.has(summary.id)) continue
        const email = {
          ...summary,
          ...(await this.dependencies.readMessage(userId, summary.id))
        }
        const otp = this.dependencies.extractOtp(`${email.subject}\n${email.body}`)
        if (otp) {
          const filled = await this.dependencies.autoFillOtp(email.id, otp)
          if (filled && !email.labelIds.includes('SPAM')) {
            await this.dependencies.markRead(userId, email.id)
          }
          this.processedIds.add(email.id)
          await this.persist()
          continue
        }

        const analysis = await this.dependencies.analyze(email)
        let notification: EmailMonitorNotification | undefined
        if (analysis.isImportant || analysis.needsReply) {
          notification = {
            id: randomUUID(),
            emailId: email.id,
            gmailAccount: this.connectedEmail!,
            from: email.from,
            subject: email.subject,
            snippet: email.snippet,
            ...(email.labelIds.includes('SPAM') ? { isSpam: true } : {}),
            ...(email.threadId ? { threadId: email.threadId } : {})
          }
          if (analysis.needsReply && analysis.draftReply.trim()) {
            const recipient = extractEmailAddress(email.from)
            if (recipient) {
              const draft = await this.dependencies.createDraft(
                userId,
                recipient,
                email.subject,
                analysis.draftReply,
                email.threadId || undefined
              )
              notification.draftId = draft.draftId
              notification.draftReply = analysis.draftReply
              notification.recipient = recipient
              notification.threadId = draft.threadId || email.threadId
            } else {
              notification.draftError = 'Could not identify the sender address for a reply.'
            }
          } else if (analysis.needsReply) {
            notification.draftError = 'Jarvis could not generate a reply draft for this email.'
          }
          this.storage.notifications = [...this.storage.notifications, notification].slice(
            -MAX_PENDING_NOTIFICATIONS
          )
        }
        this.processedIds.add(email.id)
        this.storage.processedEmailIds = [...this.processedIds].slice(-MAX_PROCESSED_EMAILS)
        if (notification && this.storage.notifications.includes(notification)) {
          await this.persist()
          await this.publish()
        } else {
          await this.persist()
        }
      }
      this.error = undefined
    } catch (error) {
      this.error = errorMessage(error)
    } finally {
      try {
        this.connectedEmail = await this.dependencies.getConnectedEmail(
          await this.dependencies.getUserId()
        )
        this.connected = this.connectedEmail !== null
      } catch (error) {
        this.connectedEmail = null
        this.connected = false
        this.error = errorMessage(error)
      }
      if (attemptedCheck) this.storage.lastCheckedAt = Date.now()
      try {
        if (this.loaded && attemptedCheck) await this.persist()
        await this.publish()
      } catch (error) {
        this.error = errorMessage(error)
        await this.publish()
      }
      this.running = false
    }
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
      throw new Error('Secure email monitor storage is unavailable on this system.')
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(safeStorage.decryptString(encrypted))
    } catch {
      throw new Error('Saved email monitor data could not be decrypted or parsed.')
    }
    if (!isMonitorStorage(parsed))
      throw new Error('Saved email monitor data has an invalid format.')
    this.storage = parsed
    this.processedIds = new Set(parsed.processedEmailIds)
    this.loaded = true
  }

  private async persist(): Promise<void> {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure email monitor storage is unavailable on this system.')
    }
    this.storage.processedEmailIds = [...this.processedIds].slice(-MAX_PROCESSED_EMAILS)
    const snapshot = JSON.stringify(this.storage)
    const stateFile = await scopedStateFile(await this.dependencies.getUserId())
    const operation = this.writeQueue.then(() =>
      writeFile(stateFile, safeStorage.encryptString(snapshot))
    )
    this.writeQueue = operation.catch(() => {})
    await operation
  }

  private snapshot(): EmailMonitorState {
    return {
      connected: this.connected,
      enabled: this.connected && (this.storage.enabledOverride ?? true),
      lastCheckedAt: this.storage.lastCheckedAt,
      notifications: [...this.storage.notifications],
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

function extractEmailAddress(from: string): string | null {
  const match = from.match(/<([^<>\s]+@[^<>\s]+)>/)
  const address = match?.[1] ?? from.trim()
  return /^[^\s<>@,]+@[^\s<>@,]+\.[^\s<>@,]+$/.test(address) ? address : null
}

function isMonitorStorage(value: unknown): value is MonitorStorage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const state = value as Record<string, unknown>
  return (
    (state.enabledOverride === null || typeof state.enabledOverride === 'boolean') &&
    (state.gmailAccount === null || typeof state.gmailAccount === 'string') &&
    Array.isArray(state.processedEmailIds) &&
    state.processedEmailIds.every((id) => typeof id === 'string') &&
    Array.isArray(state.notifications) &&
    state.notifications.every(isNotification) &&
    (state.lastCheckedAt === null || typeof state.lastCheckedAt === 'number')
  )
}

function isNotification(value: unknown): value is EmailMonitorNotification {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const notification = value as Record<string, unknown>
  return (
    typeof notification.id === 'string' &&
    typeof notification.emailId === 'string' &&
    typeof notification.gmailAccount === 'string' &&
    typeof notification.from === 'string' &&
    typeof notification.subject === 'string' &&
    typeof notification.snippet === 'string' &&
    (notification.isSpam === undefined || typeof notification.isSpam === 'boolean') &&
    (notification.draftId === undefined || typeof notification.draftId === 'string') &&
    (notification.draftReply === undefined || typeof notification.draftReply === 'string') &&
    (notification.recipient === undefined || typeof notification.recipient === 'string') &&
    (notification.threadId === undefined || typeof notification.threadId === 'string') &&
    (notification.draftError === undefined || typeof notification.draftError === 'string')
  )
}

function isMissingFile(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Email monitor failed. Please try again.'
}
