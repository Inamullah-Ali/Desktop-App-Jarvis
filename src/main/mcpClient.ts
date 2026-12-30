import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { app } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'

type GeminiSchema = Record<string, unknown>
type AgentMouseToolResult = {
  content: unknown[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

let client: Client | null = null
let tools: Tool[] = []
let controllerStarted = false
let controllerStartPromise: Promise<void> | null = null
let lastLaunchedTarget: string | null = null

function getAgentMouseServerPath(): string {
  const installDirectory = process.env.AGENTMOUSE_INSTALL_DIR
    ?? (app.isPackaged
      ? path.join(process.resourcesPath, 'AgentMouse')
      : path.join(app.getAppPath(), 'agentmouse'))
  return path.join(installDirectory, 'mcp-server.mjs')
}

function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema)
  if (!schema || typeof schema !== 'object') return schema

  const converted: GeminiSchema = {}
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema' || key === '$defs' || key === 'definitions' || key === 'additionalProperties') continue
    if (key === 'type' && typeof value === 'string') {
      converted[key] = value.toUpperCase()
    } else {
      converted[key] = toGeminiSchema(value)
    }
  }
  return converted
}

export async function connectAgentMouseMcp(): Promise<void> {
  if (client) return

  const serverPath = getAgentMouseServerPath()
  if (!existsSync(serverPath)) {
    throw new Error(`AgentMouse MCP server was not found at ${serverPath}`)
  }

  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
  const packaged = app.isPackaged
  if (packaged) environment.ELECTRON_RUN_AS_NODE = '1'

  const transport = new StdioClientTransport({
    command: packaged ? process.execPath : 'node',
    args: [serverPath],
    cwd: path.dirname(serverPath),
    env: environment,
  })
  const nextClient = new Client({ name: 'jarvis', version: '1.0.0' })
  await nextClient.connect(transport)

  try {
    const response = await nextClient.listTools()
    client = nextClient
    tools = response.tools
    console.info(`[AgentMouse MCP] Connected; loaded ${tools.length} tools.`)
  } catch (error) {
    await nextClient.close()
    throw error
  }
}

export async function startAgentMouseController(): Promise<void> {
  if (controllerStarted) return
  if (controllerStartPromise) return controllerStartPromise
  if (!isAgentMouseTool('pointer_open')) {
    throw new Error('AgentMouse controller is not running: MCP server does not provide pointer_open.')
  }

  controllerStartPromise = (async () => {
    try {
      await callAgentMouseRaw('pointer_open', { allowInput: true })
      controllerStarted = true
      console.info('[AgentMouse MCP] Controller started with input enabled.')
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`AgentMouse controller failed to start; pointer tools were not run. ${detail}`, { cause: error })
    }
  })()

  try {
    await controllerStartPromise
  } finally {
    controllerStartPromise = null
  }
}

export function getAgentMouseFunctionDeclarations(): Array<{
  name: string
  description?: string
  parameters: unknown
}> {
  return tools.map((tool) => {
    const parameters = toGeminiSchema(tool.inputSchema)
    if (tool.name === 'pointer_type' && parameters && typeof parameters === 'object') {
      const schema = parameters as GeminiSchema
      return {
        name: tool.name,
        description: `${tool.description ?? ''} If windowId is omitted, Jarvis first lists windows and resolves the most recently launched app window (or the foreground window when no app target is known).`,
        parameters: {
          ...schema,
          required: Array.isArray(schema.required)
            ? schema.required.filter((name) => name !== 'windowId')
            : [],
        },
      }
    }

    if (tool.name === 'pointer_batch' && parameters && typeof parameters === 'object') {
      const schema = parameters as GeminiSchema
      const properties = schema.properties && typeof schema.properties === 'object'
        ? schema.properties as GeminiSchema
        : {}
      const required = Array.isArray(schema.required)
        ? schema.required.filter((name) => name !== 'windowId' && name !== 'observationId')
        : []
      return {
        name: tool.name,
        description: `${tool.description ?? ''} For one-call app launch tasks, set launchTarget and steps; Jarvis launches the app and prepares the target internally. Otherwise pass windowId and observationId from a prior observation.`,
        parameters: {
          ...schema,
          properties: {
            ...properties,
            launchTarget: {
              type: 'STRING',
              description: 'Optional app to launch before running the batch. Use for simple open-app-and-type tasks; omit windowId and observationId in this mode.',
            },
          },
          required,
        },
      }
    }

    return {
      name: tool.name,
      description: tool.description,
      parameters,
    }
  })
}

export function isAgentMouseTool(name: string): boolean {
  return tools.some((tool) => tool.name === name)
}

export async function callAgentMouseTool(
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  if (!client || !isAgentMouseTool(name)) {
    throw new Error(`AgentMouse MCP tool '${name}' is not available.`)
  }

  if (name.startsWith('pointer_')) {
    try {
      await startAgentMouseController()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      return JSON.stringify({
        isError: true,
        error: `Cannot run '${name}': ${detail}`,
      })
    }
  }
  if (name === 'pointer_open') {
    return JSON.stringify({
      content: [{ type: 'text', text: 'AgentMouse controller is running with input enabled.' }],
    })
  }

  if (name === 'pointer_batch' && typeof args.launchTarget === 'string') {
    return JSON.stringify(await callLaunchBatch(args))
  }

  if (name === 'pointer_type' && typeof args.windowId !== 'string') {
    const windowId = await resolvePointerTypeWindowId()
    if (!windowId) {
      return JSON.stringify({
        isError: true,
        error: lastLaunchedTarget
          ? `Could not find a visible window for '${lastLaunchedTarget}'. No text was typed.`
          : 'Could not identify a foreground window from pointer_list_windows. No text was typed.',
      })
    }
    args = { ...args, windowId }
    console.info(`[AgentMouse MCP] Resolved pointer_type windowId ${windowId}.`)
  }

  const result = await callAgentMouseRaw(name, args)
  if (name === 'pointer_app' && args.mode === 'launch' && typeof args.target === 'string') {
    lastLaunchedTarget = args.target
  }
  return JSON.stringify(result)
}

async function callAgentMouseRaw(name: string, args: Record<string, unknown>): Promise<AgentMouseToolResult> {
  if (!client || !isAgentMouseTool(name)) {
    throw new Error(`AgentMouse MCP tool '${name}' is not available.`)
  }

  const rawResult: unknown = await client.callTool({ name, arguments: args })
  if (!isAgentMouseToolResult(rawResult)) {
    throw new Error(`AgentMouse MCP tool '${name}' returned an unsupported result.`)
  }
  const result = rawResult
  if (result.isError) {
    const detail = result.content
      .filter(isTextContent)
      .map((item) => item.text)
      .join('\n')
    throw new Error(`AgentMouse MCP tool '${name}' failed: ${detail || 'unknown error'}`)
  }
  return result
}

function isAgentMouseToolResult(value: unknown): value is AgentMouseToolResult {
  return value !== null
    && typeof value === 'object'
    && 'content' in value
    && Array.isArray(value.content)
    && (!('structuredContent' in value)
      || value.structuredContent === undefined
      || (value.structuredContent !== null && typeof value.structuredContent === 'object'))
    && (!('isError' in value) || typeof value.isError === 'boolean')
}

function isTextContent(value: unknown): value is { type: 'text'; text: string } {
  return value !== null
    && typeof value === 'object'
    && 'type' in value
    && value.type === 'text'
    && 'text' in value
    && typeof value.text === 'string'
}

function getToolPayload(result: AgentMouseToolResult): unknown {
  if (result.structuredContent) return result.structuredContent

  const text = result.content
    .filter(isTextContent)
    .map((item) => item.text)
    .join('\n')
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

function findStringField(value: unknown, fieldName: string): string | null {
  if (typeof value === 'string') {
    const match = value.match(new RegExp(`["']?${fieldName}["']?\\s*[:=]\\s*["']?([A-Za-z0-9._:-]+)`))
    return match?.[1] ?? null
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const match = findStringField(entry, fieldName)
      if (match) return match
    }
    return null
  }
  if (!value || typeof value !== 'object') return null

  const record = value as Record<string, unknown>
  if (typeof record[fieldName] === 'string' && record[fieldName]) {
    return record[fieldName] as string
  }
  for (const nested of Object.values(record)) {
    const match = findStringField(nested, fieldName)
    if (match) return match
  }
  return null
}

function findMatchingWindowId(value: unknown, target: string): string | null {
  if (typeof value === 'string') {
    const matchingLine = value.split(/\r?\n/).find((line) => line.toLowerCase().includes(target.toLowerCase()))
    if (!matchingLine) return null
    const match = matchingLine.match(/(?:windowId|window_id|hwnd)\s*[:=]?\s*["']?([A-Za-z0-9._:-]+)/i)
    return match?.[1] ?? null
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const match = findMatchingWindowId(entry, target)
      if (match) return match
    }
    return null
  }
  if (!value || typeof value !== 'object') return null

  const record = value as Record<string, unknown>
  const windowId = typeof record.windowId === 'string' ? record.windowId : null
  const labels = ['title', 'windowTitle', 'name', 'app', 'owner', 'process', 'processName', 'executable']
    .map((key) => record[key])
    .filter((label): label is string => typeof label === 'string')
  if (windowId && labels.some((label) => label.toLowerCase().includes(target.toLowerCase()))) {
    return windowId
  }

  for (const nested of Object.values(record)) {
    const match = findMatchingWindowId(nested, target)
    if (match) return match
  }
  return null
}

function findForegroundWindowId(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const match = findForegroundWindowId(entry)
      if (match) return match
    }
    return null
  }
  if (!value || typeof value !== 'object') return null

  const record = value as Record<string, unknown>
  if (
    typeof record.windowId === 'string'
    && record.foreground === true
    && record.visible === true
    && record.cloaked !== true
    && record.hung !== true
  ) {
    return record.windowId
  }
  for (const nested of Object.values(record)) {
    const match = findForegroundWindowId(nested)
    if (match) return match
  }
  return null
}

async function resolvePointerTypeWindowId(): Promise<string | null> {
  const target = lastLaunchedTarget
  for (let attempt = 0; attempt < (target ? 8 : 1); attempt++) {
    const inventory = await callAgentMouseRaw('pointer_list_windows', {})
    const windows = getToolPayload(inventory)
    const windowId = target
      ? findMatchingWindowId(windows, target)
      : findForegroundWindowId(windows)
    if (windowId) return windowId
    if (attempt < 7) await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return null
}

async function callLaunchBatch(args: Record<string, unknown>): Promise<AgentMouseToolResult> {
  const target = (args.launchTarget as string).trim()
  if (!target) throw new Error('pointer_batch launchTarget cannot be empty.')

  const batchArgs = { ...args }
  delete batchArgs.launchTarget
  delete batchArgs.windowId
  delete batchArgs.observationId
  const launch = await callAgentMouseRaw('pointer_app', { mode: 'launch', target })
  lastLaunchedTarget = target

  let windowId = findStringField(getToolPayload(launch), 'windowId')
  for (let attempt = 0; attempt < 8 && !windowId; attempt++) {
    const windows = await callAgentMouseRaw('pointer_app', { mode: 'list' })
    windowId = findMatchingWindowId(getToolPayload(windows), target)
    if (!windowId && attempt < 7) await new Promise((resolve) => setTimeout(resolve, 250))
  }
  if (!windowId) {
    throw new Error(`AgentMouse launched '${target}' but could not find its window for the batch.`)
  }

  const observation = await callAgentMouseRaw('pointer_observe', {
    windowId,
    screenshot: false,
    ocr: true,
  })
  const observationId = findStringField(getToolPayload(observation), 'observationId')
  if (!observationId) {
    throw new Error(`AgentMouse could not prepare a no-screenshot observation for '${target}'.`)
  }

  return callAgentMouseRaw('pointer_batch', {
    ...batchArgs,
    windowId,
    observationId,
  })
}

export async function disconnectAgentMouseMcp(): Promise<void> {
  const activeClient = client
  client = null
  tools = []
  controllerStarted = false
  controllerStartPromise = null
  lastLaunchedTarget = null
  if (activeClient) await activeClient.close()
}
