import { nowMillis, toISOString } from '../../lib/date'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import { shell } from 'electron'
import fsExtra from 'fs-extra'
import { pushUndo } from '../core/undo'
import { createDocument, type DocumentFormat } from '../core/documentFiles'
import {
  movePathElevated,
  movePathToDriveRootElevated,
  copyPathElevated,
} from './elevatedFileOperations'
import { ensureRemovableDrivePolicyForWrite } from './removableDrivePolicy'
import { writeAiTerminal } from '../core/aiTerminal'

const execFileAsync = promisify(execFile)
const HOME = os.homedir()
const SAFE_ROOTS = [HOME]
const EXTERNAL_DRIVE_QUERY = `
$ErrorActionPreference = 'Stop'
$drives = @(
  foreach ($partition in @(Get-Partition | Where-Object { $_.DriveLetter })) {
    $disk = Get-Disk -Number $partition.DiskNumber -ErrorAction SilentlyContinue
    $physical = Get-CimInstance Win32_DiskDrive -Filter "Index = $($partition.DiskNumber)" -ErrorAction SilentlyContinue
    $logical = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID = '$($partition.DriveLetter):'" -ErrorAction SilentlyContinue
    if (-not $disk -or -not $physical -or -not $logical) { continue }
    $isUsb = $disk.BusType -eq 'USB' -or $logical.DriveType -eq 2 -or $physical.InterfaceType -eq 'USB' -or $physical.PNPDeviceID -like 'USBSTOR*'
    if ($isUsb) {
      [pscustomobject]@{
        root = [string]$logical.DeviceID + '\\'
        volumeName = [string]$logical.VolumeName
        size = [double]$logical.Size
        freeSpace = [double]$logical.FreeSpace
        deviceId = [string]$physical.PNPDeviceID
      }
    }
  }
)
if ($drives.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($drives) -Compress }
`

export interface ExternalDrive {
  root: string
  volumeName: string
  size: number
  freeSpace: number
  deviceId: string
}

interface PendingConfirmation {
  phrase: string
  expiresAt: number
}

let externalDriveCache: ExternalDrive[] = []
let externalDriveCacheAt = 0
const pendingConfirmations = new Map<string, PendingConfirmation>()

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isWithinPath(root: string, target: string): boolean {
  const normalize = (value: string) => {
    const resolved = path.resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const relative = path.relative(normalize(root), normalize(target))
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function pathEntryExists(target: string): boolean {
  try {
    fs.lstatSync(target)
    return true
  } catch (error) {
    if (
      typeof error === 'object'
      && error !== null
      && 'code' in error
      && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) return false
    throw error
  }
}

async function runPowerShell(script: string, timeout = 15_000): Promise<string> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout, stderr } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { encoding: 'utf8', timeout, windowsHide: true },
  )
  const output = stdout.trim()
  if (!output && stderr.trim()) throw new Error(stderr.trim())
  return output
}

async function refreshExternalDrives(force = false): Promise<ExternalDrive[]> {
  if (process.platform !== 'win32') {
    SAFE_ROOTS.splice(0, SAFE_ROOTS.length, HOME)
    return []
  }

  if (!force && nowMillis() - externalDriveCacheAt < 5_000) return externalDriveCache

  try {
    const output = await runPowerShell(EXTERNAL_DRIVE_QUERY)
    const parsed: unknown = JSON.parse(output || '[]')
    const entries = Array.isArray(parsed) ? parsed : [parsed]
    externalDriveCache = entries.filter((entry): entry is ExternalDrive =>
      typeof entry === 'object'
      && entry !== null
      && typeof entry.root === 'string'
      && /^[a-zA-Z]:\\$/.test(entry.root)
      && typeof entry.volumeName === 'string'
      && typeof entry.size === 'number'
      && typeof entry.freeSpace === 'number'
      && typeof entry.deviceId === 'string'
      && entry.deviceId.length > 0
      && fs.existsSync(entry.root),
    )
    externalDriveCacheAt = nowMillis()
    SAFE_ROOTS.splice(0, SAFE_ROOTS.length, HOME, ...externalDriveCache.map((drive) => drive.root))
    return externalDriveCache
  } catch (error) {
    externalDriveCache = []
    externalDriveCacheAt = 0
    SAFE_ROOTS.splice(0, SAFE_ROOTS.length, HOME)
    throw error
  }
}

export async function getDetectedExternalDrives(): Promise<ExternalDrive[]> {
  return refreshExternalDrives(true)
}

function getExternalDriveForPath(target: string): ExternalDrive | undefined {
  return externalDriveCache.find((drive) => isWithinPath(drive.root, target))
}

async function prepareExternalDriveWrite(target: string): Promise<boolean> {
  if (!getExternalDriveForPath(target)) return false
  await ensureRemovableDrivePolicyForWrite()
  return true
}

function isAccessDeniedError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : ''
  return ['EACCES', 'EPERM'].includes(code)
    || /access is denied|access denied|permission denied/i.test(getErrorMessage(error))
}

function isSafePath(target: string): boolean {
  try {
    const resolved = path.resolve(target)
    if (!SAFE_ROOTS.some((root) => isWithinPath(root, resolved))) return false

    let existingAncestor = resolved
    while (!pathEntryExists(existingAncestor)) {
      const parent = path.dirname(existingAncestor)
      if (parent === existingAncestor) return false
      existingAncestor = parent
    }
    const realAncestor = fs.realpathSync.native(existingAncestor)
    return SAFE_ROOTS.some((root) => {
      const realRoot = fs.existsSync(root) ? fs.realpathSync.native(root) : path.resolve(root)
      return isWithinPath(realRoot, realAncestor)
    })
  } catch {
    return false
  }
}

export function isAllowedFilePath(target: string): boolean {
  return isSafePath(target)
}

export function isProtectedFileOperationPath(target: string): boolean {
  return isProtectedDir(target)
}

function getShortcuts(): Record<string, string> {
  return {
    desktop: path.join(HOME, 'Desktop'),
    downloads: path.join(HOME, 'Downloads'),
    documents: path.join(HOME, 'Documents'),
    pictures: path.join(HOME, 'Pictures'),
    music: path.join(HOME, 'Music'),
    videos: path.join(HOME, 'Videos'),
    home: HOME,
  }
}

function resolvePath(raw: string): string {
  const shortcuts = getShortcuts()
  const cleaned = (raw || '').trim().replace(/^["']|["']$/g, '')
  const lower = cleaned.toLowerCase()
  if (shortcuts[lower]) return shortcuts[lower]
  const parts = cleaned.replace(/\\/g, '/').split('/')
  const head = parts[0].toLowerCase()
  if (shortcuts[head]) {
    const rest = parts.slice(1).join(path.sep)
    return rest ? path.join(shortcuts[head], rest) : shortcuts[head]
  }
  return path.resolve(cleaned)
}

function formatSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let b = bytes
  for (const u of units) {
    if (b < 1024) return `${b.toFixed(1)} ${u}`
    b /= 1024
  }
  return `${b.toFixed(1)} TB`
}

function isProtectedDir(target: string): boolean {
  const shortcuts = getShortcuts()
  const resolved = path.resolve(target)
  return SAFE_ROOTS.some((root) => isWithinPath(root, resolved) && isWithinPath(resolved, root))
    || Object.values(shortcuts).some((p) => path.resolve(p) === resolved)
}

function getConfirmation(
  key: string,
  label: string,
  suppliedConfirmation: unknown,
  userMessage: string,
): { confirmed: true } | { confirmed: false; phrase: string } {
  const pending = pendingConfirmations.get(key)
  if (
    pending
    && pending.expiresAt > nowMillis()
    && typeof suppliedConfirmation === 'string'
    && suppliedConfirmation.trim().toUpperCase() === pending.phrase
    && userMessage.trim().toUpperCase() === pending.phrase
  ) {
    pendingConfirmations.delete(key)
    return { confirmed: true }
  }

  const phrase = `CONFIRM ${label} ${randomBytes(3).toString('hex').toUpperCase()}`
  pendingConfirmations.set(key, { phrase, expiresAt: nowMillis() + 2 * 60_000 })
  return { confirmed: false, phrase }
}

function formatExternalDrives(drives: ExternalDrive[]): string {
  if (drives.length === 0) return 'Koi USB external drive detect nahi hui.'
  return `Detected USB external drive(s):\n${drives.map((drive) =>
    `- ${drive.root} ${drive.volumeName ? `(${drive.volumeName}) ` : ''}— ${formatSize(drive.size)} total, ${formatSize(drive.freeSpace)} free`,
  ).join('\n')}`
}

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function isWindowsDriveRoot(target: string): boolean {
  if (process.platform !== 'win32') return false
  const resolved = path.win32.resolve(target)
  const root = path.win32.parse(resolved).root
  return root.length === 3 && resolved.toLowerCase() === root.toLowerCase()
}

function stagePath(destination: string): string {
  return path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.jarvis-${randomBytes(6).toString('hex')}.tmp`,
  )
}

function copyPath(source: string, destination: string): void {
  if (fs.existsSync(destination)) throw new Error(`Destination already exists: ${destination}`)
  const stagedCopy = stagePath(destination)
  try {
    fsExtra.copySync(source, stagedCopy, { errorOnExist: true, overwrite: false, dereference: false })
    if (fs.existsSync(destination)) throw new Error(`Destination already exists: ${destination}`)
    fs.renameSync(stagedCopy, destination)
  } catch (error) {
    if (fs.existsSync(stagedCopy)) fs.rmSync(stagedCopy, { recursive: true, force: true })
    throw error
  }
}

export async function copyAllowedPath(source: string, destination: string): Promise<void> {
  if (!isSafePath(source) || !isSafePath(destination)) {
    throw new Error('Source or destination is outside the allowed folders.')
  }
  if (await fsExtra.pathExists(destination)) {
    throw new Error(`Destination already exists: ${destination}`)
  }

  const removableDestination = await prepareExternalDriveWrite(destination)
  const stagedCopy = stagePath(destination)
  try {
    await fsExtra.ensureDir(path.dirname(destination))
    await fsExtra.copy(source, stagedCopy, {
      overwrite: false,
      errorOnExist: true,
      dereference: false,
    })
    if (await fsExtra.pathExists(destination)) {
      throw new Error(`Destination already exists: ${destination}`)
    }
    await fs.promises.rename(stagedCopy, destination)
  } catch (error) {
    if (await fsExtra.pathExists(stagedCopy)) {
      await fsExtra.remove(stagedCopy)
    }
    if (removableDestination && isAccessDeniedError(error) && !(await fsExtra.pathExists(destination))) {
      await copyPathElevated(source, destination)
    } else {
      throw error
    }
  }
  pushUndo(`copy "${path.basename(source)}"`, async () => {
    if (!(await fsExtra.pathExists(destination))) return 'Already gone.'
    await fsExtra.remove(destination)
    return `Undid copy: ${path.basename(source)}`
  })
}

function movePath(source: string, destination: string): void {
  if (fs.existsSync(destination)) throw new Error(`Destination already exists: ${destination}`)
  const sourceRoot = path.parse(path.resolve(source)).root.toLowerCase()
  const destinationRoot = path.parse(path.resolve(destination)).root.toLowerCase()
  if (sourceRoot === destinationRoot) {
    fs.renameSync(source, destination)
    return
  }

  copyPath(source, destination)
  try {
    fs.rmSync(source, { recursive: true, force: false })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Copied to the destination, but the original could not be removed: ${message}`)
  }
}

async function listTrash(): Promise<string> {
  if (process.platform !== 'win32') return 'Recycle Bin listing is currently supported on Windows only.'
  const output = await runPowerShell(`
$ErrorActionPreference = 'Stop'
$bin = (New-Object -ComObject Shell.Application).Namespace(10)
$items = @(
  foreach ($item in $bin.Items()) {
    $deletedFrom = [string]$item.ExtendedProperty('System.Recycle.DeletedFrom')
    if ($deletedFrom) {
      [pscustomobject]@{
        Name = [string]$item.Name
        OriginalPath = Join-Path $deletedFrom ([string]$item.Name)
        DeletedAt = [string]$item.ExtendedProperty('System.Recycle.DateDeleted')
      }
    }
  }
)
if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($items | Select-Object -First 50) -Compress }
`)
  const parsed: unknown = JSON.parse(output || '[]')
  const items = Array.isArray(parsed) ? parsed : [parsed]
  if (items.length === 0) return 'Recycle Bin khaali hai.'
  return `Recycle Bin items (maximum 50):\n${items.map((item, index) =>
    `${index + 1}. ${String(item.Name)} — ${String(item.OriginalPath)}${item.DeletedAt ? ` — deleted ${String(item.DeletedAt)}` : ''}`,
  ).join('\n')}`
}

async function restoreFromTrash(rawOriginalPath: string): Promise<string> {
  if (process.platform !== 'win32') return 'Recycle Bin restore is currently supported on Windows only.'
  if (!rawOriginalPath.trim()) return 'Restore ke liye list_trash se exact original_path chahiye.'
  const originalPath = path.resolve(resolvePath(rawOriginalPath))
  if (!isSafePath(originalPath)) return `Access denied: ${originalPath}`
  await prepareExternalDriveWrite(originalPath)
  const output = await runPowerShell(`
$ErrorActionPreference = 'Stop'
$target = [System.IO.Path]::GetFullPath(${quotePowerShell(originalPath)})
$bin = (New-Object -ComObject Shell.Application).Namespace(10)
$item = $bin.Items() | Where-Object {
  $deletedFrom = [string]$_.ExtendedProperty('System.Recycle.DeletedFrom')
  $itemPath = if ($deletedFrom) { Join-Path $deletedFrom ([string]$_.Name) } else { '' }
  $itemPath -and [string]::Equals($itemPath, $target, [System.StringComparison]::OrdinalIgnoreCase)
} | Select-Object -First 1
if (-not $item) { 'NOT_FOUND'; exit 0 }
if (Test-Path -LiteralPath $target) { 'DESTINATION_EXISTS'; exit 0 }
$item.InvokeVerb('RESTORE')
for ($attempt = 0; $attempt -lt 10; $attempt++) {
  if (Test-Path -LiteralPath $target) { 'RESTORED'; exit 0 }
  Start-Sleep -Milliseconds 100
}
'RESTORE_UNCONFIRMED'
`)
  if (output === 'NOT_FOUND') return `Recycle Bin mein yeh file nahi mili: ${originalPath}`
  if (output === 'DESTINATION_EXISTS') return `Restore nahi ki: destination pehle se mojood hai: ${originalPath}`
  if (output !== 'RESTORED') throw new Error(`Restore ki tasdeeq nahi ho saki: ${output || '(empty)'}`)
  return `Recycle Bin se restore kar di: ${originalPath}`
}

async function emptyTrash(confirmation: unknown, userMessage: string): Promise<string> {
  if (process.platform !== 'win32') return 'Recycle Bin empty karna abhi Windows par supported hai.'
  const request = getConfirmation('empty-trash', 'EMPTY TRASH', confirmation, userMessage)
  if (!request.confirmed) {
    return `Recycle Bin ka sara content permanently delete hoga. Confirm karne ke liye agle message mein bilkul yeh phrase bhejein: ${request.phrase}`
  }

  const output = await runPowerShell(`
$ErrorActionPreference = 'Stop'
Clear-RecycleBin -Force -ErrorAction Stop
'EMPTY'
`, 60_000)
  if (output.split(/\r?\n/).pop() !== 'EMPTY') throw new Error(`Unexpected empty-trash result: ${output || '(empty)'}`)
  return 'Recycle Bin empty kar di gayi.'
}

async function formatExternalDrive(
  rawPath: string,
  filesystem: string,
  confirmation: unknown,
  userMessage: string,
): Promise<string> {
  if (process.platform !== 'win32') return 'USB formatting is currently supported on Windows only.'
  if (!['exfat', 'ntfs', 'fat32'].includes(filesystem.toLowerCase())) {
    return 'Filesystem exFAT, NTFS, ya FAT32 hona chahiye.'
  }

  const drives = await refreshExternalDrives(true)
  const driveRoot = path.resolve(resolvePath(rawPath))
  const drive = drives.find((candidate) => isWithinPath(candidate.root, driveRoot) && isWithinPath(driveRoot, candidate.root))
  if (!drive) return `Yeh path detected USB drive ka root nahi hai: ${driveRoot}`

  const normalizedFilesystem = filesystem.toLowerCase() === 'exfat'
    ? 'exFAT'
    : filesystem.toUpperCase()
  const driveLetter = drive.root[0].toUpperCase()
  const key = `format:${drive.root}:${normalizedFilesystem}`
  const label = `FORMAT ${driveLetter}: ${normalizedFilesystem}`
  const request = getConfirmation(key, label, confirmation, userMessage)
  if (!request.confirmed) {
    return `WARNING: ${drive.root} (${drive.volumeName || 'USB drive'}, ${formatSize(drive.size)}) ka tamam data permanently erase hoga. Filesystem: ${normalizedFilesystem}. Agle message mein bilkul yeh phrase bhejein: ${request.phrase}`
  }

  const currentDrives = await refreshExternalDrives(true)
  const currentDrive = currentDrives.find((candidate) =>
    candidate.root.toLowerCase() === drive.root.toLowerCase()
    && candidate.deviceId === drive.deviceId
    && candidate.size === drive.size,
  )
  if (!currentDrive) throw new Error('USB drive identity changed after confirmation; formatting cancelled.')
  await prepareExternalDriveWrite(currentDrive.root)

  const output = await runPowerShell(`
$ErrorActionPreference = 'Stop'
Format-Volume -DriveLetter ${driveLetter} -FileSystem ${quotePowerShell(normalizedFilesystem)} -Force -Confirm:$false | Out-Null
'FORMATTED'
`, 120_000)
  if (output.split(/\r?\n/).pop() !== 'FORMATTED') throw new Error(`Unexpected format result: ${output || '(empty)'}`)
  externalDriveCacheAt = 0
  await refreshExternalDrives(true)
  return `USB drive ${drive.root} format ho gayi (${normalizedFilesystem}).`
}

// ══════════════════════════════════════════════════════════════════════════
// ✅ OPEN FILE — Alag tool (fileController se alag)
// ══════════════════════════════════════════════════════════════════════════
export const OPEN_FILE_TOOL = {
  name: 'open_file',
  description:
    'Opens a file on the user\'s computer using the default application. ' +
    'Use this when the user says "open karo", "dikhao", "show me" for a ' +
    'downloaded file or any file. Provide the full file path (e.g. ' +
    '"C:\\Users\\Inam\\Downloads\\cat.jpg").',
  parameters: {
    type: 'OBJECT',
    properties: {
      path: {
        type: 'STRING',
        description: 'Full path to the file to open.',
      },
    },
    required: ['path'],
  },
}

export async function openFile(args: Record<string, unknown>): Promise<string> {
  try {
    await refreshExternalDrives()
  } catch (error) {
    console.error('[openFile] Could not detect external USB drives:', error)
  }

  const filePath = String(args?.path || '').trim()
  if (!filePath) return 'File path nahi diya.'

  const cleaned = filePath.replace(/^["']|["']$/g, '')
  let resolved = path.isAbsolute(cleaned) ? cleaned : resolvePath(cleaned)

  if (!fs.existsSync(resolved)) {
    // Downloads mein dhundho
    const downloadsDir = path.join(HOME, 'Downloads')
    const filename = path.basename(cleaned)
    const possiblePath = path.join(downloadsDir, filename)
    if (fs.existsSync(possiblePath)) {
      resolved = possiblePath
    } else {
      try {
        const files = fs.readdirSync(downloadsDir)
        const match = files.find((f) => f.toLowerCase().includes(filename.toLowerCase()))
        if (match) resolved = path.join(downloadsDir, match)
        else return `File nahi mili: ${cleaned}`
      } catch {
        return `File nahi mili: ${cleaned}`
      }
    }
  }

  try {
    const error = await shell.openPath(resolved)
    if (error) return `File open nahi ho saki: ${error}`
    console.log(`[openFile] ✅ Opened: ${resolved}`)
    return `✅ File open kar di: ${path.basename(resolved)}`
  } catch (error: unknown) {
    return `File open failed: ${getErrorMessage(error)}`
  }
}

// ══════════════════════════════════════════════════════════════════════════
// FILE CONTROLLER TOOL
// ══════════════════════════════════════════════════════════════════════════
export const FILE_CONTROLLER_TOOL = {
  name: 'file_controller',
  description:
    'Manages files and folders on this computer. Use this when the user asks ' +
    'to list, read, write, create, delete, move, copy, rename, or find files. ' +
    'It can also list connected USB drives and Recycle Bin items, restore an item, ' +
    'empty the Recycle Bin, or format a USB drive after a separate exact confirmation. ' +
    'It can create PDF, Word (.docx), and Excel (.xlsx) documents from supplied content. ' +
    'For OPENING files, use the open_file tool instead. ' +
    'Shortcuts available: desktop, downloads, documents, pictures, music, videos, home. ' +
    'For actions list_external_drives, list_trash, restore_trash, empty_trash, ' +
    'and format_external_drive, provide original_path/filesystem/confirmation as required.',
  parameters: {
    type: 'OBJECT',
    properties: {
      action: {
        type: 'STRING',
        description:
          'list | read | write | create_file | create_folder | delete | ' +
          'move | copy | rename | find | info | disk_usage | list_external_drives | ' +
          'list_trash | restore_trash | empty_trash | format_external_drive | create_document',
      },
      path: { type: 'STRING', description: "Path or shortcut: 'desktop', 'downloads', 'documents', 'home'" },
      name: { type: 'STRING', description: 'File or folder name' },
      destination: { type: 'STRING', description: 'Destination path for move/copy' },
      new_name: { type: 'STRING', description: 'New name for rename' },
      content: {
        type: 'STRING',
        description: 'Text content for PDF/Word; for Excel provide actual non-empty data as JSON arrays, JSON objects, CSV/TSV, or a Markdown table.',
      },
      format: { type: 'STRING', description: 'Document format for create_document: pdf, word, or excel' },
      extension: { type: 'STRING', description: 'File extension for find (e.g. .pdf)' },
      count: { type: 'NUMBER', description: 'Number of results' },
      original_path: { type: 'STRING', description: 'Exact original path shown by list_trash when restoring' },
      filesystem: { type: 'STRING', description: 'Filesystem for USB formatting: exFAT, NTFS, or FAT32' },
      confirmation: { type: 'STRING', description: 'Exact confirmation phrase returned by the tool; user must send it in a separate message' },
    },
    required: ['action'],
  },
}

export const CREATE_DOCUMENT_TOOL = {
  name: 'create_document',
  description:
    'Creates a real PDF, Word .docx, or Excel .xlsx document in the requested folder. ' +
    'This creates the file, not plain text with an office extension, and refuses to overwrite an existing file. ' +
    'For Excel, content must contain the actual non-empty worksheet rows, not just a filename or description. Use JSON arrays such as [["Roll No","Name","Marks"],["001","Ayesha",85]] or JSON objects such as [{"Roll No":"001","Name":"Ayesha","Marks":85}]. When the user explicitly requests a number of students/records/rows, the tool checks that the content has exactly that many data rows plus a header before creating the workbook. It reopens the saved workbook to verify its rows and cells and reports the verified dimensions.',
  parameters: {
    type: 'OBJECT',
    properties: {
      format: { type: 'STRING', description: 'pdf, word, or excel' },
      name: { type: 'STRING', description: 'Filename, with or without the matching extension' },
      path: { type: 'STRING', description: 'Folder shortcut such as documents or downloads, or an allowed absolute path' },
      content: {
        type: 'STRING',
        description: 'Document text, or actual non-empty JSON rows/objects, CSV/TSV, or Markdown table for Excel',
      },
    },
    required: ['format', 'name', 'content'],
  },
}

export async function fileController(
  args: Record<string, unknown>,
  userMessage = '',
): Promise<string> {
  const action = String(args?.action || '').toLowerCase().trim()
  const rawPath = String(args?.path || 'desktop')
  const name = String(args?.name || '')
  const destination = String(args?.destination || '')
  const newName = String(args?.new_name || '')
  const rawContent = args?.content
  const content = typeof rawContent === 'string'
    ? rawContent
    : rawContent === undefined || rawContent === null
      ? ''
      : JSON.stringify(rawContent) ?? ''
  const format = String(args?.format || '').toLowerCase().trim()
  const extension = String(args?.extension || '')
  const requestedCount = Number(args?.count || 10)
  const count = Number.isFinite(requestedCount) ? Math.min(50, Math.max(1, requestedCount)) : 10
  const expectedExcelDataRows = getRequestedExcelDataRows(userMessage)

  try {
    let driveDetectionError: string | null = null
    try {
      await refreshExternalDrives()
    } catch (error) {
      driveDetectionError = error instanceof Error ? error.message : String(error)
      console.error('[fileController] Could not detect external USB drives:', error)
    }

    switch (action) {
      case 'list': return listFiles(rawPath)
      case 'read': return readFile(rawPath, name)
      case 'write': return await writeFile(rawPath, name, content)
      case 'create_file': return await createFileOrDocument(rawPath, name, content, format, expectedExcelDataRows)
      case 'create_folder': return await createFolder(rawPath, name)
      case 'create_document': return await createDocumentFile(rawPath, name, format, content, expectedExcelDataRows)
      case 'delete': return await deleteFile(rawPath, name)
      case 'move': return moveFile(rawPath, name, destination)
      case 'copy': return copyFile(rawPath, name, destination)
      case 'rename': return await renameFile(rawPath, name, newName)
      case 'find': return findFiles(rawPath, name, extension, count)
      case 'info': return getFileInfo(rawPath, name)
      case 'disk_usage': return getDiskUsage(rawPath)
      case 'list_external_drives': {
        if (driveDetectionError) return `Could not detect external USB drives: ${driveDetectionError}`
        return formatExternalDrives(await refreshExternalDrives(true))
      }
      case 'list_trash': return await listTrash()
      case 'restore_trash': return await restoreFromTrash(String(args?.original_path || ''))
      case 'empty_trash': return await emptyTrash(args?.confirmation, userMessage)
      case 'format_external_drive': return await formatExternalDrive(
        rawPath,
        String(args?.filesystem || 'exFAT'),
        args?.confirmation,
        userMessage,
      )
      default: return `Unknown action: '${action}'`
    }
  } catch (error: unknown) {
    return `File controller error (${action}): ${getErrorMessage(error)}`
  }
}

function getRequestedExcelDataRows(userMessage: string): number | undefined {
  const match = userMessage.match(/\b(\d{1,4})\s+(?:students?|learners?|pupils?|records?|rows?|entries|employees?|people)\b/i)
  if (!match) return undefined
  const count = Number(match[1])
  return Number.isSafeInteger(count) ? count : undefined
}

async function createFileOrDocument(
  rawPath: string,
  name: string,
  content: string,
  requestedFormat: string,
  expectedExcelDataRows?: number,
): Promise<string> {
  const formatByExtension: Record<string, DocumentFormat> = {
    '.pdf': 'pdf',
    '.docx': 'word',
    '.xlsx': 'excel',
  }
  const inferredFormat = formatByExtension[path.extname(name).toLowerCase()]
  const format = requestedFormat || inferredFormat || ''
  if (format && (format === 'pdf' || format === 'word' || format === 'excel')) {
    return createDocumentFile(rawPath, name, format, content, expectedExcelDataRows)
  }
  if (inferredFormat) return createDocumentFile(rawPath, name, inferredFormat, content, expectedExcelDataRows)
  if (/\.(doc|xls)$/i.test(name)) {
    return 'Legacy .doc/.xls files are not supported. Use Word (.docx) or Excel (.xlsx).'
  }
  return createFile(rawPath, name, content)
}

async function createDocumentFile(
  rawPath: string,
  name: string,
  requestedFormat: string,
  content: string,
  expectedExcelDataRows?: number,
): Promise<string> {
  const formatExtensions: Record<DocumentFormat, string> = {
    pdf: '.pdf',
    word: '.docx',
    excel: '.xlsx',
  }
  if (requestedFormat !== 'pdf' && requestedFormat !== 'word' && requestedFormat !== 'excel') {
    return 'Choose a document format: pdf, word, or excel.'
  }
  if (!name.trim()) return 'Provide a filename for the document.'

  const format = requestedFormat as DocumentFormat
  const base = resolvePath(rawPath)
  const extension = formatExtensions[format]
  const targetName = path.extname(name) ? name : `${name}${extension}`
  if (path.extname(targetName).toLowerCase() !== extension) {
    return `The ${format} format requires a ${extension} filename.`
  }

  const target = path.resolve(base, targetName)
  if (!isSafePath(target)) return `Access denied: ${target}`
  if (pathEntryExists(target)) return `A file already exists at ${target}; choose a different name to avoid overwriting it.`

  try {
    await prepareExternalDriveWrite(target)
    await fs.promises.mkdir(path.dirname(target), { recursive: true })
    const summary = await createDocument(target, format, content, format === 'excel' ? expectedExcelDataRows : undefined)
    if (format === 'excel') {
      if (!summary) throw new Error('Excel workbook data verification did not return a summary.')
      return `Created and verified EXCEL document: ${target} (${summary.rowCount} total rows including the header, ${summary.columnCount} columns; supplied cell values were read back).`
    }
    return `Created ${format.toUpperCase()} document: ${target}`
  } catch (error) {
    console.error(`[fileController] Could not create ${format} document:`, error)
    return `Could not create document: ${getErrorMessage(error)}`
  }
}

// ══════════════════════════════════════════════════════════════════════════
// INTERNAL ACTIONS
// ══════════════════════════════════════════════════════════════════════════

function listFiles(rawPath: string): string {
  const target = resolvePath(rawPath)
  if (!isSafePath(target)) return `Access denied: ${target}`
  if (!fs.existsSync(target)) return `Path not found: ${target}`
  if (!fs.statSync(target).isDirectory()) return `Not a directory: ${target}`
  const items: string[] = []
  for (const entry of fs.readdirSync(target).sort()) {
    if (entry.startsWith('.')) continue
    const full = path.join(target, entry)
    const stat = fs.statSync(full)
    if (stat.isDirectory()) items.push(`📁 ${entry}/`)
    else items.push(`📄 ${entry} (${formatSize(stat.size)})`)
  }
  if (items.length === 0) return `Directory is empty: ${path.basename(target)}/`
  return `Contents of ${path.basename(target)}/ (${items.length} items):\n` + items.join('\n')
}

function readFile(rawPath: string, name: string): string {
  const base = resolvePath(rawPath)
  const target = name ? path.join(base, name) : base
  if (!isSafePath(target)) return `Access denied: ${target}`
  if (!fs.existsSync(target)) return `File not found: ${target}`
  if (fs.statSync(target).isDirectory()) return `Not a file: ${target}`
  try {
    let content = fs.readFileSync(target, 'utf-8')
    const MAX = 4000
    if (content.length > MAX) content = content.slice(0, MAX) + `\n\n[Truncated — ${content.length} total chars]`
    return content
  } catch (error: unknown) { return `Could not read file: ${getErrorMessage(error)}` }
}

async function writeFile(rawPath: string, name: string, content: string): Promise<string> {
  const base = resolvePath(rawPath)
  const target = name ? path.join(base, name) : base
  if (!isSafePath(target)) return `Access denied: ${target}`
  try {
    await prepareExternalDriveWrite(target)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, 'utf-8')
    return `Written to: ${path.basename(target)}`
  } catch (error: unknown) { return `Could not write file: ${getErrorMessage(error)}` }
}

async function createFile(rawPath: string, name: string, content: string): Promise<string> {
  const base = resolvePath(rawPath)
  const target = name ? path.join(base, name) : base
  if (!isSafePath(target)) return `Access denied: ${target}`
  try {
    await prepareExternalDriveWrite(target)
    const existed = fs.existsSync(target)
    const previous = existed ? fs.readFileSync(target, 'utf-8') : null
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, 'utf-8')
    if (existed && previous !== null) {
      pushUndo(`create_file "${path.basename(target)}"`, async () => {
        await prepareExternalDriveWrite(target)
        fs.writeFileSync(target, previous, 'utf-8')
        return `Restored previous contents of "${path.basename(target)}".`
      })
    } else {
      pushUndo(`create_file "${path.basename(target)}"`, () => {
        if (fs.existsSync(target)) { fs.unlinkSync(target); return `Removed "${path.basename(target)}".` }
        return `Already gone.`
      })
    }
    return `File created: ${target}`
  } catch (error: unknown) { return `Could not create file: ${getErrorMessage(error)}` }
}

async function createFolder(rawPath: string, name: string): Promise<string> {
  const base = resolvePath(rawPath)
  const target = name ? path.join(base, name) : base
  if (!isSafePath(target)) return `Access denied: ${target}`
  try {
    await prepareExternalDriveWrite(target)
    const already = fs.existsSync(target)
    fs.mkdirSync(target, { recursive: true })
    if (!already) {
      pushUndo(`create_folder "${path.basename(target)}"`, () => {
        if (!fs.existsSync(target)) return `Already gone.`
        const contents = fs.readdirSync(target)
        if (contents.length > 0) return `Not empty.`
        fs.rmdirSync(target)
        return `Removed folder.`
      })
    }
    return `Folder created: ${target}`
  } catch (error: unknown) { return `Could not create folder: ${getErrorMessage(error)}` }
}

async function deleteFile(rawPath: string, name: string): Promise<string> {
  const base = resolvePath(rawPath)
  const target = name ? path.join(base, name) : base
  if (!isSafePath(target)) return `Access denied: ${target}`
  if (!fs.existsSync(target)) return `Not found: ${path.basename(target)}`
  if (isProtectedDir(target)) return `Protected directory.`
  try {
    await prepareExternalDriveWrite(target)
    await shell.trashItem(target)
    pushUndo(`delete "${path.basename(target)}"`, () => restoreFromTrash(target))
    return `Moved to Trash: ${path.basename(target)}`
  } catch (error: unknown) { return `Could not delete: ${getErrorMessage(error)}` }
}

async function moveFile(rawPath: string, name: string, destination: string): Promise<string> {
  const base = resolvePath(rawPath)
  const src = name ? path.join(base, name) : base
  if (!fs.existsSync(src)) return `Source not found.`
  if (!destination) return 'No destination.'
  if (!isSafePath(src)) return `Access denied (source).`
  if (isProtectedDir(src)) return 'Protected directory.'
  let dst = resolvePath(destination)
  const destinationIsDriveRoot = isWindowsDriveRoot(dst)
  if (!isSafePath(dst) && !destinationIsDriveRoot) return `Access denied (destination).`
  if (destinationIsDriveRoot && (!fs.existsSync(dst) || !fs.statSync(dst).isDirectory())) {
    return `Drive root is unavailable: ${dst}`
  }
  if (fs.existsSync(dst) && fs.statSync(dst).isDirectory()) dst = path.join(dst, path.basename(src))
  if (!destinationIsDriveRoot && !isSafePath(dst)) return `Access denied (destination).`
  if (fs.statSync(src).isDirectory() && isWithinPath(src, dst)) {
    return 'A folder cannot be moved into itself or one of its subfolders.'
  }
  if (fs.existsSync(dst)) return `Destination already exists: ${dst}`
  try {
    const removableDestination = await prepareExternalDriveWrite(dst)
    const originalSrc = src
    const finalDst = dst
    writeAiTerminal('system', `\r\n> Moving: "${src}" -> "${dst}"\r\n`)
    if (destinationIsDriveRoot) {
      await movePathToDriveRootElevated(src, path.win32.parse(dst).root, dst)
    }
    else {
      try {
        fs.mkdirSync(path.dirname(dst), { recursive: true })
        movePath(src, dst)
      } catch (error) {
        if (removableDestination && isAccessDeniedError(error) && !fs.existsSync(dst)) {
          await movePathElevated(src, dst)
        } else {
          throw error
        }
      }
    }
    pushUndo(`move "${path.basename(src)}"`, async () => {
      if (!fs.existsSync(finalDst)) return `No longer there.`
      const removableUndoDestination = await prepareExternalDriveWrite(originalSrc)
      fs.mkdirSync(path.dirname(originalSrc), { recursive: true })
      if (destinationIsDriveRoot) {
        await movePathElevated(finalDst, originalSrc)
      } else {
        try {
          movePath(finalDst, originalSrc)
        } catch (error) {
          if (removableUndoDestination && isAccessDeniedError(error) && !fs.existsSync(originalSrc)) {
            await movePathElevated(finalDst, originalSrc)
          } else {
            throw error
          }
        }
      }
      return `Moved back.`
    })
    writeAiTerminal('system', `Move completed: "${dst}"\r\n`)
    return destinationIsDriveRoot
      ? 'Folder moved successfully'
      : `Moved: ${path.basename(src)} → ${path.dirname(dst)}`
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    writeAiTerminal('stderr', `Move failed: ${message}\r\n`)
    return `Could not move: ${message}`
  }
}

async function copyFile(rawPath: string, name: string, destination: string): Promise<string> {
  const base = resolvePath(rawPath)
  const src = name ? path.join(base, name) : base
  if (!fs.existsSync(src)) return `Source not found.`
  if (!destination) return 'No destination.'
  if (!isSafePath(src)) return `Access denied (source).`
  if (isProtectedDir(src)) return 'Protected directory.'
  let dst = resolvePath(destination)
  if (!isSafePath(dst)) return `Access denied (destination).`
  if (fs.existsSync(dst) && fs.statSync(dst).isDirectory()) dst = path.join(dst, path.basename(src))
  if (fs.statSync(src).isDirectory() && isWithinPath(src, dst)) {
    return 'A folder cannot be copied into itself or one of its subfolders.'
  }
  try {
    writeAiTerminal('system', `\r\n> Copying: "${src}" -> "${dst}"\r\n`)
    await copyAllowedPath(src, dst)
    writeAiTerminal('system', `Copy completed: "${dst}"\r\n`)
    return `Copied: ${path.basename(src)} → ${path.dirname(dst)}`
  } catch (error: unknown) {
    const message = getErrorMessage(error)
    writeAiTerminal('stderr', `Copy failed: ${message}\r\n`)
    return `Could not copy: ${message}`
  }
}

async function renameFile(rawPath: string, name: string, newName: string): Promise<string> {
  const base = resolvePath(rawPath)
  const target = name ? path.join(base, name) : base
  if (!isSafePath(target)) return `Access denied.`
  if (!fs.existsSync(target)) return `Not found.`
  if (isProtectedDir(target)) return 'Protected directory.'
  if (!newName) return 'No new name.'
  const newPath = path.join(path.dirname(target), newName)
  if (!isSafePath(newPath)) return `Access denied.`
  if (fs.existsSync(newPath)) return `A file named '${newName}' already exists.`
  try {
    await prepareExternalDriveWrite(newPath)
    const oldPath = target
    const newFullPath = newPath
    const oldName = path.basename(target)
    try {
      fs.renameSync(target, newPath)
    } catch (error) {
      if (getExternalDriveForPath(newPath) && isAccessDeniedError(error) && !fs.existsSync(newPath)) {
        await movePathElevated(target, newPath)
      } else {
        throw error
      }
    }
    pushUndo(`rename "${oldName}" → "${newName}"`, async () => {
      if (!fs.existsSync(newFullPath)) return `No longer there.`
      const removableUndoDestination = await prepareExternalDriveWrite(oldPath)
      try {
        fs.renameSync(newFullPath, oldPath)
      } catch (error) {
        if (removableUndoDestination && isAccessDeniedError(error) && !fs.existsSync(oldPath)) {
          await movePathElevated(newFullPath, oldPath)
        } else {
          throw error
        }
      }
      return `Renamed back.`
    })
    return `Renamed: ${oldName} → ${newName}`
  } catch (error: unknown) { return `Could not rename: ${getErrorMessage(error)}` }
}

function findFiles(rawPath: string, name: string, extension: string, maxResults: number): string {
  const searchPath = resolvePath(rawPath)
  if (!isSafePath(searchPath)) return `Access denied.`
  if (!fs.existsSync(searchPath)) return `Search path not found.`
  const results: string[] = []
  const queue: string[] = [searchPath]
  let dirCount = 0
  while (queue.length > 0 && results.length < maxResults) {
    const dir = queue.shift()!
    dirCount++
    if (dirCount > 500) break
    try {
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry)
        const stat = fs.lstatSync(full)
        if (stat.isSymbolicLink()) continue
        if (stat.isDirectory()) { queue.push(full); continue }
        if (extension && path.extname(entry).toLowerCase() !== extension.toLowerCase()) continue
        if (name && !entry.toLowerCase().includes(name.toLowerCase())) continue
        results.push(`📄 ${entry} (${formatSize(stat.size)}) — ${dir}`)
        if (results.length >= maxResults) break
      }
    } catch (error) {
      console.warn(`[fileController] Could not search directory ${dir}:`, error)
    }
  }
  if (results.length === 0) return `No files found.`
  return `Found ${results.length} file(s):\n${results.join('\n')}`
}

function getFileInfo(rawPath: string, name: string): string {
  const base = resolvePath(rawPath)
  const target = name ? path.join(base, name) : base
  if (!isSafePath(target)) return `Access denied.`
  if (!fs.existsSync(target)) return `Not found.`
  const stat = fs.statSync(target)
  const info = {
    Name: path.basename(target),
    Type: stat.isDirectory() ? 'Folder' : 'File',
    Size: formatSize(stat.size),
    Location: path.dirname(target),
    Created: toISOString(stat.birthtime),
    Modified: toISOString(stat.mtime),
    Extension: path.extname(target) || '—',
  }
  return Object.entries(info).map(([k, v]) => `  ${k}: ${v}`).join('\n')
}

function getDiskUsage(rawPath: string): string {
  const target = resolvePath(rawPath)
  if (!isSafePath(target)) return `Access denied.`
  try {
    const stat = fs.statfsSync(target)
    const total = stat.bsize * stat.blocks
    const free = stat.bsize * stat.bavail
    const used = total - free
    const pct = ((used / total) * 100).toFixed(1)
    return `Disk usage:\n  Total : ${formatSize(total)}\n  Used  : ${formatSize(used)} (${pct}%)\n  Free  : ${formatSize(free)}`
  } catch (error: unknown) { return `Could not get disk usage: ${getErrorMessage(error)}` }
}