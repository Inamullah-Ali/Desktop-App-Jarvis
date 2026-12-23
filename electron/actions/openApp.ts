import { spawn, exec } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { shell } from 'electron'
import os from 'node:os'

const execAsync = promisify(exec)

interface OpenDesktopApp {
  processId: number
  processName: string
  windowTitle: string
}

async function runPowerShell(script: string, timeoutMs = 10_000): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execAsync(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`,
    { timeout: timeoutMs, windowsHide: true },
  )
  return stdout.trim()
}

function isOpenDesktopApp(value: unknown): value is OpenDesktopApp {
  if (typeof value !== 'object' || value === null) return false
  return 'processId' in value
    && typeof value.processId === 'number'
    && 'processName' in value
    && typeof value.processName === 'string'
    && 'windowTitle' in value
    && typeof value.windowTitle === 'string'
}

function parseOpenDesktopApps(output: string): OpenDesktopApp[] {
  const parsed: unknown = JSON.parse(output)
  if (!Array.isArray(parsed) || !parsed.every(isOpenDesktopApp)) {
    throw new Error('Windows returned an invalid open-app list.')
  }
  return parsed
}

function getOpenAppsPowerShellScript(): string {
  return `
$ErrorActionPreference = 'Stop'
$excludedProcessId = ${process.pid}
$apps = @(Get-Process -ErrorAction Stop | Where-Object {
  $_.MainWindowHandle -ne 0 -and $_.Id -ne $excludedProcessId -and $_.ProcessName -ne 'explorer'
} | ForEach-Object {
  [pscustomobject]@{
    processId = $_.Id
    processName = $_.ProcessName
    windowTitle = $_.MainWindowTitle
  }
} | Sort-Object processName, processId)
ConvertTo-Json -InputObject $apps -Compress
  `.trim()
}

async function getOpenDesktopApps(): Promise<OpenDesktopApp[]> {
  return parseOpenDesktopApps(await runPowerShell(getOpenAppsPowerShellScript()))
}

// ── URL Prefix ─────────────────────────────────────────────────────────────
const URL_PREFIX = '__URL__'
const KNOWN_FOLDERS: Record<string, string> = {
  desktop: 'Desktop',
  'desktop folder': 'Desktop',
  downloads: 'Downloads',
  'download folder': 'Downloads',
  'downloads folder': 'Downloads',
  'my downloads': 'Downloads',
  documents: 'Documents',
  'document folder': 'Documents',
  'documents folder': 'Documents',
  'my documents': 'Documents',
  pictures: 'Pictures',
  'pictures folder': 'Pictures',
  'my pictures': 'Pictures',
  music: 'Music',
  'music folder': 'Music',
  videos: 'Videos',
  'video folder': 'Videos',
  'videos folder': 'Videos',
  home: '',
  'home folder': '',
}

// ── UWP Cache (runtime detection) ──────────────────────────────────────────
// Pehli baar detect hone ke baad, yaad rakhein
const uwpCache: Map<string, string> = new Map()

// ── UWP Apps — package name patterns ───────────────────────────────────────
// Ye "fuzzy" patterns hain — actual PackageFamilyName runtime par dhundha jayega
const UWP_PATTERNS: Record<string, string[]> = {
  whatsapp: ['WhatsApp', 'WhatsAppDesktop', 'WhatsAppBeta'],
  spotify: ['Spotify', 'SpotifyMusic', 'SpotifyAB'],
  netflix: ['Netflix'],
  instagram: ['Instagram'],
  telegram: ['Telegram', 'TelegramDesktop'],
  discord: ['Discord'],
  // Yahan aur UWP apps add kar sakte hain
}

// ── App Aliases (Windows) ──────────────────────────────────────────────────
const APP_ALIASES: Record<string, string> = {
  // Browsers
  chrome: 'chrome',
  'google chrome': 'chrome',
  firefox: 'firefox',
  edge: 'msedge',
  'microsoft edge': 'msedge',
  brave: 'brave',
  opera: 'opera',

  // Communication
  whatsapp: '__UWP__whatsapp',
  telegram: '__UWP__telegram',
  discord: 'Discord',
  slack: 'Slack',
  zoom: 'Zoom',
  teams: 'msteams',
  skype: 'skype',
  signal: 'signal',

  // Media
  spotify: '__UWP__spotify',
  vlc: 'vlc',

  // Development
  vscode: 'code',
  'visual studio code': 'code',
  code: 'code',
  terminal: 'wt',
  cmd: 'cmd.exe',
  powershell: 'powershell.exe',
  postman: 'Postman',
  figma: 'Figma',
  blender: 'blender',

  // Office
  word: 'winword',
  excel: 'excel',
  powerpoint: 'powerpnt',
  libreoffice: 'soffice',
  notepad: 'notepad.exe',

  // System
  explorer: 'explorer.exe',
  'task manager': 'taskmgr.exe',
  settings: 'ms-settings:',
  calculator: 'calc.exe',
  paint: 'mspaint.exe',

  // Notes / Productivity
  notion: 'Notion',
  obsidian: 'Obsidian',
  capcut: 'CapCut',

  // Gaming
  steam: 'steam',
  epic: 'EpicGamesLauncher',
  'epic games': 'EpicGamesLauncher',

  // Social
  instagram: '__UWP__instagram',
  tiktok: 'TikTok',

  // ✅ Websites
  youtube: `${URL_PREFIX}https://youtube.com`,
  'youtube.com': `${URL_PREFIX}https://youtube.com`,
  google: `${URL_PREFIX}https://google.com`,
  gmail: `${URL_PREFIX}https://mail.google.com`,
  facebook: `${URL_PREFIX}https://facebook.com`,
  'whatsapp web': `${URL_PREFIX}https://web.whatsapp.com`,
  whatsapp_web: `${URL_PREFIX}https://web.whatsapp.com`,
  chatgpt: `${URL_PREFIX}https://chat.openai.com`,
  github: `${URL_PREFIX}https://github.com`,
  netflix: `${URL_PREFIX}https://netflix.com`,
  amazon: `${URL_PREFIX}https://amazon.com`,
  daraz: `${URL_PREFIX}https://daraz.pk`,
  wikipedia: `${URL_PREFIX}https://wikipedia.org`,
  reddit: `${URL_PREFIX}https://reddit.com`,
  linkedin: `${URL_PREFIX}https://linkedin.com`,
  'dawn news': `${URL_PREFIX}https://dawn.com`,
  'geo news': `${URL_PREFIX}https://geo.tv`,
  'bbc news': `${URL_PREFIX}https://bbc.com/news`,
}

// ── Tool Declaration ───────────────────────────────────────────────────────
export const OPEN_APP_TOOL = {
  name: 'open_app',
  description:
    'Opens any application, website, or existing folder on the computer. Use this whenever ' +
    'the user asks to open, launch, or start an app, website, program, or folder path. ' +
    'For websites (YouTube, Gmail, Facebook, etc.) the URL will open in ' +
    'the default browser. For WhatsApp: if the app is installed, it opens ' +
    'the app; otherwise it opens WhatsApp Web. For a folder explicitly requested in VS Code, use open_folder_in_vscode instead. ' +
    'Always call the appropriate tool — never just say you opened it.',
  parameters: {
    type: 'OBJECT',
    properties: {
      app_name: {
        type: 'STRING',
        description:
          "Exact name of the application or website " +
          "(e.g. 'WhatsApp', 'Chrome', 'YouTube', 'Gmail', 'Spotify')",
      },
    },
    required: ['app_name'],
  },
}

export const OPEN_FOLDER_IN_VSCODE_TOOL = {
  name: 'open_folder_in_vscode',
  description:
    'Opens an existing project folder in Visual Studio Code. Use this whenever the user explicitly asks to open a folder or project in VS Code. ' +
    'Pass the exact absolute folder path; do not use open_app for this request because open_app opens folders in File Explorer.',
  parameters: {
    type: 'OBJECT',
    properties: {
      folder_path: {
        type: 'STRING',
        description: 'Exact absolute path to the existing folder, for example C:\\Users\\Inam\\Desktop\\React Website.',
      },
    },
    required: ['folder_path'],
  },
}

export const CLOSE_APP_TOOL = {
  name: 'close_app',
  description:
    'Gracefully closes one open desktop application by name, File Explorer folder window by its exact full path, or a file window by its full path or visible title. ' +
    'Use close_all_apps when the user asks to close all open apps. ' +
    'Do not claim it closed unless the tool confirms the application window is closed.',
  parameters: {
    type: 'OBJECT',
    properties: {
      app_name: {
        type: 'STRING',
        description:
          "App name (e.g. 'Chrome'), exact full path of an open folder, or full path/title of an open file window.",
      },
    },
    required: ['app_name'],
  },
}

export const LIST_OPEN_APPS_TOOL = {
  name: 'list_open_apps',
  description:
    'Lists other desktop applications that currently have visible windows, excluding Jarvis and the Windows desktop shell. ' +
    'Use this when the user asks which apps are open or asks you to check their open apps.',
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
}

export const CLOSE_ALL_APPS_TOOL = {
  name: 'close_all_apps',
  description:
    'Gracefully asks every currently open desktop application to close, without force-killing processes. ' +
    'Keeps Jarvis and the Windows desktop shell open, and reports any app that remains open.',
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
}

// ── Dynamic UWP Detection ──────────────────────────────────────────────────
// PowerShell se PackageFamilyName dhundhein (runtime par)
async function findUWPApp(appKey: string): Promise<string | null> {
  // ✅ Cache check
  if (uwpCache.has(appKey)) {
    const cached = uwpCache.get(appKey)!
    console.log(`[open_app] 🎯 UWP cache hit: ${appKey} → ${cached}`)
    return cached
  }

  const patterns = UWP_PATTERNS[appKey]
  if (!patterns || patterns.length === 0) return null

  console.log(`[open_app] 🔍 Detecting UWP app: ${appKey}`)

  // ✅ PowerShell script — CMD quoting se bachne ke liye
  // Ye script package dhundhti hai aur PackageFamilyName return karti hai
  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$patterns = @('${patterns.join("','")}')
foreach ($pattern in $patterns) {
  $pkg = Get-AppxPackage | Where-Object { 
    $_.Name -like "*$pattern*" -or $_.PackageFullName -like "*$pattern*" 
  } | Select-Object -First 1
  if ($pkg) {
    Write-Output $pkg.PackageFamilyName
    exit 0
  }
}
exit 1
  `.trim()

  // ✅ Base64 encode (UTF-16LE) — CMD quoting se bachne ke liye
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64')

  try {
    const { stdout } = await execAsync(
      `powershell.exe -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}`,
      { timeout: 10000 },
    )

    const packageFamilyName = stdout.trim()
    if (packageFamilyName) {
      console.log(`[open_app] ✅ Found UWP: ${appKey} → ${packageFamilyName}`)
      uwpCache.set(appKey, packageFamilyName)
      return packageFamilyName
    }
  } catch (e: any) {
    // PowerShell exit 1 ka matlab — app nahi mila
    console.log(`[open_app] UWP detection failed for ${appKey}: ${e?.message || String(e)}`)
  }

  console.log(`[open_app] ❌ UWP app not found: ${appKey}`)
  return null
}

// ── Launch UWP App ─────────────────────────────────────────────────────────
async function launchUWP(appKey: string): Promise<boolean> {
  const packageFamilyName = await findUWPApp(appKey)
  if (!packageFamilyName) return false

  // ✅ Full App ID: <PackageFamilyName>!App
  const appId = `${packageFamilyName}!App`
  console.log(`[open_app] Launching UWP: shell:AppsFolder\\${appId}`)

  return new Promise((resolve) => {
    try {
      const child = spawn('explorer.exe', [`shell:AppsFolder\\${appId}`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })

      child.on('error', (err) => {
        console.log(`[open_app] UWP spawn error: ${err.message}`)
        resolve(false)
      })

      child.on('spawn', () => {
        console.log(`[open_app] ✅ UWP launched: ${appId}`)
        child.unref()
        setTimeout(() => resolve(true), 2000)
      })
    } catch (e: any) {
      console.log(`[open_app] UWP exception: ${e?.message || String(e)}`)
      resolve(false)
    }
  })
}

// ── Check: Kya WhatsApp installed hai? ─────────────────────────────────────
async function isUWPInstalled(appKey: string): Promise<boolean> {
  const found = await findUWPApp(appKey)
  return found !== null
}

// ── Normalize App Name ─────────────────────────────────────────────────────
function normalizeAppName(raw: string): string {
  const key = raw.toLowerCase().trim()

  if (APP_ALIASES[key]) return APP_ALIASES[key]

  for (const [alias, target] of Object.entries(APP_ALIASES)) {
    if (alias.includes(key) || key.includes(alias)) {
      return target
    }
  }

  if (key.startsWith('http://') || key.startsWith('https://')) {
    return `${URL_PREFIX}${key}`
  }

  if (/^[\w-]+\.[\w-]+/.test(key) && !key.includes(' ')) {
    return `${URL_PREFIX}https://${key}`
  }

  return raw
}

// ── Launch URL ─────────────────────────────────────────────────────────────
async function launchURL(url: string): Promise<boolean> {
  console.log(`[open_app] Opening URL: ${url}`)

  try {
    await shell.openExternal(url)
    await new Promise((r) => setTimeout(r, 1500))
    console.log(`[open_app] ✅ shell.openExternal success`)
    return true
  } catch (e: any) {
    console.log(`[open_app] shell.openExternal failed: ${e?.message || String(e)}`)
  }

  try {
    await new Promise<void>((resolve, reject) => {
      exec(`start "" "${url}"`, { shell: 'cmd.exe' }, (err) => {
        if (err) reject(err)
        else resolve()
      })
    })
    return true
  } catch (e: any) {
    console.log(`[open_app] start command failed: ${e?.message || String(e)}`)
  }

  return false
}

// ── Launch Traditional App ─────────────────────────────────────────────────
function launchWindows(appName: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn('cmd', ['/c', 'start', '', appName], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })

      child.on('error', (err) => {
        console.log(`[open_app] spawn error: ${err.message}`)
        resolve(false)
      })

      child.on('spawn', () => {
        console.log(`[open_app] Launched: ${appName}`)
        setTimeout(() => resolve(true), 1500)
      })

      child.unref()
    } catch (e: any) {
      console.log(`[open_app] Exception: ${e?.message || String(e)}`)
      resolve(false)
    }
  })
}

async function findVSCodeExecutable(): Promise<string> {
  const programFilesX86 = process.env['ProgramFiles(x86)']
  const candidates = [
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe')
      : '',
    process.env.ProgramFiles
      ? path.join(process.env.ProgramFiles, 'Microsoft VS Code', 'Code.exe')
      : '',
    programFilesX86
      ? path.join(programFilesX86, 'Microsoft VS Code', 'Code.exe')
      : '',
  ].filter(Boolean)
  const installedPath = candidates.find((candidate) => existsSync(candidate))
  if (installedPath) return installedPath

  let lookupError = ''
  try {
    const { stdout } = await execAsync('where.exe code', { timeout: 3_000, windowsHide: true })
    for (const commandPath of stdout.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean)) {
      if (/\.exe$/i.test(commandPath) && existsSync(commandPath)) return commandPath
      const commandDirectory = path.dirname(commandPath)
      const executableCandidates = [
        path.join(commandDirectory, 'Code.exe'),
        path.resolve(commandDirectory, '..', 'Code.exe'),
        path.resolve(commandDirectory, '..', '..', 'Code.exe'),
      ]
      const executablePath = executableCandidates.find((candidate) => existsSync(candidate))
      if (executablePath) return executablePath
    }
  } catch (error) {
    lookupError = error instanceof Error ? error.message : String(error)
  }

  throw new Error(
    `Could not locate Visual Studio Code. Install it or add its command to PATH.${lookupError ? ` Lookup error: ${lookupError}` : ''}`,
  )
}

export async function openFolderInVSCode(args: Record<string, unknown>): Promise<string> {
  const requestedPath = typeof args.folder_path === 'string' ? args.folder_path.trim() : ''
  if (!requestedPath) return 'An exact folder path is required to open it in Visual Studio Code.'
  if (process.platform !== 'win32') {
    return `Opening folders in Visual Studio Code is supported only on Windows. Detected: ${process.platform}`
  }

  const folderPath = path.resolve(requestedPath)
  let folderStat: ReturnType<typeof statSync>
  try {
    folderStat = statSync(folderPath)
  } catch (error) {
    if (error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))) {
      return `Could not find folder: ${folderPath}`
    }
    throw error
  }
  if (!folderStat.isDirectory()) return `The requested path is not a folder: ${folderPath}`

  const executablePath = await findVSCodeExecutable()
  return await new Promise((resolve, reject) => {
    const child = spawn(executablePath, ['--reuse-window', folderPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve(`Opened folder in Visual Studio Code: ${folderPath}`)
    })
  })
}

// ── Main Handler ───────────────────────────────────────────────────────────
export async function openApp(
  args: Record<string, any>,
): Promise<string> {
  const appName = String(args?.app_name || '').trim()

  if (!appName) {
    return 'No application name provided.'
  }

  const folderKey = appName.toLowerCase().trim().replace(/\s+/g, ' ')
  const knownFolder = KNOWN_FOLDERS[folderKey]
  if (knownFolder !== undefined) {
    const folderPath = knownFolder ? path.join(os.homedir(), knownFolder) : os.homedir()
    try {
      const error = await shell.openPath(folderPath)
      if (error) return `Could not open the ${knownFolder || 'home'} folder: ${error}`
      console.log(`[open_app] Opened folder: ${folderPath}`)
      return `Opened ${knownFolder || 'home'} folder.`
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[open_app] Could not open folder "${folderPath}":`, error)
      return `Could not open folder: ${message}`
    }
  }

  try {
    const folderPath = path.resolve(appName)
    if (statSync(folderPath).isDirectory()) {
      const error = await shell.openPath(folderPath)
      if (error) return `Could not open folder ${folderPath}: ${error}`
      console.log(`[open_app] Opened folder: ${folderPath}`)
      return `Opened folder: ${folderPath}`
    }
  } catch (error: unknown) {
    if (!(error instanceof Error) || !('code' in error) || !['ENOENT', 'ENOTDIR'].includes(String(error.code))) {
      console.error(`[open_app] Could not inspect folder "${appName}":`, error)
      return `Could not open folder: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  const platform = os.platform()
  if (platform !== 'win32') {
    return `open_app currently supports Windows only. Detected: ${platform}`
  }

  const normalized = normalizeAppName(appName)
  console.log(`[open_app] Launching: '${appName}' → '${normalized}'`)

  // ✅ UWP app check — pattern
  if (normalized.startsWith('__UWP__')) {
    const uwpKey = normalized.replace('__UWP__', '')
    console.log(`[open_app] UWP app requested: ${uwpKey}`)

    const installed = await isUWPInstalled(uwpKey)

    if (installed) {
      const ok = await launchUWP(uwpKey)
      if (ok) return `Opened ${appName} app.`
    }

    // ✅ Fallback: WhatsApp Web
    if (uwpKey === 'whatsapp') {
      console.log('[open_app] WhatsApp not installed — opening WhatsApp Web')
      const webOk = await launchURL('https://web.whatsapp.com')
      if (webOk) return `Opened WhatsApp Web in browser.`
    }

    return `Could not open ${appName}.`
  }

  // ✅ URL hai? Browser mein kholo
  if (normalized.startsWith(URL_PREFIX)) {
    const url = normalized.replace(URL_PREFIX, '')
    const ok = await launchURL(url)
    if (ok) return `Opened ${appName} in browser.`
    return `Could not open ${appName}.`
  }

  // ✅ Traditional app
  const ok = await launchWindows(normalized)

  if (ok) return `Opened ${appName}.`

  if (normalized.toLowerCase() !== appName.toLowerCase()) {
    const ok2 = await launchWindows(appName)
    if (ok2) return `Opened ${appName}.`
  }

  return (
    `Could not confirm that ${appName} launched. ` +
    `It may still be loading, or it might not be installed.`
  )
}

export const CLOSE_BACKGROUND_APPS_TOOL = {
  name: 'close_background_apps',
  description:
    'After the user has explicitly confirmed the current high-RAM cleanup question, ' +
    'gracefully closes visible background desktop apps while preserving the active app. ' +
    'Never force-terminates a process.',
  parameters: {
    type: 'OBJECT',
    properties: {},
    required: [],
  },
}

export async function listOpenApps(): Promise<string> {
  if (os.platform() !== 'win32') {
    return `list_open_apps currently supports Windows only. Detected: ${os.platform()}`
  }

  try {
    const apps = await getOpenDesktopApps()
    if (apps.length === 0) return 'Koi doosri open desktop app nahi mili.'
    return `Open desktop apps (${apps.length}):\n${apps
      .map((app) => `- ${app.windowTitle || app.processName} (${app.processName})`)
      .join('\n')}`
  } catch (error: unknown) {
    console.error('[list_open_apps] Could not list open apps:', error)
    const message = error instanceof Error ? error.message : String(error)
    return `Open apps ki list nahi mil saki: ${message}`
  }
}

interface PowerShellCloseResult {
  processId: number
  closeRequested: boolean
  status: 'closed' | 'still_open' | 'not_closed'
  error: string
}

function isPowerShellCloseResult(value: unknown): value is PowerShellCloseResult {
  if (typeof value !== 'object' || value === null) return false
  return 'processId' in value
    && typeof value.processId === 'number'
    && 'closeRequested' in value
    && typeof value.closeRequested === 'boolean'
    && 'status' in value
    && (value.status === 'closed' || value.status === 'still_open' || value.status === 'not_closed')
    && 'error' in value
    && typeof value.error === 'string'
}

async function closeVisibleApps(apps: OpenDesktopApp[]): Promise<(OpenDesktopApp & PowerShellCloseResult)[]> {
  if (apps.length === 0) return []
  const processIds = [...new Set(apps.map((app) => app.processId))].join(', ')
  const psScript = `
$ErrorActionPreference = 'Stop'
$processIds = @(${processIds})
$requested = @(
  foreach ($processId in $processIds) {
    $closeRequested = $false
    $errorMessage = ''
    $target = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if (-not $target -or $target.MainWindowHandle -eq 0) {
      [pscustomobject]@{
        processId = $processId
        closeRequested = $true
        error = ''
      }
      continue
    }
    try {
      $closeRequested = [bool]$target.CloseMainWindow()
    } catch {
      $errorMessage = $_.Exception.Message
    }
    [pscustomobject]@{
      processId = $processId
      closeRequested = $closeRequested
      error = $errorMessage
    }
  }
)
if ($requested.Count -gt 0) { Start-Sleep -Seconds 2 }
$results = @(
  foreach ($result in $requested) {
    $remaining = @(Get-Process -Id $result.processId -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
    $status = if ($remaining.Count -eq 0) { 'closed' } elseif ($result.closeRequested) { 'still_open' } else { 'not_closed' }
    [pscustomobject]@{
      processId = $result.processId
      closeRequested = $result.closeRequested
      status = $status
      error = $result.error
    }
  }
)
ConvertTo-Json -InputObject $results -Compress
  `.trim()

  const output = await runPowerShell(psScript, 15_000)
  const parsed: unknown = JSON.parse(output)
  if (!Array.isArray(parsed)) {
    throw new Error('Windows returned an invalid close-app result.')
  }

  const results = parsed.filter(isPowerShellCloseResult)
  if (results.length !== parsed.length || results.length !== apps.length) {
    throw new Error('Windows returned an invalid close-app result.')
  }

  const appsById = new Map(apps.map((app) => [app.processId, app]))
  return results.map((result) => {
    const app = appsById.get(result.processId)
    if (!app) throw new Error(`Windows returned an unknown process ID: ${result.processId}`)
    return { ...app, ...result }
  })
}

function summarizeAppClosures(results: (OpenDesktopApp & PowerShellCloseResult)[]): string {
  const closed = results.filter((result) => result.status === 'closed')
  const notClosed = results.filter((result) => result.status !== 'closed')
  return [
    `Band hui: ${closed.length}/${results.length} apps.`,
    ...notClosed.map((app) => {
      const title = app.windowTitle || app.processName
      const detail = app.error || (app.status === 'still_open' ? 'window abhi bhi open hai' : 'close request qabool nahi hui')
      return `- ${title}: ${detail}`
    }),
  ].join('\n')
}

async function getForegroundProcessNameForSafety(): Promise<string> {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JarviceCloseForegroundWindow {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);
}
'@
$handle = [JarviceCloseForegroundWindow]::GetForegroundWindow()
if ($handle -eq [IntPtr]::Zero) { throw 'No foreground window is available.' }
$processId = [uint32]0
[void][JarviceCloseForegroundWindow]::GetWindowThreadProcessId($handle, [ref]$processId)
$process = Get-Process -Id $processId -ErrorAction Stop
[pscustomobject]@{ processName = $process.ProcessName } | ConvertTo-Json -Compress
  `.trim()
  const parsed: unknown = JSON.parse(await runPowerShell(script))
  if (!parsed || typeof parsed !== 'object' || typeof (parsed as Record<string, unknown>).processName !== 'string') {
    throw new Error('Windows returned an invalid foreground-process name.')
  }
  return ((parsed as Record<string, string>).processName).toLowerCase().replace(/\.exe$/, '')
}

export async function closeBackgroundApps(protectedProcessNameAtPrompt = ''): Promise<string> {
  if (os.platform() !== 'win32') {
    return `close_background_apps currently supports Windows only. Detected: ${os.platform()}`
  }

  const activeProcessName = await getForegroundProcessNameForSafety()
  const promptProcessName = protectedProcessNameAtPrompt.toLowerCase().replace(/\.exe$/, '')
  const protectedProcesses = new Set([
    'explorer', 'taskmgr', 'dwm', 'lockapp', 'logonui', 'systemsettings',
    'securityhealthservice', 'securityhealthsystray', 'shellexperiencehost',
  ])
  const apps = await getOpenDesktopApps()
  const backgroundApps = [...new Map(
    apps
      .filter((app) => {
        const processName = app.processName.toLowerCase().replace(/\.exe$/, '')
        return processName !== activeProcessName
          && processName !== promptProcessName
          && !protectedProcesses.has(processName)
      })
      .map((app) => [app.processId, app]),
  ).values()]
  if (backgroundApps.length === 0) return 'Koi safe-to-close background desktop app nahi mili.'

  const results = await closeVisibleApps(backgroundApps)
  return summarizeAppClosures(results)
}

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

async function closeExplorerFolder(folderPath: string): Promise<{ matched: number; remaining: number }> {
  const script = `
$ErrorActionPreference = 'Stop'
$targetPath = [System.IO.Path]::GetFullPath(${quotePowerShell(folderPath)})
$shell = New-Object -ComObject Shell.Application
function Get-TargetFolderWindows {
  @(
    foreach ($window in $shell.Windows()) {
      try {
        $openPath = [string]$window.Document.Folder.Self.Path
        if ($openPath -and [string]::Equals(
          [System.IO.Path]::GetFullPath($openPath),
          $targetPath,
          [System.StringComparison]::OrdinalIgnoreCase
        )) { $window }
      } catch {
        continue
      }
    }
  )
}
$matches = @(Get-TargetFolderWindows)
$matchedCount = $matches.Count
foreach ($window in $matches) { $window.Quit() }
if ($matchedCount -gt 0) { Start-Sleep -Seconds 2 }
$remainingCount = @(Get-TargetFolderWindows).Count
[pscustomobject]@{ matched = $matchedCount; remaining = $remainingCount } | ConvertTo-Json -Compress
  `.trim()
  const output = await runPowerShell(script, 15_000)
  const result: unknown = JSON.parse(output)
  if (typeof result !== 'object' || result === null || !('matched' in result)
    || typeof result.matched !== 'number' || !('remaining' in result)
    || typeof result.remaining !== 'number') {
    throw new Error('Windows returned an invalid File Explorer close result.')
  }
  return { matched: result.matched, remaining: result.remaining }
}

export async function closeApp(args: Record<string, any>): Promise<string> {
  const appName = String(args?.app_name || '').trim()
  if (!appName) return 'Kis application ko band karna hai?'
  if (os.platform() !== 'win32') {
    return `close_app currently supports Windows only. Detected: ${os.platform()}`
  }
  if (/^(all|all apps|all applications|all open apps|all open applications|all running apps|every app|every open app|everything)$/i.test(appName)) {
    return closeAllApps()
  }

  let folderPath = ''
  let filePath = ''
  try {
    const resolvedPath = path.resolve(appName)
    const details = statSync(resolvedPath)
    if (details.isDirectory()) {
      folderPath = resolvedPath
    } else if (details.isFile()) filePath = resolvedPath
  } catch (error: unknown) {
    if (!(error instanceof Error) || !('code' in error) || !['ENOENT', 'ENOTDIR'].includes(String(error.code))) {
      console.error(`[close_app] Could not inspect folder "${appName}":`, error)
      return `Could not close folder: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  if (folderPath) {
    try {
      const result = await closeExplorerFolder(folderPath)
      if (result.remaining === 0 && result.matched > 0) {
        return `Folder window band kar di: ${folderPath}`
      }
      if (result.remaining > 0) {
        return `Folder mila lekin band nahi hua: ${folderPath} (${result.remaining} window(s) still open).`
      }
      return `Is path ka koi open File Explorer folder nahi mila: ${folderPath}`
    } catch (error: unknown) {
      console.error(`[close_app] Could not close folder "${folderPath}":`, error)
      return `Folder band karne mein masla hua: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  const normalized = normalizeAppName(appName)
  if (normalized.startsWith(URL_PREFIX)) {
    return `${appName} website hai, desktop app nahi. Browser tab band karne ke liye chromux_automation ka close action usi tab session ke saath use karo.`
  }

  const isUwpApp = normalized.startsWith('__UWP__')
  const appKey = isUwpApp ? normalized.slice('__UWP__'.length) : ''
  const processName = path.basename(isUwpApp ? appKey : normalized).replace(/\.exe$/i, '').toLowerCase()
  if (processName === 'explorer' || ['explorer', 'windows explorer', 'file explorer'].includes(appName.toLowerCase())) {
    return 'Windows desktop shell ko band nahi kiya, taake desktop aur taskbar chalte rahein.'
  }

  try {
    const apps = await getOpenDesktopApps()
    const query = appName.toLowerCase()
    const fileName = filePath ? path.basename(filePath) : path.extname(appName) ? path.basename(appName) : ''
    const fileTitles = fileName
      ? [fileName.toLowerCase(), path.parse(fileName).name.toLowerCase()].filter(Boolean)
      : []
    const matches = apps.filter((app) => {
      const runningName = app.processName.toLowerCase()
      const title = app.windowTitle.trim().toLowerCase()
      if (fileTitles.length > 0) return fileTitles.some((fileTitle) => title.includes(fileTitle))
      return (processName && runningName === processName)
        || title === query
        || (isUwpApp && title.includes(appKey.toLowerCase()))
    })
    if (matches.length === 0) {
      return `${appName} ka koi open window nahi mila. Open apps ke naam dekhne ke liye list_open_apps use karo.`
    }

    const results = await closeVisibleApps(matches)
    const notClosed = results.filter((result) => result.status !== 'closed')
    return notClosed.length === 0
      ? `${appName} band ho gaya.`
      : `${appName} ke kuch windows band nahi huay:\n${summarizeAppClosures(notClosed)}`
  } catch (error: unknown) {
    console.error(`[close_app] Could not close ${appName}:`, error)
    const message = error instanceof Error ? error.message : String(error)
    return `${appName} ko band karne mein masla hua: ${message}`
  }
}

export async function closeAllApps(): Promise<string> {
  if (os.platform() !== 'win32') {
    return `close_all_apps currently supports Windows only. Detected: ${os.platform()}`
  }

  try {
    const apps = await getOpenDesktopApps()
    if (apps.length === 0) return 'Koi doosri open desktop app nahi mili.'
    return summarizeAppClosures(await closeVisibleApps(apps))
  } catch (error: unknown) {
    console.error('[close_all_apps] Could not close open apps:', error)
    const message = error instanceof Error ? error.message : String(error)
    return `Open apps band karne mein masla hua: ${message}`
  }
}