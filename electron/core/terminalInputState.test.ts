import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TerminalInputTracker } from './terminalInputState.ts'

describe('TerminalInputTracker', () => {
  it('does not treat cursor navigation on a blank prompt as pending input', () => {
    const tracker = new TerminalInputTracker()
    tracker.update('\u001b[D')
    tracker.update('\u001b[C')
    tracker.update('\u001b[H')
    assert.deepEqual(tracker.status, { state: 'none', characterCount: 0 })
  })

  it('tracks typed and deleted characters without retaining an empty line', () => {
    const tracker = new TerminalInputTracker()
    tracker.update('x')
    tracker.update('y')
    tracker.update('\u007f')
    tracker.update('\u007f')
    assert.equal(tracker.hasUnsubmittedInput, false)
  })

  it('reports history navigation as uncertain and resets when the line is cleared', () => {
    const tracker = new TerminalInputTracker()
    tracker.update('\u001b[A')
    assert.deepEqual(tracker.status, { state: 'unknown', characterCount: 0 })
    tracker.update('\u0015')
    assert.deepEqual(tracker.status, { state: 'none', characterCount: 0 })
  })

  it('ignores xterm terminal replies and focus reports', () => {
    const tracker = new TerminalInputTracker()
    tracker.update(`${String.fromCharCode(27)}[?1;2c`)
    tracker.update(`${String.fromCharCode(27)}[24;1R`)
    tracker.update(`${String.fromCharCode(27)}[I`)
    tracker.update(`${String.fromCharCode(27)}]10;rgb:ffff/ffff/ffff\u0007`)
    assert.deepEqual(tracker.status, { state: 'none', characterCount: 0 })
  })
})
