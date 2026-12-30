import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createLiveWebAgentExecutor,
  getBrowserAppControlRequest,
  getWebAgentTaskForToolCall,
  isLikelyWebAgentRequest,
  LIVE_WEB_AGENT_CONTINUE_TOOL_NAME,
  LIVE_WEB_AGENT_TASK_TOOL_NAME,
} from './liveWebAgent.ts'
import type { ChatResponse } from '../../src/types/webAgent'

test('routes online topic, shopping, and map requests through the Web Agent', () => {
  assert.equal(isLikelyWebAgentRequest('Mujhe Pakpattan ke bare mein search karke batao'), true)
  assert.equal(isLikelyWebAgentRequest('Pakpattan ke maqamat ki maloomat do'), true)
  assert.equal(isLikelyWebAgentRequest('What is quantum computing?'), true)
  assert.equal(isLikelyWebAgentRequest('Tell me the latest AI developments'), true)
  assert.equal(isLikelyWebAgentRequest('YouTube par naats search karo'), true)
  assert.equal(isLikelyWebAgentRequest('iPhone 16 ki price batao'), true)
  assert.equal(isLikelyWebAgentRequest('Lahore se Pakpattan ka distance kya hai?'), true)
  assert.equal(isLikelyWebAgentRequest('Lahore ka weather batao'), false)
  assert.equal(isLikelyWebAgentRequest('What is the temperature in Lahore?'), false)
  assert.equal(isLikelyWebAgentRequest('What is in this image?'), false)
  assert.equal(isLikelyWebAgentRequest('Mere computer par files search karo'), false)
  assert.equal(isLikelyWebAgentRequest('Open Chrome'), false)
  assert.equal(isLikelyWebAgentRequest('chrome open kro'), false)
  assert.equal(isLikelyWebAgentRequest('ab chrome open kro'), false)
  assert.equal(isLikelyWebAgentRequest('Edge kholo'), false)
  assert.equal(getBrowserAppControlRequest('Chrome band hai, AI topic search karo'), null)
  assert.equal(isLikelyWebAgentRequest('Chrome band hai, AI topic search karo'), true)
  assert.equal(isLikelyWebAgentRequest('Chrome extension kaise load karun?'), true)
  assert.equal(isLikelyWebAgentRequest('Daraz se mere orders nikal do'), true)
  assert.equal(isLikelyWebAgentRequest('Notepad kholo aur Hello type karo'), false)
})

test('identifies simple browser app open and close commands', () => {
  assert.deepEqual(getBrowserAppControlRequest('chrome open kro'), {
    toolName: 'open_app',
    appName: 'Chrome',
  })
  assert.deepEqual(getBrowserAppControlRequest('Please open Google Chrome'), {
    toolName: 'open_app',
    appName: 'Chrome',
  })
  assert.deepEqual(getBrowserAppControlRequest('ab chrome open kro'), {
    toolName: 'open_app',
    appName: 'Chrome',
  })
  assert.deepEqual(getBrowserAppControlRequest('phir Chrome kholo'), {
    toolName: 'open_app',
    appName: 'Chrome',
  })
  assert.deepEqual(getBrowserAppControlRequest('Edge band karo'), {
    toolName: 'close_app',
    appName: 'Edge',
  })
  assert.equal(getBrowserAppControlRequest('Search Chrome for Jarvis'), null)
})

test('routes legacy browser searches to Web Agent but preserves actual downloads', () => {
  assert.equal(
    getWebAgentTaskForToolCall('youtube_search', { query: 'Naat', playVideo: true }, ''),
    'Search YouTube for "Naat" and play the most relevant result.',
  )
  assert.equal(
    getWebAgentTaskForToolCall('google_search', { query: 'Pakpattan places' }, ''),
    'Search the web for "Pakpattan places".',
  )
  assert.equal(
    getWebAgentTaskForToolCall('youtube_search', { query: 'Naat', download: true }, ''),
    null,
  )
  assert.equal(
    getWebAgentTaskForToolCall('open_app', { app_name: 'YouTube' }, ''),
    'Open YouTube in the browser.',
  )
  assert.equal(getWebAgentTaskForToolCall('open_app', { app_name: 'Chrome' }, ''), null)
})

test('routes the original voice transcript through the Web Agent and resumes manual handoffs', async () => {
  const requests: unknown[] = []
  const published: ChatResponse[] = []
  const executor = createLiveWebAgentExecutor(
    'voice-conversation',
    {
      async handleWebChatSend(input) {
        requests.push(input)
        return {
          text: 'Please sign in to continue.',
          interaction: {
            type: 'manual_action_required',
            reason: 'Sign in to the site.',
            url: 'https://example.com/login',
          },
        }
      },
      async handleWebAgentContinue(input) {
        requests.push(input)
        return { text: 'The requested orders are ready.' }
      },
    },
    (response) => published.push(response),
  )

  assert.equal(executor.hasPendingTask(), false)
  const taskResult = await executor.execute(
    LIVE_WEB_AGENT_TASK_TOOL_NAME,
    { task: 'model paraphrase' },
    'Daraz se mere orders nikal do',
  )
  assert.match(taskResult, /say "done"/)
  assert.equal(executor.hasPendingTask(), true)
  assert.deepEqual(requests[0], {
    conversationId: 'voice-conversation',
    turns: [{ role: 'user', text: 'Daraz se mere orders nikal do' }],
  })

  const continueResult = await executor.execute(
    LIVE_WEB_AGENT_CONTINUE_TOOL_NAME,
    { action: 'done' },
    'Maine login kar liya',
  )
  assert.equal(continueResult, 'The requested orders are ready.')
  assert.equal(executor.hasPendingTask(), false)
  assert.deepEqual(requests[1], {
    conversationId: 'voice-conversation',
    turns: [
      { role: 'user', text: 'Daraz se mere orders nikal do' },
      { role: 'user', text: 'Maine login kar liya' },
    ],
    action: 'done',
  })
  assert.equal(published.length, 2)
})

test('does not allow voice to bypass an on-screen approval prompt', async () => {
  let continuationCount = 0
  const executor = createLiveWebAgentExecutor(
    'voice-conversation',
    {
      async handleWebChatSend() {
        return {
          text: 'Approval is needed.',
          interaction: {
            type: 'approval_required',
            promptId: 'prompt-1',
            category: 'sensitive',
            action: 'submit',
            target: 'order',
            reason: 'Confirm this action.',
            site: 'Example',
            url: 'https://example.com',
          },
        }
      },
      async handleWebAgentContinue() {
        continuationCount += 1
        return { text: 'Unexpected continuation.' }
      },
    },
    () => assert.fail('Approval interactions should use the Jarvis prompt.'),
  )

  await executor.execute(LIVE_WEB_AGENT_TASK_TOOL_NAME, { task: 'submit the order' }, '')
  const result = await executor.execute(LIVE_WEB_AGENT_CONTINUE_TOOL_NAME, { action: 'done' }, 'done')
  assert.match(result, /on-screen Jarvis prompt/)
  assert.equal(continuationCount, 0)
})

test('resetting a cancelled paused task allows a new Web Agent task', async () => {
  let taskCount = 0
  const executor = createLiveWebAgentExecutor(
    'voice-conversation',
    {
      async handleWebChatSend() {
        taskCount += 1
        return {
          text: 'Complete the browser step.',
          interaction: {
            type: 'manual_action_required',
            reason: 'Complete sign-in.',
            url: 'https://example.com/login',
          },
        }
      },
      async handleWebAgentContinue() {
        return { text: 'Continued.' }
      },
    },
    () => {},
  )

  await executor.execute(LIVE_WEB_AGENT_TASK_TOOL_NAME, { task: 'first task' }, 'first task')
  assert.equal(executor.hasPendingTask(), true)
  executor.reset()
  assert.equal(executor.hasPendingTask(), false)

  await executor.execute(LIVE_WEB_AGENT_TASK_TOOL_NAME, { task: 'next task' }, 'next task')
  assert.equal(taskCount, 2)
})
