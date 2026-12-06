import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'

export type AgentStatus = 'idle' | 'working' | 'cancelling' | 'done' | 'error' | 'cancelled'

export interface AgentState {
  id: string
  name: string
  role: string
  status: AgentStatus
  currentTask: string | null
  progress: number
  taskId: string | null
  message: string
  updatedAt: number
}

export interface AgentTaskContext {
  taskId: string
  signal: AbortSignal
  reportProgress: (message: string, progress?: number) => void
}

export interface AgentTaskCompletion {
  state: AgentState
  accountId?: string
  result?: string
  error?: string
}

interface AgentTaskStartResult {
  started: boolean
  state: AgentState
}

interface AgentTaskCancellationResult {
  requested: boolean
  state: AgentState | null
}

type AgentTaskRunner = (context: AgentTaskContext) => Promise<string>

function getTaskReportFailure(result: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(result)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
  if (typeof parsed !== 'object' || parsed === null || !('status' in parsed)) return null

  const report = parsed as Record<string, unknown>
  const status = report.status
  const issues = [
    ...(Array.isArray(report.unresolvedIssues) ? report.unresolvedIssues : []),
    ...(Array.isArray(report.remainingIssues) ? report.remainingIssues : []),
  ].filter((issue): issue is string => typeof issue === 'string')
  const failedStatus = status === 'completed_with_issues'
    || status === 'incomplete'
    || status === 'failed'
    || status === 'cancelled'
  if (!failedStatus && issues.length === 0) return null

  const detail = typeof report.failureReason === 'string'
    ? report.failureReason
    : issues[0] ?? (typeof report.completionReport === 'string' ? report.completionReport : '')
  const statusMessage = status === 'completed_with_issues' || issues.length > 0
    ? 'Task finished with unresolved issues'
    : status === 'cancelled'
      ? 'Task was cancelled'
      : 'Task did not complete'
  return `${statusMessage}${detail ? `: ${detail}` : '.'}`.slice(0, 2_000)
}

interface AgentDefinition {
  id: string
  name: string
  role: string
}

const INITIAL_AGENTS: AgentDefinition[] = [
  { id: 'ecc', name: 'ECC', role: 'Software development' },
  { id: 'tester', name: 'Tester', role: 'Quality assurance' },
  { id: 'researcher', name: 'Researcher', role: 'Research and analysis' },
]

export class AgentManager extends EventEmitter {
  private readonly states = new Map<string, AgentState>()
  private readonly deduplicatedTasks = new Map<string, { taskId: string; state: AgentState }>()
  private readonly taskOwners = new Map<string, string>()
  private readonly taskControllers = new Map<string, AbortController>()
  private readonly taskRuns = new Map<string, { taskId: string; promise: Promise<void> }>()

  constructor() {
    super()
    for (const agent of INITIAL_AGENTS) {
      this.states.set(agent.id, {
        ...agent,
        status: 'idle',
        currentTask: null,
        progress: 0,
        taskId: null,
        message: 'Waiting for a task.',
        updatedAt: Date.now(),
      })
    }
  }

  getAgentStates(accountId: string | null = null): AgentState[] {
    return [...this.states.values()].map((state) => {
      const owner = this.taskOwners.get(state.id)
      if (!owner || owner === accountId) return { ...state }
      if (state.status === 'working' || state.status === 'cancelling') {
        return {
          ...state,
          currentTask: null,
          progress: 0,
          taskId: null,
          message: 'This agent is working on another account task.',
        }
      }
      return {
        ...state,
        status: 'idle',
        currentTask: null,
        progress: 0,
        taskId: null,
        message: 'Waiting for a task.',
      }
    })
  }

  getAgentAccountId(id: string): string | null {
    return this.taskOwners.get(id) ?? null
  }

  updateAgentStatus(
    id: string,
    status: AgentStatus,
    taskDetails: Partial<Pick<AgentState, 'name' | 'role' | 'currentTask' | 'progress' | 'taskId' | 'message'>> = {},
  ): AgentState {
    const previous = this.states.get(id)
    const state: AgentState = {
      id,
      name: taskDetails.name ?? previous?.name ?? id,
      role: taskDetails.role ?? previous?.role ?? 'Agent',
      status,
      currentTask: taskDetails.currentTask !== undefined
        ? taskDetails.currentTask
        : previous?.currentTask ?? null,
      progress: taskDetails.progress !== undefined
        ? Math.max(0, Math.min(100, taskDetails.progress))
        : previous?.progress ?? 0,
      taskId: taskDetails.taskId !== undefined ? taskDetails.taskId : previous?.taskId ?? null,
      message: taskDetails.message ?? previous?.message ?? '',
      updatedAt: Date.now(),
    }
    this.states.set(id, state)
    this.emit('state-update', { ...state })
    return { ...state }
  }

  startAgentTask(
    id: string,
    currentTask: string,
    runner: AgentTaskRunner,
    options: { deduplicationKey?: string; accountId?: string } = {},
  ): AgentTaskStartResult {
    const deduplicationKey = options.deduplicationKey?.trim()
    if (deduplicationKey) {
      const previousTask = this.deduplicatedTasks.get(deduplicationKey)
      if (previousTask) {
        const currentState = this.states.get(id)
        const state = currentState?.taskId === previousTask.taskId
          ? currentState
          : previousTask.state
        return {
          started: state.status === 'working',
          state: { ...state },
        }
      }
    }

    const existing = this.states.get(id)
    if (existing?.status === 'working' || existing?.status === 'cancelling') {
      return { started: false, state: { ...existing } }
    }

    const taskId = randomUUID()
    const controller = new AbortController()
    this.taskControllers.set(id, controller)
    if (options.accountId) this.taskOwners.set(id, options.accountId)
    const initialState = this.updateAgentStatus(id, 'working', {
      currentTask,
      progress: 0,
      taskId,
      message: 'Task started in the background.',
    })
    if (deduplicationKey) {
      this.deduplicatedTasks.set(deduplicationKey, { taskId, state: initialState })
      while (this.deduplicatedTasks.size > 128) {
        const oldestKey = this.deduplicatedTasks.keys().next().value
        if (!oldestKey) break
        this.deduplicatedTasks.delete(oldestKey)
      }
    }

    const taskRun = Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) throw controller.signal.reason
        return runner({
          taskId,
          signal: controller.signal,
          reportProgress: (message, progress) => {
            const current = this.states.get(id)
            if (current?.taskId !== taskId || current.status !== 'working') return
            this.updateAgentStatus(id, 'working', {
              currentTask: current.currentTask ?? currentTask,
              progress: progress ?? Math.min(95, current.progress + 5),
              taskId,
              message,
            })
          },
        })
      })
      .then((result) => {
        const current = this.states.get(id)
        if (current?.taskId !== taskId) return
        if (controller.signal.aborted || current.status === 'cancelling') {
          this.finishCancelledTask(id, taskId, options.accountId)
          return
        }
        if (current.status !== 'working') return
        const failure = getTaskReportFailure(result)
        if (failure) {
          const state = this.updateAgentStatus(id, 'error', {
            taskId,
            message: failure,
          })
          this.taskControllers.delete(id)
          this.emit('task-completed', {
            state,
            ...(options.accountId ? { accountId: options.accountId } : {}),
            result,
            error: failure,
          } satisfies AgentTaskCompletion)
          return
        }
        const state = this.updateAgentStatus(id, 'done', {
          progress: 100,
          taskId,
          message: 'Task completed.',
        })
        this.taskControllers.delete(id)
        this.emit('task-completed', {
          state,
          ...(options.accountId ? { accountId: options.accountId } : {}),
          result,
        } satisfies AgentTaskCompletion)
      })
      .catch((error: unknown) => {
        const current = this.states.get(id)
        if (current?.taskId !== taskId) return
        if (controller.signal.aborted || current.status === 'cancelling') {
          this.finishCancelledTask(id, taskId, options.accountId)
          return
        }
        if (current.status !== 'working') return
        const message = error instanceof Error ? error.message : String(error)
        const state = this.updateAgentStatus(id, 'error', { taskId, message })
        this.taskControllers.delete(id)
        this.emit('task-completed', {
          state,
          ...(options.accountId ? { accountId: options.accountId } : {}),
          error: message,
        } satisfies AgentTaskCompletion)
      })
      .finally(() => {
        if (this.taskRuns.get(id)?.taskId === taskId) this.taskRuns.delete(id)
      })
    this.taskRuns.set(id, { taskId, promise: taskRun })

    return { started: true, state: initialState }
  }

  waitForAgentTask(id: string, taskId: string): Promise<void> {
    const activeTask = this.taskRuns.get(id)
    return activeTask?.taskId === taskId ? activeTask.promise : Promise.resolve()
  }

  cancelAgentTask(id: string, accountId: string | null = null): AgentTaskCancellationResult {
    const state = this.states.get(id)
    if (!state || (state.status !== 'working' && state.status !== 'cancelling') || !state.taskId) {
      return { requested: false, state: state ? { ...state } : null }
    }

    const owner = this.taskOwners.get(id)
    if (owner && owner !== accountId) {
      const visibleState = this.getAgentStates(accountId).find((agent) => agent.id === id) ?? null
      return { requested: false, state: visibleState }
    }

    const controller = this.taskControllers.get(id)
    if (!controller) return { requested: false, state: { ...state } }
    if (state.status === 'cancelling') return { requested: true, state: { ...state } }
    controller.abort(new Error('Task cancelled by the user.'))

    const cancellingState = this.updateAgentStatus(id, 'cancelling', {
      taskId: state.taskId,
      currentTask: state.currentTask,
      progress: state.progress,
      message: 'Stopping the task and its project command.',
    })
    return { requested: true, state: cancellingState }
  }

  private finishCancelledTask(id: string, taskId: string, accountId?: string): void {
    const current = this.states.get(id)
    if (current?.taskId !== taskId || current.status !== 'cancelling') return
    const state = this.updateAgentStatus(id, 'cancelled', {
      taskId,
      currentTask: current.currentTask,
      progress: current.progress,
      message: 'Task cancelled. Changes made before cancellation were not rolled back.',
    })
    this.taskControllers.delete(id)
    this.emit('task-completed', {
      state,
      ...(accountId ? { accountId } : {}),
      error: 'Task cancelled by the user.',
    } satisfies AgentTaskCompletion)
  }
}

export const agentManager = new AgentManager()
