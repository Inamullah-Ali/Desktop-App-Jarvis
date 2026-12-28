export function isSimpleLaunchAndTypeTask(message: string): boolean {
  const wordCount = message.trim().split(/\s+/).length
  return wordCount <= 24
    && /\b(open|launch|start|kholo|khol|chalao)\b/i.test(message)
    && /\b(type|write|enter|paste|likho|likhna|likh|dalo)\b/i.test(message)
}

export function getMaxChatRounds(message: string): number {
  return isSimpleLaunchAndTypeTask(message) ? 3 : 5
}
