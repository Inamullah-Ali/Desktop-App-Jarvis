import { execFileSync, execSync } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32') {
  throw new Error('The Jarvis Native Messaging helper currently builds on Windows only.')
}

const root = fileURLToPath(new URL('../', import.meta.url))
const vswhere = join(
  process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
  'Microsoft Visual Studio',
  'Installer',
  'vswhere.exe'
)
const installation = execFileSync(
  vswhere,
  [
    '-latest',
    '-products',
    '*',
    '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property',
    'installationPath'
  ],
  { encoding: 'utf8' }
).trim()
if (!installation)
  throw new Error(
    'Install Visual Studio C++ Build Tools to build the Chrome Native Messaging helper.'
  )

const vcvars = join(installation, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat')
const source = join(root, 'scripts', 'native-host.c')
const outputDirectory = join(root, 'build', 'jarvis-native-host')
const outputName = `jarvis-native-host-${Date.now()}-${process.pid}.exe`
const output = join(outputDirectory, outputName)
const currentBuild = join(outputDirectory, 'current.json')
await mkdir(outputDirectory, { recursive: true })
const temporaryDirectory = await mkdtemp(join(tmpdir(), 'jarvis-native-host-'))

try {
  const object = join(temporaryDirectory, 'native-host.obj')
  const command = `call "${vcvars}" >nul && cl.exe /nologo /O2 /W4 /D_CRT_SECURE_NO_WARNINGS /Fo:"${object}" "${source}" /link ws2_32.lib advapi32.lib /SUBSYSTEM:CONSOLE /OUT:"${output}"`
  execSync(command, { stdio: 'inherit', shell: process.env['ComSpec'] ?? 'cmd.exe' })
  const pendingBuild = `${currentBuild}.${process.pid}.tmp`
  await writeFile(pendingBuild, JSON.stringify({ file: outputName }), 'utf8')
  await rename(pendingBuild, currentBuild)
  console.info(`Built Native Messaging helper: ${output}`)
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true })
}
