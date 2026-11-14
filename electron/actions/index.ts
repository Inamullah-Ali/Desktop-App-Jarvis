import { BASIC_TOOLS, getTime, getDate, getSystemStatus } from './basicActions'
import {
  OPEN_APP_TOOL, openApp, CLOSE_APP_TOOL, closeApp,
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

type ToolContext = { userMessage: string }
type ToolHandler = (args: Record<string, unknown>, context?: ToolContext) => Promise<string>

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const UNDO_TOOL = {
  name: 'undo',
  description: 'Reverses the last file operation.',
  parameters: { type: 'OBJECT', properties: { action: { type: 'STRING' } }, required: [] },
}

export const ALL_TOOLS = [
  ...BASIC_TOOLS, OPEN_APP_TOOL, CLOSE_APP_TOOL, LIST_OPEN_APPS_TOOL, CLOSE_ALL_APPS_TOOL,
  SHUTDOWN_COMPUTER_TOOL, SET_VOLUME_TOOL, SET_BRIGHTNESS_TOOL, TOGGLE_DARK_MODE_TOOL,
  FILE_CONTROLLER_TOOL, CREATE_DOCUMENT_TOOL, OPEN_FILE_TOOL, GET_WEATHER_TOOL, GET_NEWS_TOOL, GOOGLE_SEARCH_TOOL,
  IMAGE_SEARCH_TOOL, YOUTUBE_SEARCH_TOOL, DOWNLOAD_MEDIA_TOOL, DOWNLOAD_FILE_TOOL, WEB_SEARCH_TOOL,
  SET_REMINDER_TOOL, SNOOZE_REMINDER_TOOL, LIST_REMINDERS_TOOL, CANCEL_REMINDER_TOOL,
  SYSTEM_MONITOR_TOOL, SEARCH_FILES_TOOL, UNDO_TOOL, SHOPPING_SEARCH_TOOL, BROWSER_CONTROL_TOOL,
  WHATSAPP_APP_TOOL,
  JARVIS_WINDOW_CONTROL_TOOL,
]

export const TEXT_CHAT_TOOLS = [...ALL_TOOLS, DEEP_RESEARCH_TOOL]

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  get_time: () => getTime(),
  get_date: () => getDate(),
  system_status: () => getSystemStatus(),
  open_app: (args) => openApp(args),
  close_app: (args) => closeApp(args),
  list_open_apps: () => listOpenApps(),
  close_all_apps: () => closeAllApps(),
  shutdown_computer: () => shutdownComputer(),
  set_volume: (args) => setVolume(args),
  set_brightness: (args) => setBrightness(args),
  toggle_dark_mode: (args) => toggleDarkMode(args),
  file_controller: (args, context) => fileController(args, context?.userMessage),
  create_document: (args) => fileController({ ...args, action: 'create_document' }),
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
  jarvis_window_control: (args) => controlJarvisWindow(args),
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

export async function executeTool(name: string, args: Record<string, unknown>, userMessage = ''): Promise<string> {
  const handler = TOOL_HANDLERS[name]
  if (!handler) return `Unknown tool: ${name}`
  try {
    const result = await handler(args, { userMessage })
    return result
  } catch (error: unknown) { return `Tool '${name}' failed: ${getErrorMessage(error)}` }
}