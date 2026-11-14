import fs from 'node:fs'
import path from 'node:path'
import { getAccountDataDirectory } from './accountData'

let activeUserId: string | null = null

export function setDownloadHistoryAccount(userId: string | null): void {
  activeUserId = userId
}

function getHistoryFile(): string | null {
  return activeUserId
    ? path.join(getAccountDataDirectory(activeUserId), 'download_history.json')
    : null
}

export function saveDownloadHistory(history: any[]) {
  const historyFile = getHistoryFile()
  if (!historyFile) throw new Error('Cannot save download history without an active account.')
  try {
    // Sirf last 100 downloads save karein taake file bari na ho
    const recent = history.slice(0, 100)
    fs.mkdirSync(path.dirname(historyFile), { recursive: true })
    fs.writeFileSync(historyFile, JSON.stringify(recent, null, 2), 'utf-8')
  } catch (e) {
    console.error('[DownloadHistory] Save failed:', e)
  }
}

export function loadDownloadHistory(): any[] {
  const historyFile = getHistoryFile()
  if (!historyFile) return []
  try {
    if (fs.existsSync(historyFile)) {
      const data = fs.readFileSync(historyFile, 'utf-8')
      return JSON.parse(data)
    }
  } catch (e) {
    console.error('[DownloadHistory] Load failed:', e)
  }
  return []
}