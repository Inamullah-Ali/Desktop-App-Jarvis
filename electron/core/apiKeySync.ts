import { createDecipheriv, createCipheriv, randomBytes, scrypt } from 'node:crypto'

export type ApiKeySyncSnapshot = {
  version: 1
  geminiConfigurations: Array<{
    id: string
    label: string
    accountLabel: string
    projectLabel: string
    apiKey: string
  }>
  activeGeminiConfigurationId: string | null
  openaiApiKey: string | null
  chatProvider: 'gemini' | 'openai' | null
}

export type EncryptedApiKeySyncSnapshot = {
  version: 1
  salt: string
  iv: string
  authTag: string
  ciphertext: string
}

const MAX_SNAPSHOT_SIZE = 1_000_000

function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(passphrase, salt, 32, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength
}

function isBase64(value: unknown): value is string {
  return typeof value === 'string'
    && value.length % 4 === 0
    && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
}

export function isApiKeySyncSnapshot(value: unknown): value is ApiKeySyncSnapshot {
  if (typeof value !== 'object' || value === null) return false
  const snapshot = value as Record<string, unknown>
  if (
    snapshot.version !== 1
    || !Array.isArray(snapshot.geminiConfigurations)
    || snapshot.geminiConfigurations.length > 50
    || !(snapshot.activeGeminiConfigurationId === null || isBoundedString(snapshot.activeGeminiConfigurationId, 100))
    || !(snapshot.openaiApiKey === null || (typeof snapshot.openaiApiKey === 'string' && snapshot.openaiApiKey.length >= 10 && snapshot.openaiApiKey.length <= 4096))
    || !(snapshot.chatProvider === null || snapshot.chatProvider === 'gemini' || snapshot.chatProvider === 'openai')
  ) {
    return false
  }

  const ids = new Set<string>()
  for (const value of snapshot.geminiConfigurations) {
    if (typeof value !== 'object' || value === null) return false
    const configuration = value as Record<string, unknown>
    if (
      !isBoundedString(configuration.id, 100)
      || !configuration.id
      || ids.has(configuration.id)
      || !isBoundedString(configuration.label, 80)
      || !isBoundedString(configuration.accountLabel, 80)
      || !isBoundedString(configuration.projectLabel, 80)
      || typeof configuration.apiKey !== 'string'
      || configuration.apiKey.length < 20
      || configuration.apiKey.length > 4096
    ) {
      return false
    }
    ids.add(configuration.id)
  }

  if (ids.size > 0 && (
    typeof snapshot.activeGeminiConfigurationId !== 'string'
    || !ids.has(snapshot.activeGeminiConfigurationId)
  )) {
    return false
  }
  if (snapshot.chatProvider === 'gemini' && ids.size === 0) return false
  if (snapshot.chatProvider === 'openai' && typeof snapshot.openaiApiKey !== 'string') return false
  return ids.size > 0 || typeof snapshot.openaiApiKey === 'string'
}

function requirePassphrase(passphrase: string): void {
  if (typeof passphrase !== 'string' || passphrase.trim().length < 12 || passphrase.length > 1024) {
    throw new Error('The API sync passphrase must be at least 12 characters.')
  }
}

function isEncryptedSnapshot(value: unknown): value is EncryptedApiKeySyncSnapshot {
  if (typeof value !== 'object' || value === null) return false
  const snapshot = value as Record<string, unknown>
  return snapshot.version === 1
    && isBase64(snapshot.salt)
    && Buffer.from(snapshot.salt, 'base64').length === 16
    && isBase64(snapshot.iv)
    && Buffer.from(snapshot.iv, 'base64').length === 12
    && isBase64(snapshot.authTag)
    && Buffer.from(snapshot.authTag, 'base64').length === 16
    && isBase64(snapshot.ciphertext)
    && snapshot.ciphertext.length > 0
    && snapshot.ciphertext.length <= MAX_SNAPSHOT_SIZE
}

export async function encryptApiKeySyncSnapshot(
  snapshot: ApiKeySyncSnapshot,
  passphrase: string,
): Promise<EncryptedApiKeySyncSnapshot> {
  requirePassphrase(passphrase)
  if (!isApiKeySyncSnapshot(snapshot)) throw new Error('The API key sync data is invalid.')

  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await deriveKey(passphrase, salt)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(snapshot), 'utf8'),
    cipher.final(),
  ])
  return {
    version: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

export async function decryptApiKeySyncSnapshot(
  encrypted: unknown,
  passphrase: string,
): Promise<ApiKeySyncSnapshot> {
  requirePassphrase(passphrase)
  if (!isEncryptedSnapshot(encrypted)) throw new Error('The encrypted API key sync data is invalid.')

  try {
    const key = await deriveKey(passphrase, Buffer.from(encrypted.salt, 'base64'))
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(encrypted.iv, 'base64'),
    )
    decipher.setAuthTag(Buffer.from(encrypted.authTag, 'base64'))
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(encrypted.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8')
    const snapshot: unknown = JSON.parse(plaintext)
    if (!isApiKeySyncSnapshot(snapshot)) {
      throw new Error('The decrypted API key sync data is invalid.')
    }
    return snapshot
  } catch (error) {
    if (error instanceof Error && error.message === 'The decrypted API key sync data is invalid.') {
      throw error
    }
    throw new Error('The API sync passphrase is incorrect or the cloud data is damaged.')
  }
}
