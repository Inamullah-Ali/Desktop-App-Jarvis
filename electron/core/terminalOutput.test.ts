import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { truncateTerminalOutput } from './terminalOutput.ts'

describe('truncateTerminalOutput', () => {
  it('preserves output with no more than 50 lines', () => {
    const output = Array.from({ length: 50 }, (_, index) => `line ${index + 1}`).join('\r\n')
    assert.equal(truncateTerminalOutput(output), output)
  })

  it('keeps the final 50 lines and reports omitted output', () => {
    const lines = Array.from({ length: 75 }, (_, index) => `line ${index + 1}`)
    const result = truncateTerminalOutput(lines.join('\n'))
    const returnedLines = result.split('\n')

    assert.equal(returnedLines[0], '[25 earlier output lines omitted; showing the last 50.]')
    assert.deepEqual(returnedLines.slice(1), lines.slice(-50))
  })
})
