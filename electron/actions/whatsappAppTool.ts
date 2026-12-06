import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import os from 'node:os'
import { closeApp } from './openApp'

const execAsync = promisify(exec)

export const WHATSAPP_APP_TOOL = {
  name: 'send_whatsapp_app_message',
  description: 'For a requested WhatsApp message, searches using the supplied contact name, opens the first visible result matching that name, sends the provided text, and verifies it appeared before reporting success. This is one complete workflow, not a search-only action.',
  parameters: {
    type: 'OBJECT',
    properties: {
      contactName: { type: 'STRING', description: 'The WhatsApp contact name to message.' },
      message: { type: 'STRING', description: 'The message to send.' },
    },
    required: ['contactName', 'message'],
  },
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForWhatsAppWindow(timeoutMs = 45_000): Promise<void> {
  const script = `
$ErrorActionPreference = 'Stop'
$deadline = (Get-Date).AddMilliseconds(${timeoutMs})
do {
  $window = Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.MainWindowHandle -ne 0 -and ($_.ProcessName -match 'WhatsApp' -or $_.MainWindowTitle -match 'WhatsApp')
  } | Select-Object -First 1
  if ($window) { 'READY'; exit 0 }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
'NOT_READY'
  `.trim()
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execAsync(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodedScript}`,
    { timeout: timeoutMs + 5000, windowsHide: true },
  )
  if (stdout.trim() !== 'READY') throw new Error('WhatsApp did not finish loading before the timeout.')
}

async function focusWhatsAppWindow(): Promise<void> {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class JarvisWindowFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr handle, int command);
}
'@
$window = Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $_.MainWindowHandle -ne 0 -and ($_.ProcessName -match 'WhatsApp' -or $_.MainWindowTitle -match 'WhatsApp')
} | Select-Object -First 1
if (-not $window) { throw 'WhatsApp window was not found.' }
[void][JarvisWindowFocus]::ShowWindowAsync($window.MainWindowHandle, 9)
if ([JarvisWindowFocus]::SetForegroundWindow($window.MainWindowHandle)) { 'FOCUSED' } else { 'NOT_FOCUSED' }
  `.trim()
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execAsync(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodedScript}`,
    { timeout: 10_000, windowsHide: true },
  )
  if (stdout.trim() !== 'FOCUSED') throw new Error('Could not bring the WhatsApp window to the foreground.')
}

async function focusWhatsAppSearchField(): Promise<boolean> {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
$window = Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $_.MainWindowHandle -ne 0 -and ($_.ProcessName -match 'WhatsApp' -or $_.MainWindowTitle -match 'WhatsApp')
} | Select-Object -First 1
if (-not $window) { throw 'WhatsApp window was not found.' }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
$elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$searchCandidates = @()
$otherInputCandidates = @()
foreach ($element in $elements) {
  $current = $element.Current
  $isTextInput = $current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -or $current.ControlType -eq [System.Windows.Automation.ControlType]::ComboBox
  if (-not $isTextInput -or $current.IsOffscreen -or -not $current.IsEnabled -or $current.BoundingRectangle.IsEmpty -or $current.BoundingRectangle.Width -lt 2) { continue }
  $description = "$($current.Name) $($current.AutomationId)"
  if ($description -match '(?i)search|contact|name or number|new chat|find') {
    $searchCandidates += $element
  } elseif ($description -notmatch '(?i)message|type a message|write a message') {
    $otherInputCandidates += $element
  }
}
$target = $null
if ($searchCandidates.Count -eq 1) { $target = $searchCandidates[0] }
elseif ($searchCandidates.Count -eq 0 -and $otherInputCandidates.Count -eq 1) { $target = $otherInputCandidates[0] }
if ($null -eq $target) { 'NOT_READY'; exit 0 }
$target.SetFocus()
'SEARCH_READY'
  `.trim()
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execAsync(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodedScript}`,
    { timeout: 10_000, windowsHide: true },
  )
  if (stdout.trim() === 'SEARCH_READY') return true
  if (stdout.trim() === 'NOT_READY') return false
  throw new Error('Windows returned an invalid WhatsApp search-focus result.')
}

async function waitForWhatsAppContactResult(contactName: string, timeoutMs = 5000): Promise<boolean> {
  const encodedContact = Buffer.from(contactName, 'utf8').toString('base64')
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
$contact = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedContact}'))
$deadline = (Get-Date).AddMilliseconds(${timeoutMs})
do {
  $window = Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.MainWindowHandle -ne 0 -and ($_.ProcessName -match 'WhatsApp' -or $_.MainWindowTitle -match 'WhatsApp')
  } | Select-Object -First 1
  if ($window) {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
    $elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($element in $elements) {
      if ($element.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit) { continue }
      $elementName = $element.Current.Name
      if ([string]::IsNullOrWhiteSpace($elementName)) { continue }
      if ($elementName.Trim().StartsWith($contact.Trim(), [StringComparison]::OrdinalIgnoreCase)) {
        'FOUND'; exit 0
      }
    }
  }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
'NOT_FOUND'
  `.trim()
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execAsync(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodedScript}`,
    { timeout: timeoutMs + 5000, windowsHide: true },
  )
  if (stdout.trim() === 'FOUND') return true
  if (stdout.trim() === 'NOT_FOUND') return false
  throw new Error('Windows returned an invalid WhatsApp contact-search result.')
}

type FocusedWhatsAppElement = {
  controlType: string
  focusedName: string
  focusedValue: string
  automationId: string
}

function isFocusedWhatsAppElement(value: unknown): value is FocusedWhatsAppElement {
  return typeof value === 'object'
    && value !== null
    && 'controlType' in value
    && typeof value.controlType === 'string'
    && 'focusedName' in value
    && typeof value.focusedName === 'string'
    && 'focusedValue' in value
    && typeof value.focusedValue === 'string'
    && 'automationId' in value
    && typeof value.automationId === 'string'
}

async function getFocusedWhatsAppElement(): Promise<FocusedWhatsAppElement> {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
$element = [System.Windows.Automation.AutomationElement]::FocusedElement
$controlType = ''
$focusedName = ''
$focusedValue = ''
$automationId = ''
if ($null -ne $element) {
  $controlType = $element.Current.ControlType.ProgrammaticName
  $focusedName = $element.Current.Name
  $automationId = $element.Current.AutomationId
  $value = $element.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty, $true)
  if ($value -is [string]) { $focusedValue = $value }
}
[pscustomobject]@{ controlType = $controlType; focusedName = $focusedName; focusedValue = $focusedValue; automationId = $automationId } | ConvertTo-Json -Compress
  `.trim()
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execAsync(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodedScript}`,
    { timeout: 10_000, windowsHide: true },
  )
  const result: unknown = JSON.parse(stdout)
  if (!isFocusedWhatsAppElement(result)) {
    throw new Error('Windows returned invalid WhatsApp UI Automation data.')
  }

  return result
}

async function isWhatsAppMessageComposerFocused(): Promise<boolean> {
  const focused = await getFocusedWhatsAppElement()
  const description = `${focused.focusedName} ${focused.automationId} ${focused.focusedValue}`
  return ['ControlType.Edit', 'ControlType.Document'].includes(focused.controlType)
    && /(message|type a message|write a message)/i.test(description)
}

async function waitForWhatsAppMessage(message: string, previousCount: number): Promise<boolean> {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
$message = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(message, 'utf8').toString('base64')}'))
$deadline = (Get-Date).AddSeconds(10)
do {
  $window = Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.MainWindowHandle -ne 0 -and ($_.ProcessName -match 'WhatsApp' -or $_.MainWindowTitle -match 'WhatsApp')
  } | Select-Object -First 1
  if ($window) {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
    $elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $matches = 0
    foreach ($item in $elements) {
      $text = $item.Current.Name
      if (-not [string]::IsNullOrWhiteSpace($text) -and $text.Contains($message)) { $matches++ }
      try {
        $value = $item.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty, $true)
        if ($value -is [string] -and $value.Contains($message)) { $matches++ }
      } catch {}
    }
    if ($matches -gt ${previousCount}) { 'CONFIRMED'; exit 0 }
  }
  Start-Sleep -Milliseconds 500
} while ((Get-Date) -lt $deadline)
'NOT_CONFIRMED'
  `.trim()
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execAsync(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodedScript}`,
    { timeout: 15_000, windowsHide: true },
  )
  if (stdout.trim() === 'CONFIRMED') return true
  if (stdout.trim() === 'NOT_CONFIRMED') return false
  throw new Error('Windows returned an invalid WhatsApp send-verification result.')
}

async function countWhatsAppMessage(message: string): Promise<number> {
  const encodedMessage = Buffer.from(message, 'utf8').toString('base64')
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
$message = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedMessage}'))
$window = Get-Process -ErrorAction SilentlyContinue | Where-Object {
  $_.MainWindowHandle -ne 0 -and ($_.ProcessName -match 'WhatsApp' -or $_.MainWindowTitle -match 'WhatsApp')
} | Select-Object -First 1
if (-not $window) { throw 'WhatsApp window was not found.' }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
$elements = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$matches = 0
foreach ($item in $elements) {
  $text = $item.Current.Name
  if (-not [string]::IsNullOrWhiteSpace($text) -and $text.Contains($message)) { $matches++ }
  try {
    $value = $item.GetCurrentPropertyValue([System.Windows.Automation.ValuePattern]::ValueProperty, $true)
    if ($value -is [string] -and $value.Contains($message)) { $matches++ }
  } catch {}
}
$matches
  `.trim()
  const encodedScript = Buffer.from(script, 'utf16le').toString('base64')
  const { stdout } = await execAsync(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodedScript}`,
    { timeout: 10_000, windowsHide: true },
  )
  const count = Number(stdout.trim())
  if (!Number.isInteger(count) || count < 0) {
    throw new Error('Windows returned an invalid WhatsApp message count.')
  }
  return count
}

export async function executeWhatsAppAppTool(args: Record<string, unknown>): Promise<string> {
  if (os.platform() !== 'win32') {
    return `WhatsApp Desktop automation requires Windows. Detected: ${os.platform()}`
  }

  const contactName = args.contactName
  const message = args.message
  if (typeof contactName !== 'string' || !contactName.trim()) {
    return 'WhatsApp message could not be sent: contactName is required.'
  }
  if (typeof message !== 'string' || !message.trim()) {
    return 'WhatsApp message could not be sent: message is required.'
  }

  const launchScript = '$ErrorActionPreference = "Stop"; Start-Process "whatsapp:"'
  const encodedScript = Buffer.from(launchScript, 'utf16le').toString('base64')
  try {
    await execAsync(
      `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encodedScript}`,
      { timeout: 10_000, windowsHide: true },
    )
  } catch (error: unknown) {
    return `Could not open WhatsApp Desktop: ${getErrorMessage(error)}`
  }

  let taskResult = ''
  let messageConfirmed = false
  try {
    await waitForWhatsAppWindow()
    await focusWhatsAppWindow()
    const { keyboard, Key } = await import('@nut-tree-fork/nut-js')

    await keyboard.pressKey(Key.LeftControl, Key.N)
    await keyboard.releaseKey(Key.LeftControl, Key.N)
    let searchReady = false
    for (let attempt = 0; attempt < 8; attempt++) {
      await wait(250)
      if (await focusWhatsAppSearchField()) {
        searchReady = true
        break
      }
    }

    if (!searchReady) {
      taskResult = 'WhatsApp is open but its contact search is not ready. No message was sent.'
    } else {
      await keyboard.pressKey(Key.LeftControl, Key.A)
      await keyboard.releaseKey(Key.LeftControl, Key.A)
      await keyboard.type(contactName)
      if (!await waitForWhatsAppContactResult(contactName)) {
        taskResult = `WhatsApp did not show a matching contact for "${contactName}". No message was sent.`
      } else {
        await keyboard.pressKey(Key.Down)
        await keyboard.releaseKey(Key.Down)
        await keyboard.pressKey(Key.Enter)
        await keyboard.releaseKey(Key.Enter)
        await wait(1000)

        if (!await isWhatsAppMessageComposerFocused()) {
          taskResult = `WhatsApp did not confirm that the chat with "${contactName}" is ready. No message was sent.`
        } else {
          const previousMessageCount = await countWhatsAppMessage(message)
          await keyboard.type(message)
          await wait(300)
          if (!await isWhatsAppMessageComposerFocused()) {
            taskResult = 'WhatsApp lost focus before the message could be sent. No message was sent.'
          } else {
            await keyboard.pressKey(Key.Enter)
            await keyboard.releaseKey(Key.Enter)
            messageConfirmed = await waitForWhatsAppMessage(message, previousMessageCount)
            taskResult = messageConfirmed
              ? `Message sent to ${contactName}. WhatsApp confirmed it in the chat.`
              : `I pressed send for "${contactName}", but WhatsApp did not confirm the message. Please check the chat before retrying.`
          }
        }
      }
    }
  } catch (error: unknown) {
    taskResult = `WhatsApp message could not be sent: ${getErrorMessage(error)}`
  }

  if (!messageConfirmed) return `${taskResult} WhatsApp was left open so you can check it.`

  const closeResult = await closeApp({ app_name: 'WhatsApp' })
  if (!closeResult.endsWith('band ho gaya.')) {
    return `${taskResult} WhatsApp could not be closed: ${closeResult}`
  }
  return `${taskResult}. WhatsApp closed.`
}
