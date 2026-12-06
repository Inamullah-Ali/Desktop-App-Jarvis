import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import fsExtra from 'fs-extra'
import { runElevatedPowerShellScript } from './elevatedPowerShell'
import {
  copyAllowedPath,
  getDetectedExternalDrives,
  isAllowedFilePath,
  type ExternalDrive,
} from './fileController'
import { ensureRemovableDrivePolicyForWrite } from './removableDrivePolicy'

const execFileAsync = promisify(execFile)

interface UsbVolumeInfo {
  drive: ExternalDrive
  letter: string
  diskNumber: number
  fileSystem: string
  uniqueId: string
}

interface UsbWritableResult {
  writable: boolean
  fixed: boolean
  file_system: string
  message: string
}

interface EnsureUsbWritableOutcome {
  result: UsbWritableResult
  volume?: UsbVolumeInfo
}

interface ElevatedRepairResult {
  success: boolean
  fixed: boolean
  readOnly: boolean
  fileSystem: string
  message: string
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function parseDriveLetter(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z]:?$/.test(value.trim())) {
    throw new Error('drive_letter must be a Windows drive letter such as E:.')
  }
  return value.trim().replace(':', '').toUpperCase()
}

async function getUsbVolumeInfo(letter: string, drive: ExternalDrive): Promise<UsbVolumeInfo> {
  const expectedDeviceId = quotePowerShell(drive.deviceId)
  const output = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `
$ErrorActionPreference = 'Stop'
$letter = ${quotePowerShell(letter)}
$expectedDeviceId = ${expectedDeviceId}
$partition = @(Get-Partition -DriveLetter $letter)
if ($partition.Count -ne 1) { throw ('Could not uniquely identify drive ' + $letter + ':') }
$diskNumber = [int]$partition[0].DiskNumber
$disk = Get-Disk -Number $diskNumber
$physical = Get-CimInstance Win32_DiskDrive | Where-Object { [int]$_.Index -eq $diskNumber }
if (-not $physical -or $physical.PNPDeviceID -ine $expectedDeviceId) { throw 'The USB device identity changed.' }
if ($physical.InterfaceType -ne 'USB' -and $physical.PNPDeviceID -notlike 'USBSTOR*') { throw 'The selected drive is not a detected USB device.' }
$volume = Get-Volume -DriveLetter $letter
[pscustomobject]@{
  letter = $letter
  diskNumber = $diskNumber
  fileSystem = [string]$volume.FileSystem
  uniqueId = [string]$disk.UniqueId
} | ConvertTo-Json -Compress
      `,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
  )

  const parsed: unknown = JSON.parse(output.stdout.trim())
  if (
    typeof parsed !== 'object'
    || parsed === null
    || !('letter' in parsed)
    || parsed.letter !== letter
    || !('diskNumber' in parsed)
    || typeof parsed.diskNumber !== 'number'
    || !('fileSystem' in parsed)
    || typeof parsed.fileSystem !== 'string'
    || !('uniqueId' in parsed)
    || typeof parsed.uniqueId !== 'string'
    || !parsed.fileSystem
  ) {
    throw new Error(`Windows returned incomplete volume information for ${letter}:.`)
  }

  return {
    drive,
    letter,
    diskNumber: parsed.diskNumber,
    fileSystem: parsed.fileSystem,
    uniqueId: parsed.uniqueId,
  }
}

async function inspectUsbDrive(value: unknown): Promise<UsbVolumeInfo> {
  if (process.platform !== 'win32') {
    throw new Error('USB write-access repair is currently supported on Windows only.')
  }
  const letter = parseDriveLetter(value)
  const drives = await getDetectedExternalDrives()
  const drive = drives.find((candidate) => candidate.root[0].toUpperCase() === letter)
  if (!drive) {
    throw new Error(`${letter}: is not a currently detected USB drive. No changes were made.`)
  }
  return getUsbVolumeInfo(letter, drive)
}

async function probeWriteAccess(root: string): Promise<{ writable: boolean; error?: unknown }> {
  const probePath = path.join(root, `.jarvice-usb-write-test-${randomBytes(8).toString('hex')}.tmp`)
  let handle: fs.promises.FileHandle | undefined
  let created = false
  try {
    handle = await fs.promises.open(probePath, 'wx')
    created = true
    await handle.close()
    handle = undefined
    return { writable: true }
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined)
    return { writable: false, error }
  } finally {
    if (created) {
      try {
        await fs.promises.unlink(probePath)
      } catch (error) {
        console.warn('[usbAccess] Could not remove USB write-probe file:', error)
      }
    }
  }
}

function runElevatedPowerShell(script: string): Promise<string> {
  return runElevatedPowerShellScript(script, 'repair USB write access').then(({ stdout, stderr }) => {
    const output = stdout.trim()
    if (!output && stderr.trim()) throw new Error(stderr.trim())
    return output
  })
}

function createRepairScript(volume: UsbVolumeInfo): string {
  const letter = quotePowerShell(volume.letter)
  const deviceId = quotePowerShell(volume.drive.deviceId)
  const diskNumber = volume.diskNumber
  return `
$ErrorActionPreference = 'Stop'
$letter = ${letter}
$expectedDeviceId = ${deviceId}
$diskNumber = ${diskNumber}
$driveRoot = $letter + ':' + [char]92
$fileSystem = 'unknown'
$readOnly = $false
$fixed = $false
$diskpartFile = $null
$result = $null
function Invoke-Diskpart([string[]]$commands) {
  [System.IO.File]::WriteAllLines($diskpartFile, $commands, [System.Text.Encoding]::ASCII)
  $lines = & diskpart.exe /s $diskpartFile 2>&1
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) { throw "diskpart exited with code $exitCode. $($lines -join ' ')" }
  return ($lines -join [System.Environment]::NewLine)
}
function Get-DiskReadOnly([string]$output) {
  $match = [regex]::Match($output, '(?im)^\\s*Read-only\\s*:\\s*(Yes|No)')
  if (-not $match.Success) { throw "Could not read the disk read-only status. $output" }
  return $match.Groups[1].Value -eq 'Yes'
}
try {
  $physical = Get-CimInstance Win32_DiskDrive | Where-Object { [int]$_.Index -eq $diskNumber }
  if (-not $physical -or $physical.PNPDeviceID -ine $expectedDeviceId) { throw 'The USB device identity changed; repair cancelled.' }
  if ($physical.InterfaceType -ne 'USB' -and $physical.PNPDeviceID -notlike 'USBSTOR*') { throw 'The selected disk is not a USB device.' }
  $partition = @(Get-Partition -DriveLetter $letter)
  if ($partition.Count -ne 1 -or [int]$partition[0].DiskNumber -ne $diskNumber) { throw 'The drive letter no longer belongs to the selected USB disk.' }
  $fileSystem = [string](Get-Volume -DriveLetter $letter).FileSystem
  if (-not $fileSystem) { throw 'Windows could not identify the USB filesystem.' }
  $diskpartFile = Join-Path $env:TEMP ('jarvice-usb-' + [guid]::NewGuid().ToString('N') + '.txt')
  $status = Invoke-Diskpart @('list disk', 'select disk ' + $diskNumber, 'attributes disk')
  $readOnly = Get-DiskReadOnly $status
  if ($readOnly) {
    $clearStatus = Invoke-Diskpart @('list disk', 'select disk ' + $diskNumber, 'attributes disk clear readonly', 'attributes disk')
    $readOnly = Get-DiskReadOnly $clearStatus
    if (-not $readOnly) { $fixed = $true }
  }
  if ($readOnly) {
    $result = [pscustomobject]@{
      success = $false
      fixed = $fixed
      readOnly = $true
      fileSystem = $fileSystem
      message = 'Windows still reports the disk as read-only after the repair attempt. A physical write-protect switch or device/policy restriction may be active.'
    }
  } elseif ($fileSystem -ieq 'NTFS') {
    $takeownOutput = & takeown.exe /F $driveRoot /R /D Y 2>&1
    $takeownCode = $LASTEXITCODE
    if ($takeownCode -ne 0) { throw "takeown exited with code $takeownCode. $($takeownOutput -join ' ')" }
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $grant = '*{0}:(OI)(CI)M' -f $sid
    $aclOutput = & icacls.exe $driveRoot /grant $grant /T /C /Q 2>&1
    $aclCode = $LASTEXITCODE
    if ($aclCode -ne 0) { throw "icacls exited with code $aclCode. $($aclOutput -join ' ')" }
    $fixed = $true
    $result = [pscustomobject]@{
      success = $true
      fixed = $fixed
      readOnly = $false
      fileSystem = $fileSystem
      message = 'NTFS write permissions were granted to the signed-in user.'
    }
  } else {
    $result = [pscustomobject]@{
      success = $true
      fixed = $fixed
      readOnly = $false
      fileSystem = $fileSystem
      message = 'NTFS permissions do not apply to this filesystem; no ACL changes were made.'
    }
  }
} catch {
  $message = [string]$_.Exception.Message
  if ($message -match '(?i)write.protect|media is write protected') {
    $message = 'Windows reports write protection that could not be cleared. A physical write-protect switch or device/policy restriction may be active.'
  }
  $result = [pscustomobject]@{
    success = $false
    fixed = $fixed
    readOnly = $readOnly
    fileSystem = $fileSystem
    message = $message
  }
} finally {
  if ($diskpartFile -and (Test-Path -LiteralPath $diskpartFile)) {
    Remove-Item -LiteralPath $diskpartFile -Force -ErrorAction SilentlyContinue
  }
}
$result | ConvertTo-Json -Compress
`
}

function parseRepairResult(output: string, fallbackFileSystem: string): ElevatedRepairResult {
  const jsonLine = output.split(/\r?\n/).reverse().find((line) => line.trim().startsWith('{'))
  if (!jsonLine) throw new Error(`Elevated USB repair returned no result: ${output || '(empty)'}`)
  const parsed: unknown = JSON.parse(jsonLine)
  if (
    typeof parsed !== 'object'
    || parsed === null
    || !('success' in parsed)
    || typeof parsed.success !== 'boolean'
    || !('fixed' in parsed)
    || typeof parsed.fixed !== 'boolean'
    || !('readOnly' in parsed)
    || typeof parsed.readOnly !== 'boolean'
    || !('fileSystem' in parsed)
    || typeof parsed.fileSystem !== 'string'
    || !('message' in parsed)
    || typeof parsed.message !== 'string'
  ) {
    throw new Error('Elevated USB repair returned an invalid result.')
  }
  return {
    success: parsed.success,
    fixed: parsed.fixed,
    readOnly: parsed.readOnly,
    fileSystem: parsed.fileSystem || fallbackFileSystem,
    message: parsed.message,
  }
}

async function ensureUsbWritableInternal(value: unknown, writeProbePath?: string): Promise<EnsureUsbWritableOutcome> {
  let volume: UsbVolumeInfo | undefined
  try {
    volume = await inspectUsbDrive(value)
    await ensureRemovableDrivePolicyForWrite()
    const root = volume.drive.root
    const probePath = writeProbePath
      && fs.existsSync(writeProbePath)
      && fs.statSync(writeProbePath).isDirectory()
      ? writeProbePath
      : root
    const initialProbe = await probeWriteAccess(probePath)
    if (initialProbe.writable) {
      console.log(`[usbAccess] USB ${volume.letter}: is writable; no elevation needed.`)
      return {
        volume,
        result: {
          writable: true,
          fixed: false,
          file_system: volume.fileSystem,
          message: `${volume.letter}: is writable. No permission changes were needed.`,
        },
      }
    }

    if (getErrorCode(initialProbe.error) === 'ENOSPC') {
      return {
        volume,
        result: {
          writable: false,
          fixed: false,
          file_system: volume.fileSystem,
          message: `The USB drive ${volume.letter}: has no free space for a write check.`,
        },
      }
    }

    console.log(`[usbAccess] Requesting one elevated repair for USB ${volume.letter}: (${volume.fileSystem}).`)
    const elevatedOutput = await runElevatedPowerShell(createRepairScript(volume))
    const repair = parseRepairResult(elevatedOutput, volume.fileSystem)
    console.log(`[usbAccess] Elevated repair for USB ${volume.letter}: success=${repair.success}, fixed=${repair.fixed}, readOnly=${repair.readOnly}.`)
    if (!repair.success) {
      return {
        volume,
        result: {
          writable: false,
          fixed: repair.fixed,
          file_system: repair.fileSystem,
          message: repair.message,
        },
      }
    }

    const finalProbe = await probeWriteAccess(probePath)
    if (!finalProbe.writable) {
      const explanation = repair.fileSystem.toUpperCase() === 'NTFS'
        ? 'The disk is no longer marked read-only, but Windows still denied a write test after the NTFS permission repair.'
        : `${repair.fileSystem} does not use NTFS permissions, and Windows still denied a write test after checking disk-level read-only status.`
      return {
        volume,
        result: {
          writable: false,
          fixed: repair.fixed,
          file_system: repair.fileSystem,
          message: `${explanation} The USB may be physically write-protected, damaged, or restricted by device policy. ${getErrorMessage(finalProbe.error)}`,
        },
      }
    }

    return {
      volume,
      result: {
        writable: true,
        fixed: repair.fixed,
        file_system: repair.fileSystem,
        message: repair.message,
      },
    }
  } catch (error) {
    const fileSystem = volume?.fileSystem ?? 'unknown'
    const message = getErrorMessage(error)
    console.error(`[usbAccess] Could not ensure USB writability: ${message}`)
    return {
      volume,
      result: {
        writable: false,
        fixed: false,
        file_system: fileSystem,
        message,
      },
    }
  }
}

export async function ensureUsbWritable(args: Record<string, unknown>): Promise<string> {
  const outcome = await ensureUsbWritableInternal(args.drive_letter)
  return JSON.stringify(outcome.result)
}

export async function copyToUsbAuto(args: Record<string, unknown>): Promise<string> {
  const sourceRaw = typeof args.source_path === 'string' ? args.source_path.trim() : ''
  if (!sourceRaw) return 'source_path is required.'

  let letter: string
  try {
    letter = parseDriveLetter(args.drive_letter)
  } catch (error) {
    return getErrorMessage(error)
  }

  if (args.folder_name !== undefined && typeof args.folder_name !== 'string') {
    return 'folder_name must be a single valid folder name.'
  }
  const folderName = typeof args.folder_name === 'string' ? args.folder_name.trim() : ''
  if (
    folderName
    && (
      folderName === '.'
      || folderName === '..'
      || folderName !== path.win32.basename(folderName)
      || /[<>:"/\\|?*]/.test(folderName)
      || Array.from(folderName).some((character) => character.charCodeAt(0) < 32)
      || /[. ]$/.test(folderName)
    )
  ) {
    return 'folder_name must be a single valid folder name, not a path.'
  }

  try {
    if (process.platform !== 'win32') {
      return 'USB write-access repair is currently supported on Windows only.'
    }
    await getDetectedExternalDrives()
    const source = path.resolve(sourceRaw)
    if (!isAllowedFilePath(source)) {
      return 'The source path is outside the folders Jarvice is allowed to copy.'
    }
    if (!fs.existsSync(source)) return `Source path does not exist: ${source}`

    const driveRoot = `${letter}:\\`
    const targetDirectory = folderName ? path.join(driveRoot, folderName) : driveRoot
    if (fs.existsSync(targetDirectory) && !fs.statSync(targetDirectory).isDirectory()) {
      return `USB destination folder is not a directory: ${targetDirectory}`
    }
    const destination = path.join(targetDirectory, path.basename(source))
    if (!isAllowedFilePath(destination)) {
      throw new Error('The USB destination is outside the detected USB drive.')
    }
    if (fs.existsSync(destination)) {
      return `Destination already exists: ${destination}`
    }
    if (fs.statSync(source).isDirectory() && (path.resolve(source).toLowerCase() === path.resolve(destination).toLowerCase()
      || path.resolve(destination).toLowerCase().startsWith(`${path.resolve(source).toLowerCase()}${path.sep}`))) {
      throw new Error('A folder cannot be copied into itself or one of its subfolders.')
    }

    const readiness = await ensureUsbWritableInternal(`${letter}:`, targetDirectory)
    if (!readiness.result.writable || !readiness.volume) {
      return `USB copy was not started. ${readiness.result.message}`
    }

    const currentDrives = await getDetectedExternalDrives()
    const currentDrive = currentDrives.find((candidate) =>
      candidate.root[0].toUpperCase() === readiness.volume?.letter
      && candidate.deviceId === readiness.volume.drive.deviceId
      && candidate.size === readiness.volume.drive.size,
    )
    if (!currentDrive) throw new Error('USB identity changed after the write check; copy cancelled.')
    const currentVolume = await getUsbVolumeInfo(readiness.volume.letter, currentDrive)
    if (
      currentVolume.diskNumber !== readiness.volume.diskNumber
      || currentVolume.uniqueId !== readiness.volume.uniqueId
      || currentVolume.fileSystem !== readiness.volume.fileSystem
    ) {
      throw new Error('USB volume identity changed after the write check; copy cancelled.')
    }

    const createdDirectory = folderName && !fs.existsSync(targetDirectory)
    if (folderName) await fsExtra.ensureDir(targetDirectory)
    try {
      await copyAllowedPath(source, destination)
    } catch (error) {
      if (createdDirectory) await fsExtra.remove(targetDirectory)
      throw error
    }
    console.log(`[usbAccess] Copied ${source} to ${destination}.`)
    return `Copied "${path.basename(source)}" to ${destination}.`
  } catch (error) {
    const message = getErrorMessage(error)
    console.error(`[usbAccess] USB copy failed: ${message}`)
    return `USB copy failed: ${message}`
  }
}

export const ENSURE_USB_WRITABLE_TOOL = {
  name: 'ensure_usb_writable',
  description:
    'Checks whether a detected USB drive is writable. On Windows, it may request one administrator approval to clear disk-level read-only status and repair NTFS permissions for the signed-in user. FAT32/exFAT ACLs are not changed.',
  parameters: {
    type: 'OBJECT',
    properties: {
      drive_letter: { type: 'STRING', description: 'USB drive letter such as E:' },
    },
    required: ['drive_letter'],
  },
}
export const COPY_TO_USB_AUTO_TOOL = {
  name: 'copy_to_usb_auto',
  description:
    'Checks and, if needed, repairs write access on a detected USB drive before copying a source file or folder. It never overwrites an existing destination and uses the normal user account for copying.',
  parameters: {
    type: 'OBJECT',
    properties: {
      source_path: { type: 'STRING', description: 'Exact full path of the file/folder to copy' },
      drive_letter: { type: 'STRING', description: 'Destination USB drive letter such as E:' },
      folder_name: { type: 'STRING', description: 'Optional folder to create/use on the USB; the source item is copied inside it' },
    },
    required: ['source_path', 'drive_letter'],
  },
}
