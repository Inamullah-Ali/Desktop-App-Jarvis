import type { ChatResponse, WebAgentInteraction } from '../../src/types/webAgent'

export const LIVE_WEB_AGENT_TASK_TOOL_NAME = 'web_agent_task'
export const LIVE_WEB_AGENT_CONTINUE_TOOL_NAME = 'web_agent_continue'

const KNOWN_WEBSITE_TERMS =
  /\b(?:browser|chrome|edge|website|webpage|web\s+page|internet|online|daraz|youtube|amazon|google|gmail|facebook|instagram|linkedin|ebay|etsy|reddit|tiktok|walmart|zillow|wikipedia|bing|maps|github|chatgpt|deepseek)\b/i
const WEB_AGENT_ROUTED_TOOL_NAMES = new Set([
  'google_search',
  'web_search',
  'distance_search',
  'shopping_search',
])

export type BrowserAppControlRequest = {
  toolName: 'open_app' | 'close_app'
  appName: 'Chrome' | 'Edge'
}

const BROWSER_APP_NAME = '(?:(?:google|microsoft)\\s+)?(?:chrome|edge|browser)(?:\\s+browser)?'
const OPEN_BROWSER_APP =
  '(?:open(?:\\s+(?:please|kro|karo))?|launch|start(?:\\s+(?:kro|karo))?|run|khol(?:o|na)?(?:\\s+do)?|kholo|chalao)'
const CLOSE_BROWSER_APP =
  '(?:close(?:\\s+(?:please|kro|karo))?|quit|exit|band(?:\\s+(?:kro|karo|kar\\s+do))?)'

export function getBrowserAppControlRequest(message: string): BrowserAppControlRequest | null {
  const normalized = message
    .trim()
    .replace(/^[,!.?;:\s]+|[,!.?;:\s]+$/g, '')
    .replace(/^(?:(?:hey\s+)?jarvis|please|sir|ab(?:hi)?|phir|now|okay|ok|toh)\s+/i, '')
    .replace(/\s+/g, ' ')

  const browserFirst = new RegExp(
    `^${BROWSER_APP_NAME}\\s+(?<open>${OPEN_BROWSER_APP})$|^${BROWSER_APP_NAME}\\s+(?<close>${CLOSE_BROWSER_APP})$`,
    'i',
  ).exec(normalized)
  const actionFirst = new RegExp(
    `^(?<open>${OPEN_BROWSER_APP})\\s+${BROWSER_APP_NAME}$|^(?<close>${CLOSE_BROWSER_APP})\\s+${BROWSER_APP_NAME}$`,
    'i',
  ).exec(normalized)
  const match = browserFirst ?? actionFirst
  if (!match?.groups) return null

  const appName = /\b(?:edge|microsoft)\b/i.test(normalized) ? 'Edge' : 'Chrome'
  return { toolName: match.groups.open ? 'open_app' : 'close_app', appName }
}

export function isLikelyWebAgentRequest(message: string): boolean {
  if (getBrowserAppControlRequest(message)) return false
  if (/https?:\/\//i.test(message) || KNOWN_WEBSITE_TERMS.test(message)) return true

  const normalized = message.trim()
  if (!normalized) return false
  if (/\bwhat\s+is\s+in\s+(?:this|that|the)\s+(?:image|picture|photo)\b/i.test(normalized)) {
    return false
  }
  if (
    /\b(?:search|find)\b.{0,40}\b(?:my\s+)?(?:files?|folders?|documents?|code|project|workspace)\b/i.test(normalized) ||
    /\b(?:my\s+)?(?:files?|folders?|documents?|code|project|workspace)\b.{0,40}\b(?:search|find)\b/i.test(normalized)
  ) {
    return false
  }
  if (/\b(?:weather|mausam|forecast|temperature|news|headlines|kh[a]?brein|time|date|deep research|research report)\b/i.test(normalized)) {
    return false
  }

  return (
    /\b(?:search|google|look\s*up|research|find\s+(?:out|information|info|details|facts)|search\s+karo|search\s+kro|dhundo)\b/i.test(normalized) ||
    /\b(?:tell\s+me\s+about|what\s+is|what\s+are|who\s+is|who\s+are|where\s+is|when\s+did|how\s+does)\b/i.test(normalized) ||
    /\b(?:shopping|product|price|buy|daraz|under\s+\d+)\b/i.test(normalized) ||
    /\b(?:distance|directions|route|travel\s+time)\b/i.test(normalized) ||
    /\b(?:maloomat|malumat|tafseelat|maqamat|attractions|tourist\s+spots)\b/i.test(normalized) ||
    /\b(?:\w+\s+ke\s+bare\s+mein|\w+\s+ki\s+maloomat)\b/i.test(normalized) ||
    /\b(?:latest|current|recent|today|this\s+week|this\s+month|right\s+now)\b/i.test(normalized) ||
    /\b(?:show|find|search|look\s+for)\b.{0,40}\b(?:images?|pictures?|photos?|wallpapers?)\b/i.test(normalized) ||
    /\b(?:images?|pictures?|photos?|wallpapers?)\s+(?:of|for)\b/i.test(normalized)
  )
}

export function isWebAgentRoutedToolName(toolName: string): boolean {
  return WEB_AGENT_ROUTED_TOOL_NAMES.has(toolName)
}

export function getWebAgentTaskForToolCall(
  toolName: string,
  args: Record<string, unknown>,
  userMessage: string,
): string | null {
  if (toolName === 'open_app') {
    const appName = typeof args.app_name === 'string' ? args.app_name.trim() : ''
    if (/^(?:google\s+)?chrome$|^(?:microsoft\s+)?edge$/i.test(appName)) return null
    if (
      appName &&
      (/https?:\/\//i.test(appName) || KNOWN_WEBSITE_TERMS.test(appName) || /(?:^|\s)(?:[a-z\d-]+\.)+[a-z]{2,}(?:\/\S*)?$/i.test(appName))
    ) {
      return userMessage.trim() || `Open ${appName} in the browser.`
    }
    return null
  }

  if (
    (toolName === 'youtube_search' || toolName === 'image_search') &&
    args.download === true
  ) {
    return null
  }

  if (
    !WEB_AGENT_ROUTED_TOOL_NAMES.has(toolName) &&
    toolName !== 'youtube_search' &&
    toolName !== 'image_search'
  ) {
    return null
  }

  const request = userMessage.trim()
  if (request) return request

  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (toolName === 'distance_search') {
    const origin = typeof args.origin === 'string' ? args.origin.trim() : ''
    const destination = typeof args.destination === 'string' ? args.destination.trim() : ''
    return origin && destination
      ? `Find the route, distance, and travel time from ${origin} to ${destination}.`
      : null
  }
  if (!query) return null
  if (toolName === 'youtube_search') {
    return args.playVideo === true
      ? `Search YouTube for "${query}" and play the most relevant result.`
      : `Search YouTube for "${query}" and report the most relevant results.`
  }
  if (toolName === 'image_search') return `Search the web for images of "${query}".`
  if (toolName === 'shopping_search') return `Search the web for "${query}" products and prices.`
  return `Search the web for "${query}".`
}

export const LIVE_WEB_AGENT_TOOLS = [
  {
    name: LIVE_WEB_AGENT_TASK_TOOL_NAME,
    description:
      'Run a website or browser task through the same step-by-step Web Agent used by Text Chat. Pass the complete original user request.',
    parameters: {
      type: 'OBJECT',
      properties: {
        task: { type: 'STRING', description: 'The complete website task requested by the user.' },
      },
      required: ['task'],
    },
  },
  {
    name: LIVE_WEB_AGENT_CONTINUE_TOOL_NAME,
    description:
      'Resume a paused Web Agent task after the user completes a manual browser step or chooses an on-screen option. Never include passwords or one-time codes.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['done', 'choice'] },
        choice: { type: 'STRING', description: 'The exact option chosen by the user, when action is choice.' },
      },
      required: ['action'],
    },
  },
] as const

type ChatTurn = { role: 'user' | 'model'; text: string }
type WebAgentHandlers = {
  handleWebChatSend(input: unknown): Promise<ChatResponse>
  handleWebAgentContinue(input: unknown): Promise<ChatResponse>
}

type PendingVoiceTask = {
  interaction: WebAgentInteraction
  turns: ChatTurn[]
}

export type LiveWebAgentExecutor = {
  execute(toolName: string, args: Record<string, unknown>, userMessage: string): Promise<string>
  hasPendingTask(): boolean
  observeExternalResponse(response: ChatResponse): void
  observePromptAnswer(): void
  reset(): void
}

function responseForVoice(response: ChatResponse): string {
  const text = response.text.trim() || 'The Web Agent returned no response.'
  const interaction = response.interaction
  if (!interaction) return text

  if (interaction.type === 'user_input_required') {
    return `${text} Please complete the sign-in directly in the browser or use the secure Jarvis card. Never say a password or one-time code aloud. When finished, say "done".`
  }
  if (interaction.type === 'manual_action_required') {
    return `${text} Complete this step directly in the browser, then say "done".`
  }
  if (interaction.type === 'choice_required') {
    return `${text} Choose an option in Jarvis or tell me the exact option you want.`
  }
  if (interaction.type === 'approval_required' || interaction.type === 'ask_user_required') {
    return `${text} A prompt is available in Jarvis. Respond to it there; do not share passwords or one-time codes aloud.`
  }
  return text
}

function canContinueByVoice(interaction: WebAgentInteraction, action: unknown): boolean {
  if (
    (interaction.type === 'user_input_required' || interaction.type === 'manual_action_required')
    && action === 'done'
  ) {
    return true
  }
  return interaction.type === 'choice_required' && action === 'choice'
}

export function createLiveWebAgentExecutor(
  conversationId: string,
  handlers: WebAgentHandlers,
  onResponse: (response: ChatResponse) => void,
): LiveWebAgentExecutor {
  let pendingTask: PendingVoiceTask | null = null

  const updatePendingTask = (response: ChatResponse, turns: ChatTurn[]) => {
    pendingTask = response.interaction ? { interaction: response.interaction, turns } : null
  }
  const publishResponse = (response: ChatResponse) => {
    if (
      response.interaction?.type !== 'approval_required'
      && response.interaction?.type !== 'ask_user_required'
    ) {
      onResponse(response)
    }
  }

  return {
    async execute(toolName, args, userMessage) {
      if (toolName === LIVE_WEB_AGENT_TASK_TOOL_NAME) {
        if (pendingTask) {
          return 'A Web Agent task is paused. Complete its browser step or respond to its Jarvis prompt before starting another website task.'
        }
        const task =
          userMessage.trim() ||
          (typeof args.task === 'string' ? args.task.trim() : '')
        if (!task) throw new Error("The Web Agent needs the user's website task.")
        const turns: ChatTurn[] = [{ role: 'user', text: task }]
        const response = await handlers.handleWebChatSend({ conversationId, turns })
        updatePendingTask(response, turns)
        publishResponse(response)
        return responseForVoice(response)
      }

      if (toolName !== LIVE_WEB_AGENT_CONTINUE_TOOL_NAME) {
        throw new Error(`Unsupported Live Web Agent tool: ${toolName}`)
      }

      const pending = pendingTask
      if (!pending) return 'There is no paused Web Agent task to continue.'
      const action = args.action
      if (!canContinueByVoice(pending.interaction, action)) {
        return 'This Web Agent step must be completed through its on-screen Jarvis prompt. Do not provide credentials or one-time codes by voice.'
      }
      if (
        action === 'choice' &&
        (typeof args.choice !== 'string' || !args.choice.trim())
      ) {
        return 'The selected option is missing. Ask the user which listed option they want.'
      }

      const turns: ChatTurn[] = [
        ...pending.turns,
        { role: 'user', text: userMessage.trim() || 'Continue the task.' },
      ]
      const response = await handlers.handleWebAgentContinue({
        conversationId,
        turns,
        action,
        ...(action === 'choice' ? { choice: args.choice } : {}),
      })
      updatePendingTask(response, turns)
      publishResponse(response)
      return responseForVoice(response)
    },
    hasPendingTask() {
      return pendingTask !== null
    },
    observeExternalResponse(response) {
      updatePendingTask(response, pendingTask?.turns ?? [])
    },
    observePromptAnswer() {
      pendingTask = null
    },
    reset() {
      pendingTask = null
    },
  }
}
