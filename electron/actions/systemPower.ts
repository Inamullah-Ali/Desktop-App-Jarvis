import { dialog } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import os from 'node:os'

const execFileAsync = promisify(execFile)

export const SHUTDOWN_COMPUTER_TOOL = {
  name: 'shutdown_computer',
  description:
    'Shuts down this Windows computer only when the user explicitly asks to shut down or turn off the computer. ' +
    'A native confirmation dialog must be accepted before shutdown is scheduled.',
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
}

export async function shutdownComputer(): Promise<string> {
  if (os.platform() !== 'win32') {
    return `Computer shutdown currently supports Windows only. Detected: ${os.platform()}`
  }

  const confirmation = await dialog.showMessageBox({
    type: 'warning',
    title: 'Shut down this computer?',
    message: 'Windows will begin shutting down in 30 seconds. Save your work before continuing.',
    buttons: ['Cancel', 'Shut down in 30 seconds'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })

  if (confirmation.response !== 1) return 'Computer shutdown cancelled.'

  try {
    await execFileAsync('shutdown.exe', ['/s', '/t', '30'], {
      timeout: 5_000,
      windowsHide: true,
    })
    return 'Computer shutdown scheduled in 30 seconds. Use shutdown /a to cancel it.'
  } catch (error: unknown) {
    console.error('[shutdown_computer] Could not schedule shutdown:', error)
    const message = error instanceof Error ? error.message : String(error)
    return `Computer shutdown could not be scheduled: ${message}`
  }
}
