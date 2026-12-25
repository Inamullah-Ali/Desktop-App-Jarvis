import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import WhatsApp from 'wwebjs-electron'
import type { WhatsAppConnectionState } from '../../src/shared/whatsapp'

const SESSION_DIRECTORY = 'whatsapp-auth'
const SESSION_READY_FILE = 'whatsapp-auth/ready'

const LOADING_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>
      * { box-sizing: border-box; }
      body { display: grid; min-height: 100vh; margin: 0; place-items: center; color: #dce8e7; background: #10171d; font: 14px system-ui, sans-serif; }
      main { display: grid; justify-items: center; gap: 16px; }
      .spinner { width: 34px; height: 34px; border: 3px solid #34424c; border-top-color: #78c8b3; border-radius: 50%; animation: spin .8s linear infinite; }
      @keyframes spin { to { transform: rotate(360deg); } }
    </style>
  </head>
  <body><main><span class="spinner" role="status" aria-label="Loading"></span><span>Opening WhatsApp securely…</span></main></body>
</html>`

export type WhatsAppMessage = import('wwebjs-electron').Message
type WhatsAppChat = import('wwebjs-electron').Chat
export type WhatsAppRecipient = {
  chatId: string
  senderId: string
  name: string
  number: string
  numberType: 'phone' | 'lid'
}

export type WhatsAppRecipientMatch = {
  recipient: WhatsAppRecipient
  matchType: 'exact' | 'partial'
}

type WhatsAppClientCallbacks = {
  onConnectionState: (state: WhatsAppConnectionState) => void
  onMessage: (message: WhatsAppMessage) => void
  onOutgoingMessage: (message: WhatsAppMessage) => void
  onUnreadCount: (chat: WhatsAppChat) => void
}

export class WhatsAppClientManager {
  private readonly callbacks: WhatsAppClientCallbacks
  private readonly getMainWindow: () => BrowserWindow | null
  private readonly accountId: string
  private client: InstanceType<typeof WhatsApp.Client> | null = null
  private qrWindow: BrowserWindow | null = null
  private closingQrWindow = false
  private connectionTimeout: ReturnType<typeof setTimeout> | null = null
  private state: WhatsAppConnectionState = { status: 'disconnected' }

  constructor(getMainWindow: () => BrowserWindow | null, callbacks: WhatsAppClientCallbacks, accountId = 'local') {
    this.getMainWindow = getMainWindow
    this.callbacks = callbacks
    this.accountId = /^[a-z0-9_-]{1,128}$/i.test(accountId) ? accountId : 'local'
  }

  private accountPath(...parts: string[]): string {
    return join(app.getPath('userData'), 'accounts', this.accountId, ...parts)
  }

  getState(): WhatsAppConnectionState {
    return { ...this.state }
  }

  async restoreSession(): Promise<void> {
    if (this.client) return
    try {
      if (await this.hasSavedSession()) await this.startClient(false)
    } catch (error) {
      this.fail(error)
    }
  }

  async connect(): Promise<WhatsAppConnectionState> {
    if (this.state.status === 'connected') return this.getState()
    if (this.client && (this.state.status === 'connecting' || this.state.status === 'qr')) {
      await this.showQrWindow()
      return this.getState()
    }

    await this.disposeClient(false)
    try {
      await this.startClient(true)
    } catch (error) {
      this.fail(error)
      throw error
    }
    return this.getState()
  }

  async disconnect(): Promise<WhatsAppConnectionState> {
    const client = this.client
    this.client = null
    this.callbacks.onConnectionState({ status: 'disconnected' })
    this.state = { status: 'disconnected' }
    this.clearConnectionTimeout()
    try {
      if (client) await client.logout()
    } finally {
      this.closeQrWindow()
      await rm(this.accountPath(SESSION_READY_FILE), { force: true })
    }
    return this.getState()
  }

  async shutdown(): Promise<void> {
    await this.disposeClient(false)
  }

  showWindow(): void {
    const window = this.qrWindow
    if (!window || window.isDestroyed()) {
      throw new Error('The WhatsApp window is not available.')
    }
    if (window.isMinimized()) window.restore()
    if (!window.isVisible()) window.show()
    window.focus()
  }

  async sendMessage(chatId: string, text: string): Promise<WhatsAppMessage> {
    if (!this.client || this.state.status !== 'connected') {
      throw new Error('Connect WhatsApp before sending a reply.')
    }
    const sentMessage = await this.client.sendMessage(chatId, text, { waitUntilMsgSent: true })
    if (!sentMessage) {
      throw new Error('WhatsApp did not create the message. Check the recipient and try again.')
    }
    if (sentMessage.ack < 0) {
      throw new Error('WhatsApp rejected the message before it could be sent.')
    }
    return sentMessage
  }

  async getLatestOutgoingMessageTimestamp(chatId: string): Promise<number | null> {
    if (!this.client || this.state.status !== 'connected') {
      throw new Error('Jarvis WhatsApp is not connected.')
    }
    const chat = await this.client.getChatById(chatId)
    const outgoingMessages = await chat.fetchMessages({ limit: 1, fromMe: true })
    return outgoingMessages[0]?.timestamp ?? null
  }

  async getUnreadMessages(
    includeGroups: boolean,
    includeChannels: boolean
  ): Promise<WhatsAppMessage[]> {
    if (!this.client || this.state.status !== 'connected') {
      throw new Error('Jarvis WhatsApp is not connected.')
    }

    const chats = await this.client.getChats()
    const messages: WhatsAppMessage[] = []
    for (const chat of chats) {
      const chatId = chat.id?._serialized
      if (typeof chatId !== 'string') continue
      const normalizedId = chatId.toLowerCase()
      const isGroup = chat.isGroup || normalizedId.endsWith('@g.us')
      const isChannel = normalizedId.endsWith('@newsletter')
      if (
        (isGroup && !includeGroups) ||
        (isChannel && !includeChannels) ||
        normalizedId.endsWith('@broadcast')
      ) {
        continue
      }

      const unreadCount = Number.isFinite(chat.unreadCount) ? Math.floor(chat.unreadCount) : 0
      if (unreadCount <= 0) continue
      messages.push(...(await chat.fetchMessages({ limit: unreadCount, fromMe: false })))
    }
    return messages.sort((left, right) => left.timestamp - right.timestamp)
  }

  async findRecipientMatches(query: string): Promise<WhatsAppRecipientMatch[]> {
    if (!this.client || this.state.status !== 'connected') {
      throw new Error('Jarvis WhatsApp is not connected.')
    }
    if (typeof query !== 'string') {
      throw new Error('Provide a WhatsApp contact name or phone number.')
    }
    const search = normalizeRecipient(query)
    if (!search || search.length < 2) {
      throw new Error('Provide a more specific WhatsApp contact name or phone number.')
    }

    const [contacts, chats] = await Promise.all([this.client.getContacts(), this.client.getChats()])
    for (const contact of contacts) {
      console.info('[WhatsApp] recipient contact', {
        id: contact.id?._serialized,
        number: contact.number,
        isMyContact: contact.isMyContact
      })
    }
    const savedContacts = contacts.filter((contact) => contact.isMyContact === true)
    console.info('[WhatsApp] recipient contact filter', {
      totalContacts: contacts.length,
      savedContacts: savedContacts.length
    })
    const chatActivityById = new Map<string, number>()
    const chatActivityByNumber = new Map<string, number>()
    for (const chat of chats) {
      const id = chat.id?._serialized
      if (typeof id !== 'string' || !Number.isFinite(chat.timestamp)) continue
      chatActivityById.set(id, Math.max(chatActivityById.get(id) ?? 0, chat.timestamp))
      if (id.endsWith('@c.us')) {
        const number = id.slice(0, -'@c.us'.length).replace(/\D/g, '')
        if (number) {
          chatActivityByNumber.set(
            number,
            Math.max(chatActivityByNumber.get(number) ?? 0, chat.timestamp)
          )
        }
      }
    }
    const queryDigits = query.replace(/\D/g, '')
    const numericQuery = /^[+\d\s().-]+$/.test(query.trim()) && queryDigits.length >= 5
    const candidates = new Map<
      string,
      {
        recipient: WhatsAppRecipient
        names: Set<string>
        numberDigits: string
        isMyContact: boolean
        lastActivity: number
      }
    >()

    for (const contact of savedContacts) {
      const id = contact.id?._serialized
      const isLid = typeof id === 'string' && id.endsWith('@lid')
      const isPnId =
        typeof id === 'string' && (id.endsWith('@c.us') || id.endsWith('@s.whatsapp.net'))
      if (
        contact.isWAContact !== true ||
        contact.isGroup ||
        contact.isBlocked ||
        typeof id !== 'string' ||
        (!isPnId && !isLid)
      ) {
        continue
      }

      const rawNumber = isLid
        ? id.slice(0, id.lastIndexOf('@'))
        : typeof contact.number === 'string' && contact.number.trim()
          ? contact.number.trim()
          : id.slice(0, id.lastIndexOf('@'))
      const numberDigits = rawNumber.replace(/\D/g, '')
      if (
        isLid ? numberDigits.length < 5 || numberDigits.length > 20 : !isValidPhoneNumber(rawNumber)
      ) {
        continue
      }

      const name =
        [contact.name, contact.shortName, contact.pushname]
          .find((value): value is string => typeof value === 'string' && !!value.trim())
          ?.trim() ?? rawNumber
      const names = [contact.name, contact.shortName, contact.pushname]
        .filter((value): value is string => typeof value === 'string' && !!value.trim())
        .map(normalizeRecipient)
        .filter(Boolean)
      const lastActivity = Math.max(
        chatActivityById.get(id) ?? 0,
        chatActivityByNumber.get(numberDigits) ?? 0
      )
      const existing = candidates.get(numberDigits)
      if (existing) {
        for (const candidateName of names) existing.names.add(candidateName)
        existing.lastActivity = Math.max(existing.lastActivity, lastActivity)
        if (existing.recipient.numberType === 'lid' && isPnId) {
          existing.recipient.chatId = id
          existing.recipient.senderId = id
          existing.recipient.number = rawNumber
          existing.recipient.numberType = 'phone'
        }
        continue
      }

      candidates.set(numberDigits, {
        recipient: {
          chatId: id,
          senderId: id,
          name,
          number: rawNumber,
          numberType: isLid ? 'lid' : 'phone'
        },
        names: new Set(names),
        numberDigits,
        isMyContact: contact.isMyContact === true,
        lastActivity
      })
    }

    const activeCandidates = [...candidates.values()]
    const oneCandidatePerName = (matches: typeof activeCandidates): typeof activeCandidates => {
      const unique = new Map<string, (typeof activeCandidates)[number]>()
      for (const candidate of matches) {
        const name = normalizeRecipient(candidate.recipient.name)
        const existing = unique.get(name)
        const preferCandidate =
          !existing ||
          (candidate.recipient.numberType === 'phone' && existing.recipient.numberType === 'lid') ||
          (candidate.recipient.numberType === existing?.recipient.numberType &&
            ((candidate.isMyContact && !existing.isMyContact) ||
              (candidate.isMyContact === existing.isMyContact &&
                candidate.lastActivity > existing.lastActivity)))
        if (preferCandidate) {
          unique.set(name, candidate)
        }
      }
      return [...unique.values()]
    }
    if (numericQuery) {
      return activeCandidates
        .filter((candidate) => candidate.numberDigits === queryDigits)
        .map((candidate) => ({ recipient: candidate.recipient, matchType: 'exact' }))
    }

    const exactMatches = activeCandidates.filter((candidate) => candidate.names.has(search))
    if (exactMatches.length) {
      return oneCandidatePerName(exactMatches).map((candidate) => ({
        recipient: candidate.recipient,
        matchType: 'exact'
      }))
    }

    const partialMatches = activeCandidates.filter((candidate) =>
      [...candidate.names].some((name) => name.includes(search))
    )
    return oneCandidatePerName(partialMatches).map((candidate) => ({
      recipient: candidate.recipient,
      matchType: 'partial'
    }))
  }

  private async startClient(showConnectingWindow: boolean): Promise<void> {
    const parent = this.getMainWindow()
    if (!parent || parent.isDestroyed()) throw new Error('The Jarvis window is not available.')

    this.state = { status: 'connecting' }
    this.publishState()
    await this.prepareQrWindow(showConnectingWindow)
    const window = this.qrWindow
    if (!window || window.isDestroyed()) {
      throw new Error('The WhatsApp connection window is unavailable.')
    }

    const client = new WhatsApp.Client({
      authStrategy: new WhatsApp.LocalAuth({
        dataPath: this.accountPath(SESSION_DIRECTORY)
      }),
      electron: { window },
      takeoverOnConflict: false
    })
    this.client = client
    this.startConnectionTimeout(client)
    window.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (
          this.client === client &&
          isMainFrame &&
          errorCode !== -3 &&
          validatedURL.startsWith('https://web.whatsapp.com')
        ) {
          this.fail(new Error(`WhatsApp Web failed to load: ${errorDescription} (${errorCode}).`))
        }
      }
    )
    window.webContents.on('render-process-gone', (_event, details) => {
      if (this.client === client) {
        this.fail(new Error(`WhatsApp Web stopped unexpectedly: ${details.reason}.`))
      }
    })
    client.on('qr', () => {
      if (this.client !== client) return
      this.clearConnectionTimeout()
      this.state = { status: 'qr' }
      void this.clearSavedSessionMarker()
        .then(() => {
          if (this.client !== client) return
          return this.showQrWindow()
        })
        .then(() => {
          if (this.client !== client || this.state.status === 'connected') return
          this.publishState()
        })
        .catch((error: unknown) => this.fail(error))
    })
    client.on('ready', () => {
      if (this.client !== client) return
      this.clearConnectionTimeout()
      this.state = { status: 'connected' }
      this.hideQrWindow()
      this.publishState()
      void mkdir(this.accountPath(), { recursive: true }).then(() =>
        writeFile(this.accountPath(SESSION_READY_FILE), 'ready')
      ).catch(
        (error: unknown) => {
          this.state = {
            status: 'connected',
            error: `WhatsApp connected, but session persistence failed: ${errorMessage(error)}`
          }
          this.publishState()
        }
      )
    })
    client.on('authenticated', () => {
      if (this.client !== client) return
      this.startConnectionTimeout(client)
      this.state = { status: 'connecting' }
      this.publishState()
    })
    client.on('auth_failure', (message) => {
      if (this.client !== client) return
      this.clearConnectionTimeout()
      void this.clearSavedSessionMarker().catch((error: unknown) => {
        console.error('Failed to clear the saved WhatsApp session marker.', error)
      })
      this.fail(new Error(`WhatsApp authentication failed: ${message}`))
    })
    client.on('disconnected', (reason) => {
      if (this.client !== client) return
      this.clearConnectionTimeout()
      this.state = {
        status: 'disconnected',
        ...(reason ? { error: `WhatsApp disconnected: ${reason}` } : {})
      }
      this.closeQrWindow()
      this.publishState()
    })
    client.on('message', (message) => {
      if (this.client === client) this.callbacks.onMessage(message)
    })
    client.on('message_create', (message) => {
      if (this.client === client && message.fromMe) this.callbacks.onOutgoingMessage(message)
    })
    client.on('unread_count', (chat) => {
      if (this.client === client) this.callbacks.onUnreadCount(chat)
    })

    void client.initialize().catch((error: unknown) => {
      if (this.client === client) this.fail(error)
    })
  }

  private async showQrWindow(): Promise<void> {
    if (this.qrWindow && !this.qrWindow.isDestroyed()) {
      if (!this.qrWindow.isVisible()) this.qrWindow.show()
      return
    }
    await this.prepareQrWindow(true)
  }

  private async prepareQrWindow(show: boolean): Promise<void> {
    if (this.qrWindow && !this.qrWindow.isDestroyed()) {
      if (show && !this.qrWindow.isVisible()) this.qrWindow.show()
      return
    }
    const parent = this.getMainWindow()
    if (!parent || parent.isDestroyed()) throw new Error('The Jarvis window is not available.')

    const window = new BrowserWindow({
      width: 620,
      height: 560,
      minWidth: 480,
      minHeight: 420,
      show: false,
      title: 'Connect WhatsApp',
      backgroundColor: '#10171d',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    })
    this.qrWindow = window
    this.closingQrWindow = false
    window.on('close', (event) => {
      if (this.closingQrWindow || this.state.status !== 'connected') return
      event.preventDefault()
      window.hide()
    })
    window.on('closed', () => {
      if (this.qrWindow === window) this.qrWindow = null
      if (this.closingQrWindow || this.state.status === 'connected') return
      void this.cancelPendingConnection().catch((error: unknown) => {
        console.error('Failed to close the WhatsApp connection.', error)
      })
    })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(LOADING_PAGE)}`)
    if (!window.isDestroyed()) {
      if (show) window.show()
    }
  }

  private closeQrWindow(): void {
    const window = this.qrWindow
    if (!window || window.isDestroyed()) return
    this.closingQrWindow = true
    window.close()
    this.qrWindow = null
  }

  private hideQrWindow(): void {
    if (this.qrWindow && !this.qrWindow.isDestroyed()) this.qrWindow.hide()
  }

  private async disposeClient(logout: boolean): Promise<void> {
    const client = this.client
    this.client = null
    this.clearConnectionTimeout()
    this.closeQrWindow()
    if (client) {
      if (logout) await client.logout()
      else await client.destroy()
    }
  }

  private async cancelPendingConnection(): Promise<void> {
    const client = this.client
    this.client = null
    this.clearConnectionTimeout()
    this.state = { status: 'disconnected' }
    this.publishState()
    if (client) await client.destroy()
  }

  private async hasSavedSession(): Promise<boolean> {
    try {
      await access(this.accountPath(SESSION_READY_FILE))
      return true
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return false
      }
      throw error
    }
  }

  private async clearSavedSessionMarker(): Promise<void> {
    await rm(this.accountPath(SESSION_READY_FILE), { force: true })
  }

  private startConnectionTimeout(client: InstanceType<typeof WhatsApp.Client>): void {
    this.clearConnectionTimeout()
    this.connectionTimeout = setTimeout(() => {
      if (this.client === client && this.state.status === 'connecting') {
        this.fail(
          new Error(
            'WhatsApp Web is taking too long to load. Check your internet connection and try again.'
          )
        )
      }
    }, 60_000)
  }

  private clearConnectionTimeout(): void {
    if (!this.connectionTimeout) return
    clearTimeout(this.connectionTimeout)
    this.connectionTimeout = null
  }

  private fail(error: unknown): void {
    const client = this.client
    this.client = null
    this.clearConnectionTimeout()
    this.state = {
      status: 'error',
      error: error instanceof Error ? error.message : String(error)
    }
    this.closeQrWindow()
    this.publishState()
    if (client) {
      void client.destroy().catch((destroyError: unknown) => {
        console.error('Failed to clean up the WhatsApp client.', destroyError)
      })
    }
  }

  private publishState(): void {
    this.callbacks.onConnectionState(this.getState())
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const COUNTRY_CALLING_CODES = new Set(
  `1 7 20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49
   51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86
   90 91 92 93 94 95 98
   211 212 213 216 218 220 221 222 223 224 225 226 227 228 229 230 231 232 233 234 235 236 237 238 239 240 241 242 243 244 245 246 247 248 249 250 251 252 253 254 255 256 257 258 260 261 262 263 264 265 266 267 268 269 290 291 297 298 299
   350 351 352 353 354 355 356 357 358 359 370 371 372 373 374 375 376 377 378 380 381 382 383 385 386 387 389 420 421 423
   500 501 502 503 504 505 506 507 508 509 590 591 592 593 594 595 596 597 598 599 670 672 673 674 675 676 677 678 679 680 681 682 683 685 686 687 688 689 690 691 692
   850 852 853 855 856 880 886 960 961 962 963 964 965 966 967 968 970 971 972 973 974 975 976 977 992 993 994 995 996 998`
    .trim()
    .split(/\s+/)
)

function isValidPhoneNumber(value: string): boolean {
  const digits = value.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15) return false

  const callingCode = [...COUNTRY_CALLING_CODES]
    .sort((left, right) => right.length - left.length)
    .find((code) => digits.startsWith(code))
  if (!callingCode) return false

  const nationalNumberLength = digits.length - callingCode.length
  if (callingCode === '1' || callingCode === '7') return nationalNumberLength === 10
  if (callingCode === '92') return nationalNumberLength >= 9 && nationalNumberLength <= 10
  return nationalNumberLength >= 5 && nationalNumberLength <= 12
}

function normalizeRecipient(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}
