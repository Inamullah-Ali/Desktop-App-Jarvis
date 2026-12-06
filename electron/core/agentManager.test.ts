import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AgentManager } from './agentManager.ts'

describe('AgentManager cancellation', () => {
  it('aborts the active task and keeps its state cancelled after the runner rejects', async () => {
    const manager = new AgentManager()
    let taskSignal: AbortSignal | undefined
    let completionEvents = 0
    manager.on('task-completed', () => {
      completionEvents++
    })

    manager.startAgentTask(
      'ecc',
      'Install a project package',
      ({ signal }) => {
        taskSignal = signal
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      },
      { accountId: 'user-1' },
    )
    await new Promise<void>((resolve) => setImmediate(resolve))

    const result = manager.cancelAgentTask('ecc', 'user-1')
    assert.equal(result.state?.status, 'cancelling')
    const replacement = manager.startAgentTask('ecc', 'Replacement task', async () => 'done')
    assert.equal(replacement.started, false)
    await manager.waitForAgentTask('ecc', result.state!.taskId!)

    assert.equal(result.requested, true)
    assert.equal(taskSignal?.aborted, true)
    assert.equal(manager.getAgentStates('user-1').find((agent) => agent.id === 'ecc')?.status, 'cancelled')
    assert.equal(completionEvents, 1)
  })

  it('does not let another account cancel the task', async () => {
    const manager = new AgentManager()
    let taskSignal: AbortSignal | undefined

    const start = manager.startAgentTask(
      'ecc',
      'Install a project package',
      ({ signal }) => {
        taskSignal = signal
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      },
      { accountId: 'user-1' },
    )
    await new Promise<void>((resolve) => setImmediate(resolve))

    const denied = manager.cancelAgentTask('ecc', 'user-2')
    assert.equal(denied.requested, false)
    assert.equal(taskSignal?.aborted, false)

    manager.cancelAgentTask('ecc', 'user-1')
    await manager.waitForAgentTask('ecc', start.state.taskId!)
  })
})

describe('AgentManager task results', () => {
  it('marks ECC reports that did not complete as errors instead of successful completion', async () => {
    const manager = new AgentManager()
    let completion: { state: { status: string; message: string }; error?: string } | undefined
    manager.on('task-completed', (event) => {
      completion = event
    })

    const start = manager.startAgentTask(
      'ecc',
      'Create a project',
      async () => JSON.stringify({
        status: 'incomplete',
        completionReport: 'Implementation phase failed: Gemini API quota exceeded.',
      }),
    )
    await manager.waitForAgentTask('ecc', start.state.taskId!)

    const state = manager.getAgentStates().find((agent) => agent.id === 'ecc')
    assert.equal(state?.status, 'error')
    assert.match(state?.message ?? '', /Gemini API quota exceeded/)
    assert.equal(completion?.state.status, 'error')
    assert.match(completion?.error ?? '', /did not complete/)
  })

  it('keeps successful text results marked as done', async () => {
    const manager = new AgentManager()
    const start = manager.startAgentTask('ecc', 'Create a project', async () => 'Task complete.')
    await manager.waitForAgentTask('ecc', start.state.taskId!)
    assert.equal(manager.getAgentStates().find((agent) => agent.id === 'ecc')?.status, 'done')
  })

  it('does not mark reports with unresolved issues complete even if their status says completed', async () => {
    const manager = new AgentManager()
    const start = manager.startAgentTask(
      'ecc',
      'Install a project package',
      async () => JSON.stringify({
        status: 'completed',
        unresolvedIssues: ['The package installation command failed with exit code 1.'],
      }),
    )
    await manager.waitForAgentTask('ecc', start.state.taskId!)

    const state = manager.getAgentStates().find((agent) => agent.id === 'ecc')
    assert.equal(state?.status, 'error')
    assert.match(state?.message ?? '', /installation command failed/)
  })
})
