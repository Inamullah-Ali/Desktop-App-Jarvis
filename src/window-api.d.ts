import type {
  ChatResponse,
  WebAgentBrowser,
  WebAgentBrowserSettings,
  WebAgentInteraction,
  WebAgentInputValue,
  WebAgentPromptAnswer,
  WebAgentStatus,
  DesktopAgentEvent,
  ChatStreamEvent,
  ChatTaskProgress
} from './types/webAgent'
import type { GmailConnectionStatus } from './types/gmail'
import type { EmailMonitorState } from './types/emailMonitor'
import type { InternetStatus } from './types/internet'
import type {
  WhatsAppConnectionState,
  WhatsAppMonitorCategory,
  WhatsAppMonitorState,
  WhatsAppNotificationAction
} from './types/whatsapp'

type ChatTurn = { role: 'user' | 'model'; text: string }

interface DesktopApi {
  getApiKeyStatus(): Promise<{ configured: boolean }>
  getCreditOptimizationSetting(): Promise<{ enabled: boolean }>
  setCreditOptimizationEnabled(enabled: boolean): Promise<{ enabled: boolean }>
  saveApiKey(key: string): Promise<{ configured: boolean }>
  testApiKey(key?: string): Promise<{ message: string }>
  getGmailStatus(): Promise<GmailConnectionStatus>
  getInternetStatus(forceConnectivityCheck?: boolean): Promise<InternetStatus>
  getWhatsAppStatus(): Promise<WhatsAppConnectionState>
  connectWhatsApp(): Promise<WhatsAppConnectionState>
  showWhatsAppWindow(): Promise<void>
  chooseWhatsAppRecipient(promptId: string, optionId: string): Promise<{ recipient: string }>
  cancelWhatsAppRecipientChoice(promptId: string): Promise<{ cancelled: true }>
  disconnectWhatsApp(): Promise<WhatsAppConnectionState>
  getWhatsAppMonitorState(): Promise<WhatsAppMonitorState>
  setWhatsAppMonitorEnabled(enabled: boolean): Promise<WhatsAppMonitorState>
  setWhatsAppMonitorCategoryEnabled(category: WhatsAppMonitorCategory, enabled: boolean): Promise<WhatsAppMonitorState>
  actOnWhatsAppNotification(notificationId: string, action: WhatsAppNotificationAction, editedReply?: string): Promise<WhatsAppMonitorState>
  onWhatsAppStatus(callback: (state: WhatsAppConnectionState) => void): () => void
  onWhatsAppMonitorState(callback: (state: WhatsAppMonitorState) => void): () => void
  connectGmail(): Promise<GmailConnectionStatus>
  disconnectGmail(): Promise<{ disconnected: true }>
  getEmailMonitorState(): Promise<EmailMonitorState>
  setEmailMonitorEnabled(enabled: boolean): Promise<EmailMonitorState>
  actOnEmailNotification(notificationId: string, action: 'send' | 'ignore', editedReply?: string): Promise<EmailMonitorState>
  onEmailMonitorState(callback: (state: EmailMonitorState) => void): () => void
  onWebAgentAutoContinue(callback: (conversationId: string, response: ChatResponse) => void): () => void
  sendChat(conversationId: string, turns: ChatTurn[], streamId: string, inputMode?: 'text' | 'voice'): Promise<ChatResponse>
  onChatStream(callback: (event: ChatStreamEvent) => void): () => void
  onChatTaskProgress(callback: (conversationId: string, progress: ChatTaskProgress) => void): () => void
  continueWebAgent(conversationId: string, turns: ChatTurn[], action: 'submit' | 'done' | 'choice', values?: WebAgentInputValue[], choice?: string, streamId?: string): Promise<ChatResponse>
  stopWebAgent(conversationId: string): Promise<{ status: 'stopped' }>
  answerWebAgentPrompt(promptId: string, answer: WebAgentPromptAnswer): Promise<void>
  getWebAgentStatus(): Promise<WebAgentStatus>
  getWebAgentBrowserSettings(): Promise<WebAgentBrowserSettings>
  setPreferredWebAgentBrowser(browser: WebAgentBrowser): Promise<WebAgentBrowserSettings>
  enableWebAgent(browser: WebAgentBrowser): Promise<{ status: WebAgentStatus }>
  openWebAgentExtensionsPage(browser: WebAgentBrowser): Promise<void>
  openBundledExtensionFolder(): Promise<void>
  onWebAgentStatus(callback: (status: WebAgentStatus) => void): () => void
  onWebAgentPrompt(callback: (conversationId: string, interaction: WebAgentInteraction) => void): () => void
  onWebAgentPromptClosed(callback: (conversationId: string, promptId: string) => void): () => void
  onDesktopAgentEvent(callback: (event: DesktopAgentEvent) => void): () => void
  onComputerConfirmationRequest?(callback: (request: {
    id: string
    summary: string
    reason: string
    countdown_s: number
  }) => void): () => void
  onComputerConfirmationClosed?(callback: (payload: { id: string }) => void): () => void
}

declare global {
  interface Window {
    api: DesktopApi
  }
}

export {}
