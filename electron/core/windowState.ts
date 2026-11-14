import { BrowserWindow } from 'electron'

let keepJarvisMinimized = false

function getJarvisWindow(): BrowserWindow | null {
  return BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ?? null
}

export function isJarvisMinimizedByRequest(): boolean {
  return keepJarvisMinimized
}

export function setJarvisWindowState(state: 'minimize' | 'maximize'): string {
  const window = getJarvisWindow()
  if (!window) return 'Jarvice window abhi available nahi hai.'

  if (state === 'minimize') {
    keepJarvisMinimized = true
    window.minimize()
    return 'Jarvice window minimize hai. Aap ke "maximize" kehne tak minimized rahegi.'
  }

  keepJarvisMinimized = false
  if (window.isMinimized()) window.restore()
  window.maximize()
  window.show()
  window.focus()
  return 'Jarvice window maximize kar di hai.'
}

export function keepJarvisMinimizedForMedia(): void {
  keepJarvisMinimized = true
}
