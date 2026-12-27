export type WebAgentStatus =
  'disconnected' | 'connecting' | 'reconnecting' | 'connected' | 'working'
export type WebAgentTaskStatus = 'idle' | 'working' | 'waiting_for_input' | 'completed' | 'stopped'
export type WebAgentBrowser = 'edge' | 'chrome'
export type WebAgentBrowserAvailability = Record<WebAgentBrowser, boolean>

export type WebAgentBrowserSettings = {
  available: WebAgentBrowserAvailability
  preferred: WebAgentBrowser
}

export type SavedLoginSummary = {
  id: string
  platform: string
  account: string
}

export type SaveLoginCredentialInput = {
  id?: string
  platform: string
  account: string
  password: string
}

export type WebAgentInputTarget = { ref: string }

export type WebAgentInputField = {
  key: string
  label: string
  type: 'text' | 'email' | 'tel' | 'password' | 'otp'
  target: WebAgentInputTarget
  required?: boolean
}

export type WebAgentInteraction =
  | {
      type: 'whatsapp_recipient_choice'
      promptId: string
      question: string
      message: string
      options: Array<{
        id: string
        name: string
        number: string
        numberType: 'phone' | 'lid'
        matchType: 'exact' | 'partial'
      }>
      error?: string
    }
  | {
      type: 'user_input_required'
      fields: WebAgentInputField[]
      url: string
      message?: string
    }
  | {
      type: 'manual_action_required'
      reason: string
      url: string
    }
  | {
      type: 'approval_required'
      promptId: string
      category: string
      action: string
      target: string
      reason: string
      site: string
      url: string
      canRemember?: boolean
    }
  | {
      type: 'ask_user_required'
      promptId: string
      kind: 'input' | 'takeover'
      message: string
      url: string
    }
  | {
      type: 'choice_required'
      options: string[]
      message: string
      url: string
    }

export type WebAgentInputValue = {
  target: WebAgentInputTarget
  value: string
}

export type WebAgentPromptAnswer =
  | 'approve'
  | 'approve-remember'
  | 'decline'
  | { outcome: 'continue'; data?: string }
  | { outcome: 'cancel' }

export type ChatResponse = {
  text: string
  interaction?: WebAgentInteraction
}

export type ChatStreamEvent = {
  conversationId: string
  requestId: string
  text: string
}

export type ChatTaskProgress = {
  taskIndex: number
  taskCount: number
  task: string
  result: string
}

export type DesktopAgentEvent =
  | {
      type: 'frame'
      conversationId: string
      seq: number
      width: number
      height: number
      changed: boolean
      diff: number
    }
  | { type: 'command'; conversationId: string; turn: number; command: string }
  | { type: 'rejected'; conversationId: string; raw: string; reason: string }
  | {
      type: 'safety'
      conversationId: string
      command: string
      action: 'allow' | 'confirm' | 'deny'
      reason: string
      risk: number | null
    }
  | { type: 'done'; conversationId: string; summary: string }
  | { type: 'error'; conversationId: string; error: string }
