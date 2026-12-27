export type WhatsAppConnectionStatus = 'disconnected' | 'connecting' | 'qr' | 'connected' | 'error'

export type WhatsAppConnectionState = {
  status: WhatsAppConnectionStatus
  error?: string
}

export type WhatsAppNotification = {
  id: string
  messageId: string
  chatId: string
  senderId: string
  sender: string
  chatName: string
  message: string
  messageTimestamp?: number
  isUnknown?: boolean
  isSpam?: boolean
  isImportant?: boolean
  needsReply?: boolean
  requiresConfirmation?: boolean
  analysisComplete?: boolean
  draftReply?: string
  draftError?: string
}

export type WhatsAppMonitorState = {
  enabled: boolean
  groupsEnabled: boolean
  channelsEnabled: boolean
  notifications: WhatsAppNotification[]
  error?: string
}

export type WhatsAppMonitorCategory = 'groups' | 'channels'

export type WhatsAppNotificationAction = 'analyze' | 'confirm' | 'send' | 'ignore'
