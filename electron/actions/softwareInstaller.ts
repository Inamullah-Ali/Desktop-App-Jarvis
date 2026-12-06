import { app, BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { executeCommand } from '../core/commandRunner'
import { writeAiTerminal } from '../core/aiTerminal'
import https from 'node:https'
import type { IncomingMessage } from 'node:http'
import path from 'node:path'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DesktopDownloadProgress } from '../core/pushNotifications'

const MAX_DOWNLOAD_BYTES = 1_000_000_000
const MAX_REDIRECTS = 5
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000
const INSTALL_TIMEOUT_MS = 20 * 60_000
const SUCCESS_EXIT_CODES = new Set([0, 1641, 3010])
const INSTALLER_EXTENSIONS = new Set(['.exe', '.msi', '.appx', '.msix', '.appxbundle', '.msixbundle'])

type InstallSource = 'url' | 'winget' | 'msstore'
type InstallerResult = { code: number; stdout: string; stderr: string }

export const INSTALL_SOFTWARE_TOOL = {
  name: 'install_software',
  description: 'Install software using winget, Microsoft Store, or a verified HTTPS URL. URL installers are downloaded to a temporary folder, progress is shown, then the installer is run.',
  parameters: {
    type: 'OBJECT',
    properties: {
      software_name: { type: 'STRING', description: 'Name of the application being installed.' },
      download_url: { type: 'STRING', description: 'Direct HTTPS download URL from the software vendor. Required when source is url.' },
      winget_id: { type: 'STRING', description: 'Exact winget package ID, or Microsoft Store package ID when source is msstore.' },
      source: {
        type: 'STRING',
        enum: ['url', 'winget', 'msstore'],
        description: 'Installation source: url, winget, or msstore. Defaults to winget when winget_id is supplied, otherwise url when download_url is supplied.',
      },
    },
    required: ['software_name'],
  },
}

function logStep(step: string, details: Record<string, unknown> = {}): void {
  console.info('[software-installer]', step, details)
}

async function removeTemporaryFile(filePath: string, operation: string): Promise<void> {
  try {
    await unlink(filePath)
  } catch (error) {
    if (
      typeof error === 'object'
      && error !== null
      && 'code' in error
      && error.code === 'ENOENT'
    ) return
    console.warn(`[software-installer] Could not remove temporary file (${operation}):`, error)
  }
}

function emitProgress(progress: DesktopDownloadProgress): void {
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) window.webContents.send('download:progress', progress)
  })
}

function formatBytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1)
}

function validateSource(args: Record<string, unknown>): {
  softwareName: string
  source: InstallSource
  downloadUrl: string
  packageId: string
} {
  const softwareName = typeof args.software_name === 'string' ? args.software_name.trim() : ''
  if (!softwareName) throw new Error('software_name must be a non-empty string.')

  const downloadUrl = typeof args.download_url === 'string' ? args.download_url.trim() : ''
  const packageId = typeof args.winget_id === 'string' ? args.winget_id.trim() : ''
  const requestedSource = args.source
  if (
    requestedSource !== undefined
    && requestedSource !== 'url'
    && requestedSource !== 'winget'
    && requestedSource !== 'msstore'
  ) {
    throw new Error('source must be url, winget, or msstore.')
  }

  const source: InstallSource = requestedSource === 'url' || requestedSource === 'winget' || requestedSource === 'msstore'
    ? requestedSource
    : packageId ? 'winget' : downloadUrl ? 'url' : 'winget'

  if (source === 'url' && !downloadUrl) {
    throw new Error('A direct HTTPS download_url is required when source is url.')
  }
  if (source === 'winget' && !packageId) {
    throw new Error('An exact winget package ID is required in winget_id.')
  }
  if (packageId && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(packageId)) {
    throw new Error('winget_id contains unsupported characters.')
  }
  return { softwareName, source, downloadUrl, packageId }
}

function parseSecureUrl(rawUrl: string): URL {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new Error('download_url must be a valid HTTPS URL.')
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    throw new Error('Only HTTPS download URLs without embedded credentials are supported.')
  }
  return url
}

function cleanFileName(value: string): string {
  return path.win32.basename(value)
    .split('')
    .map((character) => character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? '_' : character)
    .join('')
    .replace(/[. ]+$/g, '')
    .slice(0, 120)
}

function getResponseFileName(response: IncomingMessage, finalUrl: URL): string {
  const disposition = response.headers['content-disposition']
  let candidate = ''
  if (typeof disposition === 'string') {
    const encodedName = disposition.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i)?.[1]?.trim().replace(/^["']|["']$/g, '')
    const plainName = disposition.match(/filename\s*=\s*("(?:[^"\\]|\\.)*"|[^;]+)/i)?.[1]?.trim().replace(/^["']|["']$/g, '')
    const rawName = encodedName || plainName
    if (rawName) {
      try {
        candidate = decodeURIComponent(rawName)
      } catch {
        candidate = rawName
      }
    }
  }
  if (!candidate) candidate = path.win32.basename(finalUrl.pathname)
  const safeName = cleanFileName(candidate)
  if (!safeName) throw new Error('The download response did not provide a usable installer filename.')
  const extension = path.extname(safeName).toLowerCase()
  if (!INSTALLER_EXTENSIONS.has(extension)) {
    throw new Error(`Unsupported installer file type "${extension || '(none)'}". Supported types: ${[...INSTALLER_EXTENSIONS].join(', ')}.`)
  }
  return safeName
}

async function downloadInstaller(
  url: URL,
  destination: string,
  id: string,
  title: string,
): Promise<{ bytes: number; total: number; fileName: string }> {
  let redirects = 0
  let previousPercent = -1
  let lastEmittedPercent = -1
  let lastEmittedAt = 0

  const downloadFrom = async (currentUrl: URL): Promise<{ bytes: number; total: number; fileName: string }> => {
    parseSecureUrl(currentUrl.href)
    return new Promise((resolve, reject) => {
      const request = https.get(currentUrl, { timeout: DOWNLOAD_TIMEOUT_MS }, (response) => {
        const status = response.statusCode ?? 0
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume()
          if (redirects >= MAX_REDIRECTS) {
            reject(new Error(`Download exceeded the ${MAX_REDIRECTS}-redirect limit.`))
            return
          }
          redirects += 1
          let nextUrl: URL
          try {
            nextUrl = parseSecureUrl(new URL(response.headers.location, currentUrl).href)
          } catch (error) {
            reject(error)
            return
          }
          logStep('download redirect', { from: currentUrl.host, to: nextUrl.host, redirects })
          void downloadFrom(nextUrl).then(resolve, reject)
          return
        }
        if (status !== 200) {
          response.resume()
          reject(new Error(`Installer download returned HTTP ${status}.`))
          return
        }

        const declaredTotal = Number(response.headers['content-length']) || 0
        if (declaredTotal > MAX_DOWNLOAD_BYTES) {
          response.resume()
          reject(new Error(`Installer exceeds the ${formatBytes(MAX_DOWNLOAD_BYTES)} MB download limit.`))
          return
        }
        let fileName: string
        try {
          fileName = getResponseFileName(response, currentUrl)
        } catch (error) {
          response.resume()
          reject(error)
          return
        }

        let received = 0
        const progressTransform = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            received += chunk.length
            if (received > MAX_DOWNLOAD_BYTES) {
              callback(new Error(`Installer exceeded the ${formatBytes(MAX_DOWNLOAD_BYTES)} MB download limit.`))
              return
            }
            const percent = declaredTotal > 0 ? Math.min(100, Math.floor(received / declaredTotal * 100)) : undefined
            if (percent !== undefined && percent !== previousPercent) {
              previousPercent = percent
              logStep('download progress', { software: title, percent, received, total: declaredTotal })
            }
            const now = Date.now()
            const shouldEmit = percent !== undefined
              ? percent !== lastEmittedPercent
              : now - lastEmittedAt >= 500
            if (shouldEmit) {
              if (percent !== undefined) lastEmittedPercent = percent
              lastEmittedAt = now
              emitProgress({
                id,
                state: 'downloading',
                received,
                total: declaredTotal || undefined,
                percent,
                cancellable: false,
                receivedMB: formatBytes(received),
                totalMB: declaredTotal ? formatBytes(declaredTotal) : '?',
                title: `Downloading ${title}`,
                type: 'file',
              })
            }
            callback(null, chunk)
          },
        })

        void pipeline(response, progressTransform, createWriteStream(destination, { flags: 'wx' }))
          .then(() => resolve({ bytes: received, total: declaredTotal, fileName }))
          .catch(reject)
      })

      request.on('timeout', () => request.destroy(new Error('Installer download timed out.')))
      request.on('error', reject)
    })
  }

  logStep('download started', { host: url.host, installer: path.basename(destination) })
  emitProgress({
    id,
    state: 'downloading',
    received: 0,
    cancellable: false,
    receivedMB: '0.0',
    totalMB: '?',
    title: `Downloading ${title}`,
    type: 'file',
  })
  return downloadFrom(url)
}

function runCommand(executable: string, args: string[], timeoutMs: number): Promise<InstallerResult> {
  return executeCommand(executable, args, { timeoutMs })
}

function summarizeCommandOutput(result: InstallerResult): string {
  const output = `${result.stderr}\n${result.stdout}`.trim()
  return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-5).join(' | ')
}

function needsAdministrator(message: string, exitCode?: number): boolean {
  return /administrator|admin rights|elevation|elevated|0x80070005|access is denied|access denied/i.test(message)
    || exitCode === 5
    || exitCode === -2147024891
    || exitCode === 2147942405
}

async function installFromWinget(packageId: string, source: 'winget' | 'msstore', softwareName: string): Promise<string> {
  let resolvedPackageId = packageId
  if (source === 'msstore' && !resolvedPackageId) {
    logStep('resolving Microsoft Store package by exact name', { software: softwareName })
    const search = await runCommand(
      'winget.exe',
      ['search', '--source', 'msstore', '--name', softwareName, '--accept-source-agreements', '--disable-interactivity'],
      60_000,
    )
    const matches = `${search.stdout}\n${search.stderr}`
      .split(/\r?\n/)
      .flatMap((line) => {
        const row = line.match(/^\s*(.+?)\s{2,}([^\s]+)(?:\s+.*)?\s*$/)
        if (!row || row[1].toLowerCase() !== softwareName.toLowerCase()) return []
        return [{ name: row[1], id: row[2] }]
      })
      .filter((match) => /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/.test(match.id))
    const uniqueMatches = [...new Map(matches.map((match) => [match.id, match])).values()]
    if (uniqueMatches.length !== 1) {
      const candidates = uniqueMatches.slice(0, 5).map((match) => `${match.name} (${match.id})`).join(', ')
      const reason = uniqueMatches.length === 0
        ? `No exact Microsoft Store match was found for "${softwareName}".`
        : `More than one exact Microsoft Store match was found for "${softwareName}": ${candidates}.`
      throw new Error(`${reason} Supply the exact Store package ID in winget_id.`)
    }
    resolvedPackageId = uniqueMatches[0].id
    logStep('resolved Microsoft Store package', { software: softwareName, packageId: resolvedPackageId })
  }

  const args = source === 'msstore'
    ? [
        'install',
        '--source', 'msstore',
        '--exact', '--id', resolvedPackageId,
        '--silent',
        '--accept-package-agreements',
        '--accept-source-agreements',
        '--disable-interactivity',
      ]
    : ['install', '--exact', '--id', packageId, '--silent', '--accept-package-agreements', '--accept-source-agreements']
  logStep('installation started', { software: softwareName, source, packageId: resolvedPackageId || undefined })
  try {
    const result = await runCommand('winget.exe', args, INSTALL_TIMEOUT_MS)
    logStep('installation exited', { source, packageId: resolvedPackageId || undefined, exitCode: result.code })
    if (SUCCESS_EXIT_CODES.has(result.code)) {
      return `Installed ${softwareName} using ${source === 'msstore' ? 'Microsoft Store' : 'winget'} (exit code ${result.code}).`
    }
    const details = summarizeCommandOutput(result)
    if (/already installed/i.test(details) && /no available upgrade|no newer package versions/i.test(details)) {
      return `${softwareName} is already installed; no newer version is available.`
    }
    const adminNotice = needsAdministrator(details, result.code)
      ? ' This software may need administrator rights. Please run the app as administrator.'
      : ''
    throw new Error(`winget ${source} install failed for "${resolvedPackageId || softwareName}" with exit code ${result.code}.${details ? ` ${details}` : ''}${adminNotice}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logStep('installation failed', { source, packageId: resolvedPackageId || undefined, error: message })
    if (needsAdministrator(message) && !message.includes('Please run the app as administrator.')) {
      throw new Error(`${message} This software may need administrator rights. Please run the app as administrator.`)
    }
    throw error
  }
}

async function installAppx(installerPath: string): Promise<string> {
  const encodedPath = Buffer.from(installerPath, 'utf8').toString('base64')
  const script = `$ErrorActionPreference = 'Stop'; $installerPath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}')); Add-AppxPackage -LiteralPath $installerPath -ErrorAction Stop`
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const result = await runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedScript],
    INSTALL_TIMEOUT_MS,
  )
  logStep('installation exited', { source: 'appx', exitCode: result.code })
  if (SUCCESS_EXIT_CODES.has(result.code)) return 'Installed the downloaded Windows app package.'
  const details = summarizeCommandOutput(result)
  const adminNotice = needsAdministrator(details, result.code)
    ? ' This software may need administrator rights. Please run the app as administrator.'
    : ''
  throw new Error(`Add-AppxPackage failed with exit code ${result.code}.${details ? ` ${details}` : ''}${adminNotice}`)
}

async function runInteractiveInstaller(executable: string, args: string[], installerPath: string): Promise<string> {
  writeAiTerminal('system', `\r\n> Launching installer: ${[executable, ...args].join(' ')}\r\n`)
  const child = spawn(executable, args, { windowsHide: false, stdio: 'ignore' })
  child.once('close', () => {
    void removeTemporaryFile(installerPath, 'interactive setup')
  })
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  child.unref()
  logStep('interactive installer launched', { executable, installer: path.basename(installerPath) })
  return `Silent installation was not supported. The ${path.basename(executable)} installer has been opened; finish its setup window to install the software.`
}

async function installDownloadedFile(installerPath: string, softwareName: string): Promise<string> {
  const extension = path.extname(installerPath).toLowerCase()
  logStep('installation started', { software: softwareName, installer: path.basename(installerPath), extension })

  if (extension === '.msi') {
    const silent = await runCommand('msiexec.exe', ['/i', installerPath, '/qn', '/norestart'], INSTALL_TIMEOUT_MS)
    logStep('silent installation exited', { installer: path.basename(installerPath), exitCode: silent.code })
    if (SUCCESS_EXIT_CODES.has(silent.code)) return `Installed ${softwareName} silently.`
    const details = summarizeCommandOutput(silent)
    const adminRequired = needsAdministrator(details, silent.code)
    if (adminRequired) {
      logStep('administrator rights may be required', { installer: path.basename(installerPath) })
    }
    const interactiveResult = await runInteractiveInstaller('msiexec.exe', ['/i', installerPath], installerPath)
    return adminRequired
      ? `${interactiveResult} This software may need administrator rights. Please run the app as administrator.`
      : interactiveResult
  }

  if (extension === '.appx' || extension === '.msix' || extension === '.appxbundle' || extension === '.msixbundle') {
    return installAppx(installerPath)
  }

  let adminRequired = false
  for (const flag of ['/S', '/quiet', '/VERYSILENT']) {
    logStep('trying silent installer flag', { installer: path.basename(installerPath), flag })
    const result = await runCommand(installerPath, [flag], INSTALL_TIMEOUT_MS)
    logStep('silent installation exited', { installer: path.basename(installerPath), flag, exitCode: result.code })
    if (SUCCESS_EXIT_CODES.has(result.code)) return `Installed ${softwareName} silently.`
    adminRequired ||= needsAdministrator(summarizeCommandOutput(result), result.code)
  }

  const interactiveResult = await runInteractiveInstaller(installerPath, [], installerPath)
  return adminRequired
    ? `${interactiveResult} This software may need administrator rights. Please run the app as administrator.`
    : interactiveResult
}

export async function installSoftware(args: Record<string, unknown>): Promise<string> {
  if (process.platform !== 'win32') {
    throw new Error(`Software installation currently requires Windows. Detected: ${process.platform}.`)
  }

  const { softwareName, source, downloadUrl, packageId } = validateSource(args)
  if (source === 'winget' || source === 'msstore') {
    return installFromWinget(packageId, source, softwareName)
  }

  const url = parseSecureUrl(downloadUrl)
  const downloadId = randomUUID()
  const tempDirectory = path.join(app.getPath('temp'), 'jarvice-installers')
  await mkdir(tempDirectory, { recursive: true })

  let installerPath = ''
  const partialPath = path.join(tempDirectory, `${downloadId}.download`)
  try {
    const responseInfo = await downloadInstaller(url, partialPath, downloadId, softwareName)
    logStep('download completed', {
      software: softwareName,
      bytes: responseInfo.bytes,
      totalBytes: responseInfo.total || responseInfo.bytes,
    })
    installerPath = path.join(tempDirectory, `${downloadId}-${responseInfo.fileName}`)
    await rename(partialPath, installerPath)
    emitProgress({
      id: downloadId,
      state: 'downloading',
      received: responseInfo.bytes,
      total: responseInfo.total || responseInfo.bytes,
      percent: 100,
      cancellable: false,
      receivedMB: formatBytes(responseInfo.bytes),
      totalMB: formatBytes(responseInfo.total || responseInfo.bytes),
      title: `Installing ${softwareName}`,
      type: 'file',
    })

    const result = await installDownloadedFile(installerPath, softwareName)
    if (!result.startsWith('Silent installation was not supported.')) {
      await removeTemporaryFile(installerPath, 'completed installation')
    }
    logStep('software install workflow complete', { software: softwareName, source, result })
    emitProgress({
      id: downloadId,
      state: 'complete',
      received: responseInfo.bytes,
      total: responseInfo.total || responseInfo.bytes,
      percent: 100,
      cancellable: false,
      path: path.basename(installerPath),
      title: softwareName,
      type: 'file',
      timestamp: Date.now(),
    })
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logStep('software install workflow failed', { software: softwareName, source, error: message })
    for (const filePath of [installerPath, partialPath].filter(Boolean)) {
      await removeTemporaryFile(filePath, 'failed installation')
    }
    emitProgress({
      id: downloadId,
      state: 'error',
      received: 0,
      cancellable: false,
      error: message,
      title: softwareName,
      type: 'file',
      timestamp: Date.now(),
    })
    throw error
  }
}
