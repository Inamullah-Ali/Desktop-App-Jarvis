import { app } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runEccSoftwareTask } from '../core/eccEmployee'
import { getConfigAccountUserId, sanitizeApiKeyText } from '../core/configManager'

export type EmployeeCodePreview = {
  filePath: string
  content: string
  truncated: boolean
}

type EmployeeProgress = (
  message: string,
  codePreview?: EmployeeCodePreview,
) => void | Promise<void>

export const DELEGATE_TO_ECC_TOOL = {
  name: 'delegate_to_ecc',
  description: 'Start software development, coding, debugging, code review, or project dependency installation with the ECC Software Development Employee in the background. This tool returns immediately; tell the user the task has started, and use get_ecc_task_status for progress or the final report. Do not use for ordinary desktop tasks.',
  parameters: {
    type: 'OBJECT',
    properties: {
      task: { type: 'STRING', description: 'The original software development request from the user.' },
      project_path: {
        type: 'STRING',
        description: 'Exact absolute path of the project folder when the user named it or it was created/selected earlier in this conversation. Use only a path grounded in the conversation.',
      },
      project_folder: {
        type: 'STRING',
        description: 'Exact existing folder name explicitly mentioned by the user when its absolute path is not available. The bridge resolves a unique match in Desktop, Documents, Downloads, or the home folder.',
      },
    },
    required: ['task'],
  },
}

export const GET_ECC_TASK_STATUS_TOOL = {
  name: 'get_ecc_task_status',
  description: 'Read the latest ECC task progress, completion report, changed files, and checks for the signed-in user. Call this whenever the user asks where coding work has reached, whether it finished, or why it stopped. Report the returned status; do not merely promise to check.',
  parameters: {
    type: 'OBJECT',
    properties: {},
    required: [],
  },
}

export const CANCEL_AGENT_TASK_TOOL = {
  name: 'cancel_agent_task',
  description: 'Stop the currently running background agent task. Use this when the user explicitly says stop/cancel, or when they correct or replace an in-progress coding request. Confirm cancellation only when this tool reports it was cancelled.',
  parameters: {
    type: 'OBJECT',
    properties: {
      agent: {
        type: 'STRING',
        enum: ['ecc', 'tester', 'researcher'],
        description: 'Optional agent to stop. Defaults to ECC.',
      },
    },
    required: [],
  },
}

export const DELEGATE_TO_AGENT_TOOL = {
  name: 'delegate_to_agent',
  description: 'Start a supported specialist agent in the background and return immediately. Route coding, builds, bug fixes, and project package/library installation to ECC. Do not claim that the work is finished until its status says done.',
  parameters: {
    type: 'OBJECT',
    properties: {
      task: { type: 'STRING', description: 'The user request or task for the specialist agent.' },
      agent: {
        type: 'STRING',
        enum: ['ecc', 'tester', 'researcher'],
        description: 'Optional specialist agent. If omitted, Jarvis routes software-development requests to ECC.',
      },
      project_path: {
        type: 'STRING',
        description: 'Exact absolute path of the project folder when the user named it or it was created/selected earlier in this conversation. Use only a path grounded in the conversation.',
      },
      project_folder: {
        type: 'STRING',
        description: 'Exact existing folder name explicitly mentioned by the user when its absolute path is not available.',
      },
    },
    required: ['task'],
  },
}

type EccTaskStatus = {
  taskId: string
  request: string
  status: 'running' | 'cancelling' | 'completed' | 'completed_with_issues' | 'incomplete' | 'failed' | 'cancelled'
  currentStep: string
  progress: string[]
  projectRoot?: string
  report?: string
  startedAt: number
  updatedAt: number
}

const completedDelegations = new Map<string, Promise<string>>()
const latestTaskByUser = new Map<string, EccTaskStatus>()
const MAX_CACHED_DELEGATIONS = 128
const lastAuthorizedProjectRootByUser = new Map<string, string>()

function updateTaskStatus(userId: string | null, update: EccTaskStatus): void {
  if (!userId) return
  latestTaskByUser.set(userId, update)
  while (latestTaskByUser.size > 32) {
    const oldestUserId = latestTaskByUser.keys().next().value
    if (!oldestUserId) break
    latestTaskByUser.delete(oldestUserId)
  }
}

export function getEccTaskStatus(): string {
  const userId = getConfigAccountUserId()
  if (!userId) return 'ECC task status is unavailable because no user is signed in.'
  const status = latestTaskByUser.get(userId)
  if (!status) return 'No ECC task has been recorded during this Jarvis app session.'
  return JSON.stringify(status, null, 2)
}

export function markEccTaskCancelling(userId: string, taskId: string): void {
  const status = latestTaskByUser.get(userId)
  if (!status || status.taskId !== taskId || status.status !== 'running') return
  const cancelling: EccTaskStatus = {
    ...status,
    status: 'cancelling',
    currentStep: 'Stopping the task and its project command.',
    updatedAt: Date.now(),
  }
  updateTaskStatus(userId, cancelling)
}

function isWithinPath(root: string, target: string): boolean {
  const relativePath = path.relative(root, target)
  return relativePath === ''
    || (relativePath !== '..'
      && !relativePath.startsWith(`..${path.sep}`)
      && !path.isAbsolute(relativePath))
}

function resolveProjectPath(requestedPath: string): string {
  if (!path.isAbsolute(requestedPath)) {
    throw new Error('The project path provided by Jarvis must be absolute.')
  }
  const projectRoot = fs.realpathSync(requestedPath)
  const homeRoot = fs.realpathSync(os.homedir())
  if (!isWithinPath(homeRoot, projectRoot)) {
    throw new Error('A project folder resolved automatically must be inside your home directory.')
  }
  if (!fs.statSync(projectRoot).isDirectory()) {
    throw new Error('The selected project path is not a directory.')
  }
  return projectRoot
}

function isNewProjectRequest(userMessage: string): boolean {
  return /\b(?:new|fresh|from scratch)\b[\s\S]{0,32}\b(?:project|app|application|website|site)\b|\bcreate\b[\s\S]{0,40}\bnew\s+(?:project|app|application|website|site)\b|\b(?:naya|nayi|naye)\s+(?:project|app|website)\b|(?:نیا|نئی|نئے|नया|नई|नए)\s+(?:پروجیکٹ|ऐप|वेबसाइट|project|app|website)/i.test(userMessage)
}

function resolveNamedProjectFolder(folderName: string, userMessage: string, userId: string | null): string {
  const trimmedName = folderName.trim().replace(/\s+(?:folder|project|directory)$/i, '')
  if (
    !trimmedName
    || path.isAbsolute(trimmedName)
    || path.basename(trimmedName) !== trimmedName
    || trimmedName === '.'
    || trimmedName === '..'
  ) {
    throw new Error('ECC needs a simple folder name, not a path, to locate the requested project.')
  }

  const rememberedProjectRoot = userId ? lastAuthorizedProjectRootByUser.get(userId) : undefined
  if (
    rememberedProjectRoot
    && path.basename(rememberedProjectRoot).toLocaleLowerCase() === trimmedName.toLocaleLowerCase()
  ) {
    const rememberedRoot = fs.realpathSync(rememberedProjectRoot)
    if (fs.statSync(rememberedRoot).isDirectory()) return rememberedRoot
  }

  if (!userMessage.toLocaleLowerCase().includes(trimmedName.toLocaleLowerCase())) {
    throw new Error('ECC can only auto-select a project folder explicitly named or referenced by the user.')
  }

  const homeRoot = fs.realpathSync(os.homedir())
  const searchRoots = new Set([
    app.getPath('desktop'),
    app.getPath('documents'),
    app.getPath('downloads'),
    homeRoot,
  ])
  const matches = new Set<string>()
  for (const searchRoot of searchRoots) {
    const candidate = path.join(searchRoot, trimmedName)
    if (!fs.existsSync(candidate)) continue
    const candidateStat = fs.lstatSync(candidate)
    if (candidateStat.isSymbolicLink() || !candidateStat.isDirectory()) continue
    const projectRoot = fs.realpathSync(candidate)
    if (isWithinPath(homeRoot, projectRoot)) matches.add(projectRoot)
  }

  if (matches.size === 0) {
    throw new Error(`Could not find the requested folder "${trimmedName}" in Desktop, Documents, Downloads, or your home folder.`)
  }
  if (matches.size > 1) {
    throw new Error(`More than one folder named "${trimmedName}" was found. Specify its location so ECC cannot select the wrong project.`)
  }
  return [...matches][0]
}

function mentionsFolder(userMessage: string, folderName: string): boolean {
  const escapedName = folderName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const folderContext = new RegExp(
    `(?:\\b${escapedName}\\b[\\s\\S]{0,32}\\b(?:folder|project|directory)\\b|\\b(?:folder|project|directory)[\\s\\S]{0,32}\\b${escapedName}\\b|\\b(?:in|inside|within)\\s+(?:the\\s+)?${escapedName}\\b)`,
    'i',
  )
  return folderContext.test(userMessage)
}

function resolveMentionedProjectFolder(userMessage: string): string | null {
  const homeRoot = fs.realpathSync(os.homedir())
  const searchRoots = [...new Set([
    app.getPath('desktop'),
    app.getPath('documents'),
    app.getPath('downloads'),
    homeRoot,
  ])]
  const knownLocationRoots = new Set(searchRoots.map((searchRoot) => path.resolve(searchRoot)))
  const matches = new Map<string, number>()

  for (const searchRoot of searchRoots) {
    if (!fs.existsSync(searchRoot)) continue
    for (const entry of fs.readdirSync(searchRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !mentionsFolder(userMessage, entry.name)) continue
      const candidate = path.join(searchRoot, entry.name)
      const projectRoot = fs.realpathSync(candidate)
      if (!knownLocationRoots.has(path.resolve(projectRoot)) && isWithinPath(homeRoot, projectRoot)) {
        matches.set(projectRoot, entry.name.length)
      }
    }
  }

  const longestMatchLength = Math.max(0, ...matches.values())
  const bestMatches = [...matches]
    .filter(([, length]) => length === longestMatchLength)
    .map(([projectRoot]) => projectRoot)
  if (bestMatches.length > 1) {
    throw new Error('More than one folder mentioned in the request could be the project. Specify the full path so ECC cannot select the wrong folder.')
  }
  return bestMatches[0] ?? null
}

function resolveProjectPathOrDefault(task: string, lastUsedPath: string | undefined): string {
  if (!isNewProjectRequest(task)) {
    const mentionedProjectRoot = resolveMentionedProjectFolder(task)
    if (mentionedProjectRoot) return mentionedProjectRoot
    if (lastUsedPath) {
      try {
        return resolveProjectPath(lastUsedPath)
      } catch (error) {
        throw new Error(
          `The last authorized project folder is unavailable: ${sanitizeApiKeyText(error)}. Please provide the full path to an existing project folder.`,
        )
      }
    }
  }
  throw new Error(
    'No valid project folder could be identified. Please mention the project folder name or provide its full path in the chat.',
  )
}

async function performDelegation(
  args: Record<string, unknown>,
  userMessage: string,
  reportProgress: EmployeeProgress,
  accountId: string | null,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  const delegatedTask = typeof args.task === 'string' && args.task.trim()
    ? args.task.trim()
    : ''
  const originalRequest = userMessage.trim()
  const task = originalRequest && delegatedTask && originalRequest !== delegatedTask
    ? `Latest original user request (source of truth):\n${originalRequest}\n\nGemini's task interpretation (use only if it does not conflict with the original request):\n${delegatedTask}`
    : originalRequest || delegatedTask
  if (!task) throw new Error('The original software development request is required.')

  let projectRoot: string | undefined
  let requestedPathError: string | undefined
  const requestedProjectPath = typeof args.project_path === 'string' ? args.project_path.trim() : ''
  const requestedFolderName = typeof args.project_folder === 'string' ? args.project_folder : ''
  if (requestedProjectPath) {
    try {
      projectRoot = resolveProjectPath(requestedProjectPath)
    } catch (error) {
      requestedPathError = sanitizeApiKeyText(error)
    }
  } else if (requestedFolderName.trim()) {
    try {
      projectRoot = resolveNamedProjectFolder(requestedFolderName, originalRequest, accountId)
    } catch (error) {
      requestedPathError = sanitizeApiKeyText(error)
    }
  }
  if (!projectRoot) {
    const rememberedProjectRoot = accountId ? lastAuthorizedProjectRootByUser.get(accountId) : undefined
    try {
      projectRoot = resolveProjectPathOrDefault(originalRequest, rememberedProjectRoot)
    } catch (error) {
      const fallbackError = sanitizeApiKeyText(error)
      throw new Error(requestedPathError
        ? `The project path supplied by Jarvis is invalid (${requestedPathError}). ${fallbackError}`
        : fallbackError)
    }
  }

  signal.throwIfAborted()
  if (!fs.statSync(projectRoot).isDirectory()) {
    throw new Error('The selected project path is not a directory.')
  }
  if (accountId) {
    lastAuthorizedProjectRootByUser.set(accountId, projectRoot)
    while (lastAuthorizedProjectRootByUser.size > 32) {
      const oldestUserId = lastAuthorizedProjectRootByUser.keys().next().value
      if (!oldestUserId) break
      lastAuthorizedProjectRootByUser.delete(oldestUserId)
    }
  }
  await reportProgress(`ECC is working only inside the authorized project: ${projectRoot}`)
  signal.throwIfAborted()
  const result = await runEccSoftwareTask(projectRoot, task, reportProgress, accountId ?? undefined, signal)
  return result
}

async function performTrackedDelegation(
  args: Record<string, unknown>,
  userMessage: string,
  reportProgress: EmployeeProgress,
  userId: string | null,
  taskId: string,
  signal: AbortSignal,
): Promise<string> {
  const delegatedTask = typeof args.task === 'string' ? args.task.trim() : ''
  const request = userMessage.trim() || delegatedTask
  const startedAt = Date.now()
  let taskStatus: EccTaskStatus = {
    taskId,
    request: request.slice(0, 4_000),
    status: 'running',
    currentStep: 'Delegation started.',
    progress: [],
    startedAt,
    updatedAt: startedAt,
  }
  updateTaskStatus(userId, taskStatus)

  const trackProgress: EmployeeProgress = async (message, codePreview) => {
    const progress = [...taskStatus.progress, message].slice(-50)
    const projectMatch = message.match(/^ECC is working only inside the authorized project: (.+)$/)
    taskStatus = {
      ...taskStatus,
      currentStep: message,
      progress,
      ...(projectMatch ? { projectRoot: projectMatch[1] } : {}),
      updatedAt: Date.now(),
    }
    updateTaskStatus(userId, taskStatus)
    await reportProgress(message, codePreview)
  }

  try {
    const report = await performDelegation(args, userMessage, trackProgress, userId, signal)
    const parsed: unknown = JSON.parse(report)
    if (
      typeof parsed !== 'object'
      || parsed === null
      || !('status' in parsed)
      || (
        parsed.status !== 'completed'
        && parsed.status !== 'completed_with_issues'
        && parsed.status !== 'incomplete'
        && parsed.status !== 'failed'
      )
    ) {
      throw new Error('ECC returned a report with an invalid task status.')
    }
    taskStatus = {
      ...taskStatus,
      status: parsed.status,
      currentStep: parsed.status === 'failed'
        ? 'ECC failed to execute the requested task.'
        : parsed.status === 'incomplete'
        ? 'ECC stopped before completing the task.'
        : parsed.status === 'completed_with_issues'
          ? 'ECC returned its report with unresolved issues.'
          : 'ECC returned its completion report.',
      report,
      updatedAt: Date.now(),
    }
    updateTaskStatus(userId, taskStatus)
    return report
  } catch (error) {
    const errorMessage = sanitizeApiKeyText(error)
    taskStatus = {
      ...taskStatus,
      status: signal.aborted ? 'cancelled' : 'failed',
      currentStep: signal.aborted
        ? 'Task cancelled by the user. Changes made before cancellation were not rolled back.'
        : errorMessage,
      updatedAt: Date.now(),
    }
    updateTaskStatus(userId, taskStatus)
    throw new Error(errorMessage)
  }
}

export async function delegateToEcc(
  args: Record<string, unknown>,
  userMessage: string,
  reportProgress: EmployeeProgress,
  taskId: string,
  signal: AbortSignal,
): Promise<string> {
  const requestId = typeof args._jarvisRequestId === 'string' ? args._jarvisRequestId : ''
  const userId = getConfigAccountUserId()
  if (!requestId) return performTrackedDelegation(args, userMessage, reportProgress, userId, taskId, signal)

  const existing = completedDelegations.get(requestId)
  if (existing) {
    await reportProgress('This Gemini request already has an ECC task; returning its existing result.')
    return existing
  }

  const running = performTrackedDelegation(args, userMessage, reportProgress, userId, taskId, signal)
  completedDelegations.set(requestId, running)
  while (completedDelegations.size > MAX_CACHED_DELEGATIONS) {
    const oldestRequestId = completedDelegations.keys().next().value
    if (!oldestRequestId) break
    completedDelegations.delete(oldestRequestId)
  }

  try {
    return await running
  } catch (error) {
    if (completedDelegations.get(requestId) === running) completedDelegations.delete(requestId)
    throw error
  }
}
