import { BASIC_TOOLS, getTime, getDate, getSystemStatus } from './basicActions'
import {
  OPEN_APP_TOOL, openApp, OPEN_FOLDER_IN_VSCODE_TOOL, openFolderInVSCode, CLOSE_APP_TOOL, closeApp,
  LIST_OPEN_APPS_TOOL, listOpenApps, CLOSE_ALL_APPS_TOOL, closeAllApps,
  CLOSE_BACKGROUND_APPS_TOOL, closeBackgroundApps,
} from './openApp'
import { SHUTDOWN_COMPUTER_TOOL, shutdownComputer } from './systemPower'
import { SET_VOLUME_TOOL, setVolume, SET_BRIGHTNESS_TOOL, setBrightness, TOGGLE_DARK_MODE_TOOL, toggleDarkMode } from './systemControl'
import { CREATE_DOCUMENT_TOOL, FILE_CONTROLLER_TOOL, fileController, OPEN_FILE_TOOL, openFile } from './fileController'
import { GET_WEATHER_TOOL, getWeather } from './weather'
import {
  GET_NEWS_TOOL, getNews,
  GOOGLE_SEARCH_TOOL, googleSearch,
  IMAGE_SEARCH_TOOL, imageSearch,
  YOUTUBE_SEARCH_TOOL, youtubeSearch,
  DOWNLOAD_MEDIA_TOOL, downloadMedia,
  DOWNLOAD_FILE_TOOL, downloadFile,
  WEB_SEARCH_TOOL, webSearch,
  DISTANCE_SEARCH_TOOL, distanceSearch
} from './newsSearch'
import { SET_REMINDER_TOOL, setReminder, SNOOZE_REMINDER_TOOL, snoozeReminder, LIST_REMINDERS_TOOL, listReminders, CANCEL_REMINDER_TOOL, cancelReminder } from './reminder'
import { SYSTEM_MONITOR_TOOL, systemMonitorStatus } from './systemMonitor'
import { SEARCH_FILES_TOOL, searchFiles } from './searchFiles'
import { undoLast, undoHistory } from '../core/undo'
import { SHOPPING_SEARCH_TOOL, shoppingSearch } from './newsSearch'
import { DEEP_RESEARCH_TOOL, deepResearch } from './deepResearch'
import { WHATSAPP_APP_TOOL, executeWhatsAppAppTool } from './whatsappAppTool'
import { JARVIS_WINDOW_CONTROL_TOOL, controlJarvisWindow } from './windowControl'
import { isWebAgentRoutedToolName, LIVE_WEB_AGENT_TOOLS } from '../core/liveWebAgent'
import { INSTALL_SOFTWARE_TOOL, installSoftware } from './softwareInstaller'
import {
  ENSURE_USB_WRITABLE_TOOL,
  COPY_TO_USB_AUTO_TOOL,
  ensureUsbWritable,
  copyToUsbAuto,
} from './usbAccess'
import {
  FIX_REMOVABLE_DRIVE_POLICY_TOOL,
  fixRemovableDrivePolicy,
} from './removableDrivePolicy'
import {
  INSPECT_SCREEN_TOOL, inspectScreen,
  CLICK_AT_TOOL, clickAt,
  TYPE_TEXT_TOOL, typeText,
  PRESS_KEY_TOOL, pressKey,
  SCROLL_TOOL, scroll,
  WAIT_TOOL, waitFor,
} from './vision'
import {
  GET_UI_TREE_TOOL, getUiTree,
  CLICK_ELEMENT_TOOL, clickElement,
  TYPE_INTO_ELEMENT_TOOL, typeIntoElement,
  isEmptyUiTreeResult,
} from './tarsier'
import { EXECUTE_TERMINAL_COMMAND_TOOL, executeTerminalCommand } from './executeTerminalCommand'
import { GET_TERMINAL_STATUS_TOOL, getTerminalStatus } from './terminalStatus'
import { consumeRamCleanupApproval } from '../core/systemAwareness'
import {
  EXPORT_DARAZ_ORDERS_TOOL,
  exportDarazOrdersToExcel,
  EXPORT_VISIBLE_WEB_DATA_TOOL,
  exportVisibleWebDataToExcel,
} from './webAutomation'

type ToolContext = {
  userMessage: string
}
type ToolHandler = (args: Record<string, unknown>, context?: ToolContext) => Promise<string>

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function inspectScreenFallback(args: Record<string, unknown>): Promise<string> {
  const windowName = typeof args.window_name === 'string' ? args.window_name.trim() : ''
  if (!windowName) throw new Error('window_name is required for the emergency screenshot fallback.')
  if (typeof args.query !== 'string' || !args.query.trim()) {
    throw new Error('query is required for the emergency screenshot fallback.')
  }
  const tree = await getUiTree({ window_name: windowName })
  if (!isEmptyUiTreeResult(tree)) {
    throw new Error('Screenshot fallback is allowed only when Tarsier reports an empty UI tree for this window.')
  }
  return inspectScreen(args)
}

const UNDO_TOOL = {
  name: 'undo',
  description: 'Reverses the last file operation.',
  parameters: { type: 'OBJECT', properties: { action: { type: 'STRING' } }, required: [] },
}

export const ALL_TOOLS = [
  ...BASIC_TOOLS, OPEN_APP_TOOL, OPEN_FOLDER_IN_VSCODE_TOOL, CLOSE_APP_TOOL, LIST_OPEN_APPS_TOOL, CLOSE_ALL_APPS_TOOL,
  CLOSE_BACKGROUND_APPS_TOOL,
  SHUTDOWN_COMPUTER_TOOL, SET_VOLUME_TOOL, SET_BRIGHTNESS_TOOL, TOGGLE_DARK_MODE_TOOL,
  FILE_CONTROLLER_TOOL, CREATE_DOCUMENT_TOOL, OPEN_FILE_TOOL, GET_WEATHER_TOOL, GET_NEWS_TOOL, GOOGLE_SEARCH_TOOL,
  IMAGE_SEARCH_TOOL, YOUTUBE_SEARCH_TOOL, DOWNLOAD_MEDIA_TOOL, DOWNLOAD_FILE_TOOL, WEB_SEARCH_TOOL,
  DISTANCE_SEARCH_TOOL,
  SET_REMINDER_TOOL, SNOOZE_REMINDER_TOOL, LIST_REMINDERS_TOOL, CANCEL_REMINDER_TOOL,
  SYSTEM_MONITOR_TOOL, SEARCH_FILES_TOOL, UNDO_TOOL, SHOPPING_SEARCH_TOOL,
  EXPORT_DARAZ_ORDERS_TOOL, EXPORT_VISIBLE_WEB_DATA_TOOL,
  WHATSAPP_APP_TOOL, INSTALL_SOFTWARE_TOOL, ENSURE_USB_WRITABLE_TOOL, COPY_TO_USB_AUTO_TOOL,
  FIX_REMOVABLE_DRIVE_POLICY_TOOL,
  EXECUTE_TERMINAL_COMMAND_TOOL,
  GET_TERMINAL_STATUS_TOOL,
  JARVIS_WINDOW_CONTROL_TOOL,
  GET_UI_TREE_TOOL, CLICK_ELEMENT_TOOL, TYPE_INTO_ELEMENT_TOOL,
  INSPECT_SCREEN_TOOL, CLICK_AT_TOOL, TYPE_TEXT_TOOL, PRESS_KEY_TOOL, SCROLL_TOOL, WAIT_TOOL,
]

export const BROWSER_AGENT_TOOLS = [
  {
    name: 'browser_navigate',
    description: 'Open an HTTP or HTTPS URL in a new browser tab through the Jarvis browser extension.',
    parameters: { type: 'OBJECT', properties: { url: { type: 'STRING' } }, required: ['url'] },
  },
  {
    name: 'browser_snapshot',
    description: 'Read the current browser page and return fresh actionable element refs.',
    parameters: { type: 'OBJECT', properties: { mode: { type: 'STRING' }, window: { type: 'STRING' } } },
  },
  { name: 'browser_find', description: 'Find elements in the browser snapshot.', parameters: { type: 'OBJECT', properties: { role: { type: 'STRING' }, name: { type: 'STRING' } } } },
  { name: 'browser_read', description: 'Read browser page content or a selected element.', parameters: { type: 'OBJECT', properties: { ref: { type: 'STRING' } } } },
  { name: 'browser_click', description: 'Click an element in the browser extension.', parameters: { type: 'OBJECT', properties: { ref: { type: 'STRING' }, role: { type: 'STRING' }, name: { type: 'STRING' } } } },
  { name: 'browser_set', description: 'Set a browser element value.', parameters: { type: 'OBJECT', properties: { ref: { type: 'STRING' }, value: { type: 'STRING' } } } },
  {
    name: 'browser_fill_form',
    description: 'Fill a browser form.',
    parameters: {
      type: 'OBJECT',
      properties: {
        fields: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              ref: { type: 'STRING' },
              value: { type: 'STRING' },
            },
          },
        },
      },
      required: ['fields'],
    },
  },
  { name: 'browser_type', description: 'Type text into a browser element.', parameters: { type: 'OBJECT', properties: { ref: { type: 'STRING' }, text: { type: 'STRING' } } } },
  { name: 'browser_press', description: 'Press keys in the browser.', parameters: { type: 'OBJECT', properties: { ref: { type: 'STRING' }, keys: { type: 'STRING' } } } },
  { name: 'browser_hover', description: 'Hover a browser element.', parameters: { type: 'OBJECT', properties: { ref: { type: 'STRING' }, role: { type: 'STRING' }, name: { type: 'STRING' } } } },
  { name: 'browser_scroll', description: 'Scroll the browser page.', parameters: { type: 'OBJECT', properties: { direction: { type: 'STRING' }, amount: { type: 'NUMBER' } } } },
  { name: 'browser_wait', description: 'Wait for browser page state.', parameters: { type: 'OBJECT', properties: { ms: { type: 'NUMBER' }, text: { type: 'STRING' } } } },
  { name: 'browser_handle_dialog', description: 'Handle a browser dialog.', parameters: { type: 'OBJECT', properties: { accept: { type: 'BOOLEAN' }, promptText: { type: 'STRING' } } } },
  {
    name: 'browser_tabs',
    description: 'List all open tabs in the connected browser, or open, switch, or close a tab. List immediately before closing and use only the exact listed tabId; ask which one if the target is ambiguous.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', enum: ['list', 'open', 'select', 'close'] },
        url: { type: 'STRING' },
        tabId: { type: 'NUMBER' },
      },
      required: ['action'],
    },
  },
  { name: 'browser_context', description: 'Read current browser context.', parameters: { type: 'OBJECT', properties: { fast: { type: 'BOOLEAN' } } } },
  { name: 'browser_ask_user', description: 'Ask the user for non-secret browser clarification.', parameters: { type: 'OBJECT', properties: { prompt: { type: 'STRING' } } } },
  { name: 'select_dropdown', description: 'Select a native dropdown option.', parameters: { type: 'OBJECT', properties: { ref: { type: 'STRING' }, name: { type: 'STRING' } } } },
] as const

export const LIVE_GMAIL_TOOLS = [
  {
    name: 'gmail_list_unread',
    description: 'List unread Gmail messages with sender, subject, and snippet.',
    parameters: {
      type: 'OBJECT',
      properties: { maxResults: { type: 'NUMBER', description: 'Maximum number of messages, from 1 to 50.' } },
    },
  },
  {
    name: 'gmail_read_message',
    description: 'Read a Gmail message by its exact message ID.',
    parameters: {
      type: 'OBJECT',
      properties: { messageId: { type: 'STRING' } },
      required: ['messageId'],
    },
  },
  {
    name: 'gmail_mark_read',
    description: 'Mark a Gmail message as read by its exact message ID.',
    parameters: {
      type: 'OBJECT',
      properties: { messageId: { type: 'STRING' } },
      required: ['messageId'],
    },
  },
  {
    name: 'gmail_create_draft',
    description: 'Create a Gmail draft. Do not send it unless the user explicitly asks to send.',
    parameters: {
      type: 'OBJECT',
      properties: {
        to: { type: 'STRING' },
        subject: { type: 'STRING' },
        body: { type: 'STRING' },
        threadId: { type: 'STRING' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'gmail_update_draft',
    description: 'Update an existing Gmail draft by its exact draft ID.',
    parameters: {
      type: 'OBJECT',
      properties: {
        draftId: { type: 'STRING' },
        to: { type: 'STRING' },
        subject: { type: 'STRING' },
        body: { type: 'STRING' },
        threadId: { type: 'STRING' },
      },
      required: ['draftId', 'to', 'subject', 'body'],
    },
  },
  {
    name: 'gmail_send_draft',
    description: 'Send a previously reviewed Gmail draft by its exact draft ID. Only send when the user explicitly asks.',
    parameters: {
      type: 'OBJECT',
      properties: { draftId: { type: 'STRING' } },
      required: ['draftId'],
    },
  },
] as const

export const LEGACY_DESKTOP_AUTOMATION_TOOLS = new Set([
  'get_ui_tree',
  'click_element',
  'type_into_element',
  'inspect_screen',
  'click_at',
  'type_text',
  'press_key',
  'scroll',
  'wait',
])

export const GEMINI_LIVE_TOOLS = [
  ...ALL_TOOLS.filter(
    (tool) =>
      !LEGACY_DESKTOP_AUTOMATION_TOOLS.has(tool.name) &&
      !isWebAgentRoutedToolName(tool.name) &&
      tool.name !== 'youtube_search' &&
      tool.name !== 'image_search' &&
      tool.name !== 'inspect_screen' &&
      tool.name !== 'export_daraz_orders_to_excel' &&
      tool.name !== 'export_visible_web_data_to_excel',
  ),
  ...LIVE_GMAIL_TOOLS,
  ...LIVE_WEB_AGENT_TOOLS,
]

export const TEXT_CHAT_TOOLS = [
  ...ALL_TOOLS.filter(
    (tool) =>
      !isWebAgentRoutedToolName(tool.name) &&
      tool.name !== 'youtube_search',
  ),
  ...BROWSER_AGENT_TOOLS,
  DEEP_RESEARCH_TOOL,
]

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  get_time: () => getTime(),
  get_date: () => getDate(),
  system_status: () => getSystemStatus(),
  open_app: (args) => openApp(args),
  open_folder_in_vscode: (args) => openFolderInVSCode(args),
  close_app: (args) => closeApp(args),
  list_open_apps: () => listOpenApps(),
  close_all_apps: () => closeAllApps(),
  close_background_apps: async (_args, context) => {
    const approval = consumeRamCleanupApproval(context?.userMessage ?? '')
    if (!approval.authorized) {
      return 'Background-app cleanup was not authorized by a recent affirmative RAM-cleanup confirmation.'
    }
    return closeBackgroundApps(approval.protectedProcessName)
  },
  shutdown_computer: () => shutdownComputer(),
  set_volume: (args) => setVolume(args),
  set_brightness: (args) => setBrightness(args),
  toggle_dark_mode: (args) => toggleDarkMode(args),
  file_controller: (args, context) => fileController(args, context?.userMessage),
  create_document: (args, context) => fileController({ ...args, action: 'create_document' }, context?.userMessage),
  open_file: (args) => openFile(args),
  get_weather: (args) => getWeather(args),
  get_news: (args) => getNews(args),
  google_search: (args) => googleSearch(args),
  image_search: (args) => imageSearch(args),
  youtube_search: (args) => youtubeSearch(args),
  download_media: (args) => downloadMedia(args),
  download_file: (args) => downloadFile(args),
  web_search: (args) => webSearch(args),
  distance_search: (args) => distanceSearch(args),
  deep_research: (args) => deepResearch(args),
  set_reminder: (args) => setReminder(args),
  snooze_reminder: (args) => snoozeReminder(args),
  list_reminders: () => listReminders(),
  cancel_reminder: (args) => cancelReminder(args),
  shopping_search: (args) => shoppingSearch(args),
  export_daraz_orders_to_excel: (args) => exportDarazOrdersToExcel(args),
  export_visible_web_data_to_excel: (args) => exportVisibleWebDataToExcel(args),
  send_whatsapp_app_message: (args) => executeWhatsAppAppTool(args),
  install_software: (args) => installSoftware(args),
  ensure_usb_writable: (args) => ensureUsbWritable(args),
  copy_to_usb_auto: (args) => copyToUsbAuto(args),
  fix_removable_drive_policy: () => fixRemovableDrivePolicy(),
  execute_terminal_command: (args) => executeTerminalCommand(args),
  get_terminal_status: () => getTerminalStatus(),
  jarvis_window_control: (args) => controlJarvisWindow(args),
  get_ui_tree: (args) => getUiTree(args),
  click_element: (args) => clickElement(args),
  type_into_element: (args) => typeIntoElement(args),
  inspect_screen: (args) => inspectScreenFallback(args),
  click_at: (args) => clickAt(args),
  type_text: (args) => typeText(args),
  press_key: (args) => pressKey(args),
  scroll: (args) => scroll(args),
  wait: (args) => waitFor(args),
  system_monitor: () => systemMonitorStatus(),
  search_files: (args) => searchFiles(args),
  undo: async (args) => {
    const action = String(args?.action || 'undo').toLowerCase().trim()
    if (action === 'list') {
      const items = undoHistory()
      return items.length > 0 ? `Undo list:\n${items.join('\n')}` : 'List empty.'
    }
    return await undoLast()
  },
}

export async function executeTool(
  name: string,
  args: Record<string, unknown>,
  userMessage = '',
): Promise<string> {
  const handler = TOOL_HANDLERS[name]
  if (!handler) return `Unknown tool: ${name}`
  try {
    const result = await handler(args, { userMessage })
    return result
  } catch (error: unknown) {
    return `Tool '${name}' failed: ${getErrorMessage(error)}`
  }
}