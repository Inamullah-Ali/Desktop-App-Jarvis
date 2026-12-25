import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, safeStorage, shell } from 'electron'
import { google, type gmail_v1 } from 'googleapis'
import { CodeChallengeMethod, type Credentials } from 'google-auth-library'
import type { GmailConnectionStatus } from '../../src/shared/gmail'

const TOKEN_STORE_FILE = 'gmail-tokens.bin'
const LOCAL_ACCOUNT_ID_FILE = 'local-account-id'
const LOOPBACK_HOST = '127.0.0.1'
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000
const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.send'
]

type StoredGmailAccount = {
  email: string
  tokens: Credentials
}

type GmailTokenStore = Record<string, StoredGmailAccount>

const pendingConnections = new Map<string, Promise<GmailConnectionStatus>>()
let tokenStoreWrite = Promise.resolve()

function validateUserId(userId: string): void {
  if (
    !/^[\w.:-]{1,128}$/.test(userId) ||
    userId === '__proto__' ||
    userId === 'constructor' ||
    userId === 'prototype'
  ) {
    throw new Error('The local Gmail account identifier is invalid.')
  }
}

export async function getLocalAccountId(): Promise<string> {
  const path = join(app.getPath('userData'), LOCAL_ACCOUNT_ID_FILE)
  try {
    const storedId = (await readFile(path, 'utf8')).trim()
    validateUserId(storedId)
    return storedId
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }

  const id = randomUUID()
  try {
    await writeFile(path, id, { flag: 'wx' })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') {
      return (await readFile(path, 'utf8')).trim()
    }
    throw error
  }
  return id
}

export async function getGmailStatus(userId: string): Promise<GmailConnectionStatus> {
  validateUserId(userId)
  const account = (await readTokenStore())[userId]
  return account ? { connected: true, email: account.email } : { connected: false }
}

export function connectGmail(userId: string): Promise<GmailConnectionStatus> {
  validateUserId(userId)
  const pending = pendingConnections.get(userId)
  if (pending) return pending

  const connection = connectGmailInteractive(userId).finally(() => {
    pendingConnections.delete(userId)
  })
  pendingConnections.set(userId, connection)
  return connection
}

async function connectGmailInteractive(userId: string): Promise<GmailConnectionStatus> {
  const { clientId, clientSecret } = oauthConfiguration()
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure Gmail token storage is unavailable on this system.')
  }

  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error)
    server.once('error', onError)
    server.listen(0, LOOPBACK_HOST, () => {
      server.removeListener('error', onError)
      resolve()
    })
  })

  try {
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Could not start the local Gmail authorization callback.')
    }

    const redirectUri = `http://${LOOPBACK_HOST}:${address.port}/oauth2callback`
    const oauth = new google.auth.OAuth2(clientId, clientSecret, redirectUri)
    const state = randomBytes(32).toString('hex')
    const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync()
    if (!codeChallenge) throw new Error('Could not secure the Gmail authorization flow.')
    const callback = waitForAuthorizationCode(server, state)
    void callback.promise.catch(() => {})
    const authUrl = oauth.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: GMAIL_SCOPES,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256
    })

    try {
      await shell.openExternal(authUrl)
    } catch (error) {
      callback.cancel(new Error('Could not open the system browser for Gmail authorization.'))
      await callback.promise.catch(() => {})
      throw new Error('Could not open the system browser for Gmail authorization.', {
        cause: error
      })
    }
    const code = await callback.promise
    const { tokens } = await oauth.getToken({ code, codeVerifier })
    const existing = (await readTokenStore())[userId]
    if (!tokens.refresh_token && existing?.tokens.refresh_token) {
      tokens.refresh_token = existing.tokens.refresh_token
    }
    if (!tokens.refresh_token) {
      throw new Error(
        'Google did not provide a refresh token. Disconnect Gmail in Settings and try connecting again.'
      )
    }
    oauth.setCredentials(tokens)
    const gmail = google.gmail({ version: 'v1', auth: oauth })
    const { data: profile } = await gmail.users.getProfile({ userId: 'me' })
    const email = profile.emailAddress
    if (!email) throw new Error('Google did not return the Gmail account address.')

    await updateTokenStore((store) => {
      store[userId] = { email, tokens }
    })
    return { connected: true, email }
  } finally {
    await closeServer(server)
  }
}

function waitForAuthorizationCode(
  server: Server,
  expectedState: string
): { promise: Promise<string>; cancel: (error: Error) => void } {
  let cancel: (error: Error) => void = () => {}
  const promise = new Promise<string>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(
      () => finish(new Error('Gmail authorization timed out.')),
      CALLBACK_TIMEOUT_MS
    )
    const finish = (error: Error | null, code?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (error) reject(error)
      else if (code) resolve(code)
      else reject(new Error('Google did not return an authorization code.'))
    }
    cancel = (error) => finish(error)

    server.on('request', (request, response) => {
      let requestUrl: URL
      try {
        requestUrl = new URL(request.url ?? '/', `http://${LOOPBACK_HOST}`)
      } catch {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Invalid Gmail authorization callback.')
        return
      }
      if (request.method !== 'GET' || requestUrl.pathname !== '/oauth2callback') {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Not found.')
        return
      }
      if (settled) {
        response.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('This Gmail authorization request has expired.')
        return
      }

      const returnedState = requestUrl.searchParams.get('state') ?? ''
      const expected = Buffer.from(expectedState)
      const returned = Buffer.from(returnedState)
      if (expected.length !== returned.length || !timingSafeEqual(expected, returned)) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Gmail authorization could not be verified. Return to Jarvis and try again.')
        finish(new Error('Gmail authorization state validation failed.'))
        return
      }

      const providerError = requestUrl.searchParams.get('error')
      if (providerError) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Gmail authorization was not completed. You may close this window.')
        finish(new Error(`Google authorization failed: ${providerError.slice(0, 100)}`))
        return
      }

      const code = requestUrl.searchParams.get('code')
      if (!code) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end('Google did not return an authorization code. Return to Jarvis and try again.')
        finish(new Error('Google did not return an authorization code.'))
        return
      }

      response.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store'
      })
      response.end('Gmail connected. You can close this window and return to Jarvis.')
      finish(null, code)
    })
  })
  return { promise, cancel }
}

export async function getGmailClient(userId: string): Promise<gmail_v1.Gmail> {
  validateUserId(userId)
  const account = (await readTokenStore())[userId]
  if (!account) throw new Error('Connect Gmail in Settings before using Gmail tools.')
  const { clientId, clientSecret } = oauthConfiguration()
  const oauth = new google.auth.OAuth2(clientId, clientSecret)
  oauth.setCredentials(account.tokens)
  oauth.on('tokens', (tokens) => {
    void updateTokenStore((store) => {
      const current = store[userId]
      if (current) current.tokens = { ...current.tokens, ...tokens }
    }).catch(() => {
      console.error('Could not securely save refreshed Gmail authorization tokens.')
    })
  })
  return google.gmail({ version: 'v1', auth: oauth })
}

export async function disconnectGmail(userId: string): Promise<{ disconnected: true }> {
  validateUserId(userId)
  await updateTokenStore((store) => {
    delete store[userId]
  })
  return { disconnected: true }
}

function oauthConfiguration(): { clientId: string; clientSecret: string } {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim()
  if (
    !clientId ||
    !clientSecret ||
    clientId === 'your_client_id_here' ||
    clientSecret === 'your_client_secret_here'
  ) {
    throw new Error(
      'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the project-root .env file, then restart Jarvis.'
    )
  }
  return { clientId, clientSecret }
}

async function readTokenStore(): Promise<GmailTokenStore> {
  let encrypted: Buffer
  try {
    encrypted = await readFile(join(app.getPath('userData'), TOKEN_STORE_FILE))
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return {}
    throw error
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Secure Gmail token storage is unavailable on this system.')
  }

  let data: string
  try {
    data = safeStorage.decryptString(encrypted)
  } catch {
    throw new Error('Saved Gmail tokens could not be decrypted by system secure storage.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    throw new Error('Saved Gmail token data is damaged and cannot be read.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Saved Gmail token data has an invalid format.')
  }
  const store: GmailTokenStore = {}
  for (const [userId, value] of Object.entries(parsed)) {
    if (
      !/^[\w.:-]{1,128}$/.test(userId) ||
      userId === '__proto__' ||
      userId === 'constructor' ||
      userId === 'prototype' ||
      !value ||
      typeof value !== 'object' ||
      !('email' in value) ||
      typeof value.email !== 'string' ||
      !('tokens' in value) ||
      !value.tokens ||
      typeof value.tokens !== 'object'
    ) {
      throw new Error('Saved Gmail token data has an invalid format.')
    }
    store[userId] = {
      email: value.email,
      tokens: value.tokens as Credentials
    }
  }
  return store
}

async function updateTokenStore(update: (store: GmailTokenStore) => void): Promise<void> {
  const operation = tokenStoreWrite.then(async () => {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure Gmail token storage is unavailable on this system.')
    }
    const store = await readTokenStore()
    update(store)
    await writeFile(
      join(app.getPath('userData'), TOKEN_STORE_FILE),
      safeStorage.encryptString(JSON.stringify(store))
    )
  })
  tokenStoreWrite = operation.catch(() => {})
  await operation
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
}
