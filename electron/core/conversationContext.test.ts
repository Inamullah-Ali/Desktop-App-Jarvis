import assert from 'node:assert/strict'
import { test } from 'node:test'
import { historyForCurrentRequest, isStandaloneGreeting } from './conversationContext.ts'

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
