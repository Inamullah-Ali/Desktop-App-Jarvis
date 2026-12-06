import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { parseTerminalCommand } from './terminalCommandParser.ts'

describe('parseTerminalCommand', () => {
  it('accepts drive-space and root-list requests', () => {
    assert.deepEqual(parseTerminalCommand('Get-PSDrive -Name E'), {
      type: 'drive-space',
      driveLetter: 'E',
    })
    assert.deepEqual(parseTerminalCommand('Get-ChildItem E:\\'), {
      type: 'list-drive-root',
      driveRoot: 'E:\\',
    })
  })

  it('resolves a quoted $HOME source and canonicalizes its drive root', () => {
    assert.deepEqual(
      parseTerminalCommand('Move-Item -Path "$HOME\\Desktop\\test folder" -Destination "E:" -Force'),
      {
        type: 'move-to-drive-root',
        source: path.win32.join(os.homedir(), 'Desktop', 'test folder'),
        driveRoot: 'E:\\',
      },
    )
  })

  it('continues to accept the validated legacy move form', () => {
    assert.deepEqual(
      parseTerminalCommand(`move "${path.win32.join(os.homedir(), 'Desktop', 'Stonic')}" "E:\\"`),
      {
        type: 'move-to-drive-root',
        source: path.win32.join(os.homedir(), 'Desktop', 'Stonic'),
        driveRoot: 'E:\\',
      },
    )
  })

  it('accepts single-quoted Move-Item requests and common Get-ChildItem path syntax', () => {
    assert.deepEqual(
      parseTerminalCommand(`Move-Item -LiteralPath '${path.win32.join(os.homedir(), 'Desktop', 'text folder')}' -Destination 'E:\\' -Force`),
      {
        type: 'move-to-drive-root',
        source: path.win32.join(os.homedir(), 'Desktop', 'text folder'),
        driveRoot: 'E:\\',
      },
    )
    assert.deepEqual(parseTerminalCommand(`Get-ChildItem -Path 'E:\\'`), {
      type: 'list-drive-root',
      driveRoot: 'E:\\',
    })
  })

  it('allows creating one new folder directly under a drive root', () => {
    assert.deepEqual(parseTerminalCommand(`New-Item -ItemType Directory -Path 'E:\\testing'`), {
      type: 'create-folder-on-drive',
      driveRoot: 'E:\\',
      folderName: 'testing',
    })
    assert.deepEqual(parseTerminalCommand('mkdir "E:\\new folder"'), {
      type: 'create-folder-on-drive',
      driveRoot: 'E:\\',
      folderName: 'new folder',
    })
  })

  it('rejects arbitrary or chained shell commands', () => {
    assert.throws(() => parseTerminalCommand('Get-ChildItem -Recurse C:\\; Remove-Item C:\\temp'))
    assert.throws(() => parseTerminalCommand('Copy-Item C:\\temp E:\\'))
    assert.throws(() => parseTerminalCommand(`New-Item -Path 'E:\\testing'`))
    assert.throws(() => parseTerminalCommand(`New-Item -ItemType Directory -Path 'E:\\nested\\testing'`))
  })
})
