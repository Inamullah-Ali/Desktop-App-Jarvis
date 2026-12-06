import os from 'node:os'
import path from 'node:path'

export type TerminalCommandRequest =
  | { type: 'drive-space'; driveLetter: string }
  | { type: 'list-drive-root'; driveRoot: string }
  | { type: 'create-folder-on-drive'; driveRoot: string; folderName: string }
  | { type: 'move-to-drive-root'; source: string; driveRoot: string }

function getDriveLetter(value: string): string {
  return value.toUpperCase()
}

function resolveSourcePath(value: string): string {
  const homePrefix = /^\$HOME\\/i
  const userProfilePrefix = /^\$env:USERPROFILE\\/i
  let source = value

  if (homePrefix.test(source)) {
    source = path.win32.join(os.homedir(), source.replace(homePrefix, ''))
  } else if (userProfilePrefix.test(source)) {
    source = path.win32.join(os.homedir(), source.replace(userProfilePrefix, ''))
  } else if (!path.win32.isAbsolute(source)) {
    throw new Error('Move source must be an absolute path or start with $HOME\\ or $env:USERPROFILE\\.')
  }

  return path.win32.resolve(source)
}

function unquotePowerShellValue(doubleQuoted: string | undefined, singleQuoted: string | undefined): string {
  return doubleQuoted ?? singleQuoted?.replace(/''/g, "'") ?? ''
}

function parseDriveRoot(value: string): string | undefined {
  const match = /^([a-z]):\\?$/i.exec(value)
  return match ? `${match[1].toUpperCase()}:\\` : undefined
}

function parseDriveFolder(value: string): { driveRoot: string; folderName: string } | undefined {
  const normalizedPath = path.win32.normalize(value).replace(/\\+$/, '')
  const parsedPath = path.win32.parse(normalizedPath)
  if (!/^[a-z]:\\$/i.test(parsedPath.root) || parsedPath.dir.toLowerCase() !== parsedPath.root.toLowerCase()) {
    return undefined
  }
  const folderName = parsedPath.base
  if (
    folderName === '.'
    || folderName === '..'
    || Array.from(folderName).some((character) => {
      const code = character.codePointAt(0) ?? 0
      return code < 0x20 || /[<>:"|?*]/.test(character)
    })
    || /[. ]$/.test(folderName)
  ) {
    return undefined
  }
  return { driveRoot: parsedPath.root.toUpperCase(), folderName }
}

export function parseTerminalCommand(value: unknown): TerminalCommandRequest {
  if (typeof value !== 'string') {
    throw new Error('command must be one supported PowerShell operation.')
  }
  const command = value.trim()

  const spaceMatch = /^Get-PSDrive\s+-Name\s+(?:'([a-z])'|"([a-z])"|([a-z]))$/i.exec(command)
  if (spaceMatch) {
    return {
      type: 'drive-space',
      driveLetter: getDriveLetter(spaceMatch[1] || spaceMatch[2] || spaceMatch[3]),
    }
  }

  const listMatch = /^Get-ChildItem(?:\s+-(?:LiteralPath|Path))?\s+(?:"([a-z]:\\?)"|'([a-z]:\\?)'|([a-z]:\\?))$/i.exec(command)
  if (listMatch) {
    const root = listMatch[1] || listMatch[2] || listMatch[3]
    return { type: 'list-drive-root', driveRoot: `${root[0].toUpperCase()}:\\` }
  }

  const createFolderMatch = /^(?:New-Item\s+-ItemType\s+Directory\s+-Path\s+(?:"([^"\r\n]+)"|'((?:[^']|'')+)')|New-Item\s+-Path\s+(?:"([^"\r\n]+)"|'((?:[^']|'')+)')\s+-ItemType\s+Directory)$/i.exec(command)
  const mkdirMatch = /^mkdir\s+(?:"([^"\r\n]+)"|'((?:[^']|'')+)')$/i.exec(command)
  const createMatch = createFolderMatch || mkdirMatch
  if (createMatch) {
    const folderPath = createFolderMatch
      ? unquotePowerShellValue(createFolderMatch[1] || createFolderMatch[3], createFolderMatch[2] || createFolderMatch[4])
      : unquotePowerShellValue(mkdirMatch?.[1], mkdirMatch?.[2])
    const folder = parseDriveFolder(folderPath)
    if (folder) return { type: 'create-folder-on-drive', ...folder }
  }

  const moveItemMatch = /^Move-Item\s+-(?:Path|LiteralPath)\s+(?:"([^"\r\n]+)"|'((?:[^']|'')+)')\s+-Destination\s+(?:"([^"\r\n]+)"|'((?:[^']|'')+)')(?:\s+-Force)?$/i.exec(command)
  const legacyMoveMatch = /^move\s+"([^"\r\n]+)"\s+"([a-z]:\\)"$/i.exec(command)
  const moveItemSource = moveItemMatch
    ? unquotePowerShellValue(moveItemMatch[1], moveItemMatch[2])
    : undefined
  const moveItemDestination = moveItemMatch
    ? unquotePowerShellValue(moveItemMatch[3], moveItemMatch[4])
    : undefined
  const moveDestinationRoot = moveItemDestination ? parseDriveRoot(moveItemDestination) : undefined
  if (moveItemMatch && moveDestinationRoot) {
    return {
      type: 'move-to-drive-root',
      source: resolveSourcePath(moveItemSource ?? ''),
      driveRoot: moveDestinationRoot,
    }
  }
  if (legacyMoveMatch) {
    return {
      type: 'move-to-drive-root',
      source: resolveSourcePath(legacyMoveMatch[1]),
      driveRoot: `${legacyMoveMatch[2][0].toUpperCase()}:\\`,
    }
  }

  throw new Error(
    'Only Get-PSDrive -Name <letter>, Get-ChildItem <drive root>, New-Item/mkdir for one direct child folder, or a validated Move-Item/move to a drive root is supported.',
  )
}
