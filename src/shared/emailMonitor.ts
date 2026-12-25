export type EmailMonitorNotification = {
  id: string
  emailId: string
  gmailAccount: string
  from: string
  subject: string
  snippet: string
  receivedAt?: number
  isSpam?: boolean
  draftId?: string
  draftReply?: string
  recipient?: string
  threadId?: string
  draftError?: string
}

export type EmailMonitorState = {
  connected: boolean
  enabled: boolean
  lastCheckedAt: number | null
  notifications: EmailMonitorNotification[]
  error?: string
}
