import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getMaxChatRounds, isSimpleLaunchAndTypeTask } from './chatTaskPolicy.ts'

test('limits simple Roman Urdu and English launch-and-type tasks to three rounds', () => {
  assert.equal(isSimpleLaunchAndTypeTask('Notepad kholo aur Hello type karo'), true)
  assert.equal(isSimpleLaunchAndTypeTask('Open Notepad and type Hello'), true)
  assert.equal(getMaxChatRounds('Notepad kholo aur Hello type karo'), 3)
})

test('uses the normal round limit for requests outside the simple launch-and-type pattern', () => {
  assert.equal(isSimpleLaunchAndTypeTask('Search for a good recipe'), false)
  assert.equal(getMaxChatRounds('Search for a good recipe'), 5)
})
