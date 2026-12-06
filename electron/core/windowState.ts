import { BrowserWindow } from 'electron'

function getJarvisWindow(): BrowserWindow | null {
  return BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ?? null
}

export function setJarvisWindowState(state: 'minimize' | 'maximize'): string {
  const window = getJarvisWindow()
  if (!window) return 'Jarvice window abhi available nahi hai.'

  if (state === 'minimize') {
    window.minimize()
    return 'Jarvice window minimize kar di hai.'
  }

  if (window.isMinimized()) window.restore()
  window.maximize()
  window.show()
  window.focus()
  return 'Jarvice window maximize kar di hai.'
}
