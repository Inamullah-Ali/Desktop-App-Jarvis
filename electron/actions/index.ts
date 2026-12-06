import { BASIC_TOOLS, getTime, getDate, getSystemStatus } from './basicActions'
import {
  OPEN_APP_TOOL, openApp, OPEN_FOLDER_IN_VSCODE_TOOL, openFolderInVSCode, CLOSE_APP_TOOL, closeApp,
  LIST_OPEN_APPS_TOOL, listOpenApps, CLOSE_ALL_APPS_TOOL, closeAllApps,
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
  WEB_SEARCH_TOOL, webSearch
} from './newsSearch'
import { SET_REMINDER_TOOL, setReminder, SNOOZE_REMINDER_TOOL, snoozeReminder, LIST_REMINDERS_TOOL, listReminders, CANCEL_REMINDER_TOOL, cancelReminder } from './reminder'
import { SYSTEM_MONITOR_TOOL, systemMonitorStatus } from './systemMonitor'
import { SEARCH_FILES_TOOL, searchFiles } from './searchFiles'
import { undoLast, undoHistory } from '../core/undo'
import { BROWSER_CONTROL_TOOL, browserControl, SHOPPING_SEARCH_TOOL, shoppingSearch } from './newsSearch'
import { DEEP_RESEARCH_TOOL, deepResearch } from './deepResearch'
import { WHATSAPP_APP_TOOL, executeWhatsAppAppTool } from './whatsappAppTool'
import { JARVIS_WINDOW_CONTROL_TOOL, controlJarvisWindow } from './windowControl'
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
import {
  DELEGATE_TO_ECC_TOOL,
  DELEGATE_TO_AGENT_TOOL,
  GET_ECC_TASK_STATUS_TOOL,
  CANCEL_AGENT_TASK_TOOL,
  delegateToEcc,
  getEccTaskStatus,
  markEccTaskCancelling,
  type EmployeeCodePreview,
} from './softwareEmployee'
import { agentManager, type AgentTaskContext } from '../core/agentManager'
import { routeAgent } from '../core/agentRouter'
import { getConfigAccountUserId } from '../core/configManager'
import { EXECUTE_TERMINAL_COMMAND_TOOL, executeTerminalCommand } from './executeTerminalCommand'
import { GET_TERMINAL_STATUS_TOOL, getTerminalStatus } from './terminalStatus'

type ToolContext = {
  userMessage: string
  reportProgress?: (message: string, codePreview?: EmployeeCodePreview) => void | Promise<void>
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
  SHUTDOWN_COMPUTER_TOOL, SET_VOLUME_TOOL, SET_BRIGHTNESS_TOOL, TOGGLE_DARK_MODE_TOOL,
  FILE_CONTROLLER_TOOL, CREATE_DOCUMENT_TOOL, OPEN_FILE_TOOL, GET_WEATHER_TOOL, GET_NEWS_TOOL, GOOGLE_SEARCH_TOOL,
  IMAGE_SEARCH_TOOL, YOUTUBE_SEARCH_TOOL, DOWNLOAD_MEDIA_TOOL, DOWNLOAD_FILE_TOOL, WEB_SEARCH_TOOL,
  SET_REMINDER_TOOL, SNOOZE_REMINDER_TOOL, LIST_REMINDERS_TOOL, CANCEL_REMINDER_TOOL,
  SYSTEM_MONITOR_TOOL, SEARCH_FILES_TOOL, UNDO_TOOL, SHOPPING_SEARCH_TOOL, BROWSER_CONTROL_TOOL,
  WHATSAPP_APP_TOOL, INSTALL_SOFTWARE_TOOL, ENSURE_USB_WRITABLE_TOOL, COPY_TO_USB_AUTO_TOOL,
  FIX_REMOVABLE_DRIVE_POLICY_TOOL,
  EXECUTE_TERMINAL_COMMAND_TOOL,
  GET_TERMINAL_STATUS_TOOL,
  JARVIS_WINDOW_CONTROL_TOOL,
  GET_UI_TREE_TOOL, CLICK_ELEMENT_TOOL, TYPE_INTO_ELEMENT_TOOL,
  INSPECT_SCREEN_TOOL, CLICK_AT_TOOL, TYPE_TEXT_TOOL, PRESS_KEY_TOOL, SCROLL_TOOL, WAIT_TOOL,
]

export const GEMINI_LIVE_TOOLS = [
  ...ALL_TOOLS,
  DELEGATE_TO_ECC_TOOL,
  DELEGATE_TO_AGENT_TOOL,
  GET_ECC_TASK_STATUS_TOOL,
  CANCEL_AGENT_TASK_TOOL,
]

export const TEXT_CHAT_TOOLS = [...ALL_TOOLS, DEEP_RESEARCH_TOOL]

function startAgentInBackground(
  args: Record<string, unknown>,
  context: ToolContext | undefined,
  forcedAgent?: 'ecc',
): string {
  const task = typeof args.task === 'string' ? args.task.trim() : ''
  const userMessage = context?.userMessage.trim() || task
  if (!task && !userMessage) return 'An agent task description is required.'

  const requestedAgent = typeof args.agent === 'string' ? args.agent : undefined
  const route = forcedAgent
    ? { agentId: forcedAgent, reason: 'The ECC delegation tool was explicitly called.' }
    : routeAgent(`${userMessage}\n${task}`, requestedAgent)
  if (!route) return 'No supported agent matches this request. Coding, build, bug-fix, and project package-install tasks can be routed to ECC.'
  if (route.agentId !== 'ecc') {
    return `The ${route.agentId} agent is registered but does not have a task runner yet.`
  }

  const accountId = getConfigAccountUserId()
  if (!accountId) return 'Sign in before delegating a coding task.'

  const requestId = typeof args._jarvisRequestId === 'string' ? args._jarvisRequestId : undefined
  const start = agentManager.startAgentTask(
    route.agentId,
    userMessage || task,
    async (agentContext: AgentTaskContext) => {
      if (getConfigAccountUserId() !== accountId) {
        throw new Error('The signed-in account changed before the ECC task could start.')
      }
      return delegateToEcc(
        { ...args, task: task || userMessage },
        userMessage,
        (message) => agentContext.reportProgress(message),
        agentContext.taskId,
        agentContext.signal,
      )
    },
    { deduplicationKey: requestId, accountId },
  )

  if (!start.started) {
    if (start.state.status === 'working') {
      return `${start.state.name} is already working on another task. Check its current status before starting another one.`
    }
    if (start.state.status === 'cancelling') {
      return `${start.state.name} is still stopping its previous task. Wait until it is cancelled before starting another one.`
    }
    return `This request already has a ${start.state.status} result. Check its current status before retrying.`
  }
  return `Task started successfully. ${start.state.name} is working in the background.`
}

async function cancelAgentInBackground(args: Record<string, unknown>): Promise<string> {
  const agentId = typeof args.agent === 'string' ? args.agent : 'ecc'
  if (!['ecc', 'tester', 'researcher'].includes(agentId)) {
    return `Unsupported agent: ${agentId}.`
  }
  const accountId = getConfigAccountUserId()
  if (!accountId) return 'Sign in before managing background agent tasks.'

  const result = agentManager.cancelAgentTask(agentId, accountId)
  if (!result.requested) {
    return result.state?.status === 'working' || result.state?.status === 'cancelling'
      ? 'The active task could not be cancelled. It may belong to a different account.'
      : `There is no active ${agentId} task to cancel.`
  }
  if (agentId === 'ecc' && result.state?.taskId) {
    markEccTaskCancelling(accountId, result.state.taskId)
  }
  if (result.state?.taskId) {
    await agentManager.waitForAgentTask(agentId, result.state.taskId)
  }
  const finalState = agentManager.getAgentStates(accountId).find((agent) => agent.id === agentId)
  return finalState?.status === 'cancelled'
    ? `${finalState.name} task was stopped and cancelled.`
    : `${result.state?.name ?? agentId} cancellation was requested. Current status: ${finalState?.status ?? 'unknown'}.`
}

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  get_time: () => getTime(),
  get_date: () => getDate(),
  system_status: () => getSystemStatus(),
  open_app: (args) => openApp(args),
  open_folder_in_vscode: (args) => openFolderInVSCode(args),
  close_app: (args) => closeApp(args),
  list_open_apps: () => listOpenApps(),
  close_all_apps: () => closeAllApps(),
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
  deep_research: (args) => deepResearch(args),
  set_reminder: (args) => setReminder(args),
  snooze_reminder: (args) => snoozeReminder(args),
  list_reminders: () => listReminders(),
  cancel_reminder: (args) => cancelReminder(args),
  shopping_search: (args) => shoppingSearch(args),
  browser_control: (args) => browserControl(args),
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
  delegate_to_ecc: async (args, context) => startAgentInBackground(args, context, 'ecc'),
  delegate_to_agent: async (args, context) => startAgentInBackground(args, context),
  cancel_agent_task: (args) => cancelAgentInBackground(args),
  get_ecc_task_status: () => Promise.resolve(getEccTaskStatus()),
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
  reportProgress?: (message: string, codePreview?: EmployeeCodePreview) => void | Promise<void>,
): Promise<string> {
  const handler = TOOL_HANDLERS[name]
  if (!handler) return `Unknown tool: ${name}`
  try {
    const result = await handler(args, { userMessage, reportProgress })
    return result
  } catch (error: unknown) {
    if (name === 'delegate_to_ecc') throw error
    return `Tool '${name}' failed: ${getErrorMessage(error)}`
  }
}