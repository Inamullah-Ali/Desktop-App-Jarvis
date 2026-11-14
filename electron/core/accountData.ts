import path from 'node:path'
import { app } from 'electron'

export function getAccountDataDirectory(userId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(userId)) {
    throw new Error('Invalid account ID for local data storage.')
  }
  return path.join(app.getPath('userData'), 'accounts', userId)
}
