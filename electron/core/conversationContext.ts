export interface ConversationHistoryEntry {
  role: 'user' | 'assistant'
  content: string
}

export function formatLiveConversationHistory(
  history: readonly ConversationHistoryEntry[]
): string[] {
  return history.slice(-20).map((message) => {
    const role = message.role === 'user' ? 'User' : 'Assistant'
    return `${role}: ${message.content.trim().slice(-1_200)}`
  })
}

const STANDALONE_GREETING =
  /^(?:(?:hi|hello|hey|heya|salam|salaam|assalamu alaikum|namaste|سلام|السلام علیکم|ہیلو)(?:\s+(?:jarvis|jarvice))?)(?:\s+(?:how are you|are you there|kaise hain|kya haal hai))?$/i

export function isStandaloneGreeting(message: string): boolean {
  return STANDALONE_GREETING.test(
    message
      .trim()
      .toLocaleLowerCase()
      .replace(/[,.!?؟،]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

export function historyForCurrentRequest<T extends ConversationHistoryEntry>(
  history: readonly T[],
  currentMessage: string
): readonly T[] {
  if (!isStandaloneGreeting(currentMessage)) return history
  const latest = history[history.length - 1]
  return latest?.role === 'user' && latest.content.trim() === currentMessage.trim()
    ? [latest]
    : []
}
