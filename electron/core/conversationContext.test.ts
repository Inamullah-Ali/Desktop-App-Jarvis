import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatLiveConversationHistory,
  historyForCurrentRequest,
  isStandaloneGreeting,
} from './conversationContext.ts'

test('treats a new greeting as its own turn instead of reviving older tasks', () => {
  const history = [
    { role: 'user' as const, content: 'YouTube par song chalao' },
    { role: 'assistant' as const, content: 'Web Agent error aa gaya tha.' },
    { role: 'user' as const, content: 'hi' }
  ]

  assert.equal(isStandaloneGreeting('hi'), true)
  assert.equal(isStandaloneGreeting('Hello Jarvis, how are you?'), true)
  assert.deepEqual(historyForCurrentRequest(history, 'hi'), [history[2]])
})

test('retains conversation context for explicit follow-ups and non-greeting requests', () => {
  const history = [
    { role: 'user' as const, content: 'YouTube par song chalao' },
    { role: 'assistant' as const, content: 'Kaunsa song?' },
    { role: 'user' as const, content: 'pehla result kholo' }
  ]

  assert.equal(isStandaloneGreeting('hi, song ke bare mein batao'), false)
  assert.equal(historyForCurrentRequest(history, 'pehla result kholo'), history)
})

test('seeds a new Live session with recent saved conversation context', () => {
  const history = [
    { role: 'user' as const, content: 'Daraz se order nikalo' },
    { role: 'assistant' as const, content: 'Orders mil gaye, Excel file bana di.' }
  ]

  assert.deepEqual(formatLiveConversationHistory(history), [
    'User: Daraz se order nikalo',
    'Assistant: Orders mil gaye, Excel file bana di.'
  ])
})
