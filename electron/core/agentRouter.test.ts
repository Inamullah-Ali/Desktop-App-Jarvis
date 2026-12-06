import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { routeAgent } from './agentRouter.ts'

describe('routeAgent', () => {
  it('routes project package installation to ECC', () => {
    assert.equal(routeAgent('Install shadcn in the React Website project')?.agentId, 'ecc')
  })
})
