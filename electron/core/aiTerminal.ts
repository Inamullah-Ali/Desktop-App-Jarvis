import { BrowserWindow } from 'electron'

export type AiTerminalStream = 'system' | 'stdout' | 'stderr'

export interface AiTerminalEntry {
  id: number
  time: string
  stream: AiTerminalStream
  text: string
}

const MAX_TERMINAL_ENTRIES = 1_000
let terminalVisible = false
let nextEntryId = 1
let entries: AiTerminalEntry[] = []

export function writeAiTerminal(stream: AiTerminalStream, text: string): void {
  if (!text) return
  const entry: AiTerminalEntry = {
    id: nextEntryId++,
    time: new Date().toLocaleTimeString(),
    stream,
    text,
  }
  entries = [...entries.slice(-(MAX_TERMINAL_ENTRIES - 1)), entry]
  if (!terminalVisible) return

  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      try {
        window.webContents.send('terminal-data', entry)
      } catch (error) {
        console.error('[aiTerminal] Could not send command output to the renderer:', error)
      }
    }
  }
}

export function setAiTerminalVisible(visible: boolean): {
  visible: boolean
  entries: AiTerminalEntry[]
} {
  terminalVisible = visible
  return { visible: terminalVisible, entries: [...entries] }
}

export function getAiTerminalState(): {
  visible: boolean
  entries: AiTerminalEntry[]
} {
  return { visible: terminalVisible, entries: [...entries] }
}

export function clearAiTerminal(): void {
  entries = []
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      try {
        window.webContents.send('ai-terminal:cleared')
      } catch (error) {
        console.error('[aiTerminal] Could not clear renderer terminal output:', error)
      }
    }
  }
}
