import fs from 'node:fs'
import path from 'node:path'
import { runInteractiveTerminalCommand } from '../core/interactiveTerminal'
import { truncateTerminalOutput } from '../core/terminalOutput'
import {
  getDetectedExternalDrives,
  isAllowedFilePath,
  isProtectedFileOperationPath,
} from './fileController'
import { parseTerminalCommand, type TerminalCommandRequest } from './terminalCommandParser'

export const EXECUTE_TERMINAL_COMMAND_TOOL = {
  name: 'execute_terminal_command',
  description:
    'Runs one allowlisted operation in the shared PowerShell PTY: query a drive with Get-PSDrive, list one drive root with Get-ChildItem, or move an allowed user file/folder to a detected external drive root with Move-Item. Returns combined PowerShell output, limited to the last 50 lines. Arbitrary commands, recursive listings, file reads/copies, and command chaining are blocked.',
  parameters: {
    type: 'OBJECT',
    properties: {
      command: {
        type: 'STRING',
        description:
          'Supported requests: Get-PSDrive -Name E; Get-ChildItem E:\\; New-Item -ItemType Directory -Path "E:\\new-folder"; mkdir "E:\\new-folder"; or Move-Item -Path "$HOME\\Desktop\\folder" -Destination "E:" [-Force]. Requests are validated and restricted to a drive root or one new direct-child folder.',
      },
    },
    required: ['command'],
  },
}

function logCommandResult(result: Awaited<ReturnType<typeof runInteractiveTerminalCommand>>): void {
  console.info(
    `[Terminal] Tool result: started=${result.started}, completed=${result.completed}, running=${result.running}, succeeded=${result.succeeded}, outputChars=${result.output.length}.`,
  )
}

async function runTerminalCommand(command: string): Promise<string> {
  const result = await runInteractiveTerminalCommand(command)
  logCommandResult(result)
  const output = truncateTerminalOutput(result.output.trim())
  if (!result.started) {
    const status = result.running
      ? 'A previous PowerShell command is still running; this request has not been sent.'
      : 'The PowerShell request was not sent.'
    return `${status}${output ? `\n${output}` : ''}`
  }
  if (result.running) {
    return `Command is running in the background.${output ? `\nPartial PowerShell output:\n${output}` : '\nNo PowerShell output has arrived yet.'}`
  }
  if (!result.completed) {
    throw new Error(output || 'The PowerShell command stopped before returning a prompt.')
  }
  if (!result.succeeded) {
    throw new Error(output || 'PowerShell reported that the operation failed without returning output.')
  }
  return output
}

export async function executeTerminalCommand(args: Record<string, unknown>): Promise<string> {
  console.info('[Terminal] execute_terminal_command was called.')
  if (process.platform !== 'win32') {
    throw new Error('The PowerShell terminal tool is available on Windows only.')
  }

  let request: TerminalCommandRequest
  try {
    request = parseTerminalCommand(args.command)
  } catch (error) {
    console.warn('[Terminal] Request rejected by the allowlist:', error)
    throw error
  }
  console.info(`[Terminal] Allowlisted operation: ${request.type}.`)

  if (request.type === 'create-folder-on-drive') {
    const externalDrives = await getDetectedExternalDrives()
    if (!externalDrives.some((drive) => drive.root.toLowerCase() === request.driveRoot.toLowerCase())) {
      const error = `Destination is not a detected external drive: ${request.driveRoot}`
      console.warn(`[Terminal] Folder creation rejected: ${error} Detected drives: ${externalDrives.map((drive) => drive.root).join(', ') || 'none'}.`)
      throw new Error(error)
    }
    if (!fs.existsSync(request.driveRoot) || !fs.statSync(request.driveRoot).isDirectory()) {
      throw new Error(`Drive root is unavailable: ${request.driveRoot}`)
    }

    const folderPath = path.win32.join(request.driveRoot, request.folderName)
    if (fs.existsSync(folderPath)) {
      throw new Error(`Destination already exists: ${folderPath}`)
    }
    const quotePowerShellLiteral = (value: string) => `'${value.replace(/'/g, "''")}'`
    const createCommand = `New-Item -ItemType Directory -Path ${quotePowerShellLiteral(folderPath)} -ErrorAction Stop | Select-Object -ExpandProperty FullName`
    const result = await runInteractiveTerminalCommand(createCommand)
    logCommandResult(result)
    const output = truncateTerminalOutput(result.output.trim())
    if (!result.started) {
      return `Folder creation was not sent.${output ? `\n${output}` : ''}`
    }
    if (result.running) {
      return `Folder creation is still running and has not been verified.${output ? `\nPartial PowerShell output:\n${output}` : ''}`
    }
    if (!result.completed || !result.succeeded || !fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
      throw new Error(
        `${output || 'PowerShell did not create the requested folder.'}\nFolder exists=${fs.existsSync(folderPath)}.`,
      )
    }
    return `Folder created successfully: "${folderPath}".${output ? `\n${output}` : ''}`
  }

  if (request.type === 'drive-space') {
    const output = await runTerminalCommand(
      `Get-PSDrive -Name '${request.driveLetter}' -ErrorAction Stop | Format-List Name,Root,Used,Free`,
    )
    return `PowerShell drive information for ${request.driveLetter}:\\\n${output}`
  }

  if (request.type === 'list-drive-root') {
    const rootLiteral = `'${request.driveRoot.replace(/'/g, "''")}'`
    const output = await runTerminalCommand(
      `$entries = @(Get-ChildItem -LiteralPath ${rootLiteral} -Force -ErrorAction Stop); if ($entries.Count -eq 0) { 'No files or folders found in ${request.driveRoot}' } else { $entries | Select-Object Mode,Length,LastWriteTime,Name | Format-Table -AutoSize }`,
    )
    return `Root listing for ${request.driveRoot}:\n${output}`
  }

  const { source, driveRoot } = request
  if (!isAllowedFilePath(source)) {
    const error = 'The source must be inside an allowed user folder.'
    console.warn(`[Terminal] Move rejected: ${error}`)
    throw new Error(error)
  }
  if (isProtectedFileOperationPath(source)) {
    const error = 'Moving a protected user folder is not allowed.'
    console.warn(`[Terminal] Move rejected: ${error}`)
    throw new Error(error)
  }
  if (!fs.existsSync(source)) {
    throw new Error(`Source not found: ${source}`)
  }
  if (!fs.existsSync(driveRoot) || !fs.statSync(driveRoot).isDirectory()) {
    throw new Error(`Drive root is unavailable: ${driveRoot}`)
  }
  const externalDrives = await getDetectedExternalDrives()
  if (!externalDrives.some((drive) => drive.root.toLowerCase() === driveRoot.toLowerCase())) {
    const error = `Destination is not a detected external drive: ${driveRoot}`
    console.warn(`[Terminal] Move rejected: ${error} Detected drives: ${externalDrives.map((drive) => drive.root).join(', ') || 'none'}.`)
    throw new Error(error)
  }

  const destination = path.win32.join(driveRoot, path.win32.basename(source))
  if (fs.existsSync(destination)) {
    throw new Error(`Destination already exists: ${destination}`)
  }

  const quotePowerShellLiteral = (value: string) => `'${value.replace(/'/g, "''")}'`
  const terminalCommand = `Move-Item -LiteralPath ${quotePowerShellLiteral(source)} -Destination ${quotePowerShellLiteral(driveRoot)} -ErrorAction Stop`
  const result = await runInteractiveTerminalCommand(terminalCommand)
  logCommandResult(result)
  const output = truncateTerminalOutput(result.output.trim())
  if (!result.started) {
    return `${result.running ? 'A previous PowerShell command is still running; this move was not sent.' : 'The move was not sent.'}${output ? `\n${output}` : ''}`
  }
  if (result.running) {
    return `Command is running in the background. The move has not yet been verified.${output ? `\nPartial PowerShell output:\n${output}` : '\nNo PowerShell output has arrived yet.'}`
  }
  const sourceStillExists = fs.existsSync(source)
  const destinationExists = fs.existsSync(destination)

  if ((!result.completed || !result.succeeded) && !(destinationExists && !sourceStillExists)) {
    throw new Error(
      `${output || 'PowerShell reported that the move failed.'}\nMove state: source exists=${sourceStillExists}; destination exists=${destinationExists}.`,
    )
  }
  if (sourceStillExists || !destinationExists) {
    throw new Error(
      `PowerShell completed, but the move was not verified. Source exists=${sourceStillExists}; destination exists=${destinationExists}.${output ? `\n${output}` : ''}`,
    )
  }
  return `Move completed successfully: "${source}" -> "${destination}".${output ? `\n${output}` : ''}`
}
