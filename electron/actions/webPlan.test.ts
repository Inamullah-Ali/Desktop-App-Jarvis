import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createWebPlan,
  executeStoredWebPlan,
  parseWebPlan,
  reviseWebPlan,
  type WebPlanAdapters,
} from './webPlan.ts'

function adapters(
  trees: string[],
  clicked: Array<{ windowName: string; role: string; target: string }> = [],
  waits: number[] = [],
): WebPlanAdapters {
  return {
    getUiTree: async () => trees.shift() ?? '',
    clickElement: async (windowName, role, target) => {
      clicked.push({ windowName, role, target })
      return 'clicked'
    },
    wait: async (ms) => { waits.push(ms) },
  }
}

test('validates bounded plans and rejects unsafe actions', () => {
  assert.deepEqual(
    parseWebPlan([
      { action: 'click', role: 'link', target: 'My Orders' },
      { action: 'wait_for_manual_login' },
    ]),
    [
      { action: 'click', role: 'link', target: 'My Orders' },
      { action: 'wait_for_manual_login' },
    ],
  )
  assert.throws(
    () => parseWebPlan([{ action: 'click', role: 'button', target: 'Buy now' }]),
    /purchase, payment, or destructive action/,
  )
  assert.throws(() => parseWebPlan([{ action: 'type', target: 'Password' }]), /unsupported action/)
})

test('executes clicks locally, pauses at login, then resumes and returns a final tree', async () => {
  const planId = createWebPlan(
    'Chrome',
    parseWebPlan([
      { action: 'click', role: 'button', target: 'My Account' },
      { action: 'wait_for_manual_login' },
      { action: 'click', role: 'link', target: 'My Orders' },
    ]),
  )
  const clicked: Array<{ windowName: string; role: string; target: string }> = []
  const firstRun = await executeStoredWebPlan(planId, adapters([
    '- button "My Account"',
    '- text "Please sign in to continue"\n- textbox "Password"',
  ], clicked))

  assert.equal(firstRun.status, 'manual_intervention')
  assert.equal(firstRun.planId, planId)
  assert.deepEqual(clicked, [{ windowName: 'Chrome', role: 'button', target: 'My Account' }])

  const resumed = await executeStoredWebPlan(planId, adapters([
    '- link "My Orders"',
    '- text "My Orders"',
  ], clicked))
  assert.equal(resumed.status, 'completed')
  assert.match(resumed.tree, /My Orders/)
  assert.deepEqual(clicked[1], { windowName: 'Chrome', role: 'link', target: 'My Orders' })
})

test('retries a missing target once after two seconds and returns the fresh tree', async () => {
  const planId = createWebPlan(
    'Chrome',
    parseWebPlan([{ action: 'click', role: 'link', target: 'Orders' }]),
  )
  const waits: number[] = []
  const result = await executeStoredWebPlan(planId, adapters([
    '- link "Account"',
    '- link "Account"',
  ], [], waits))

  assert.equal(result.status, 'target_not_found')
  assert.deepEqual(waits, [2_000])
  assert.equal(result.tree, '- link "Account"')
})

test('stops at security blocks before clicking and can accept a revised plan', async () => {
  const planId = createWebPlan(
    'Chrome',
    parseWebPlan([{ action: 'click', role: 'link', target: 'Orders' }]),
  )
  const clicked: Array<{ windowName: string; role: string; target: string }> = []
  const blocked = await executeStoredWebPlan(
    planId,
    adapters(['- text "CAPTCHA verification required"'], clicked),
  )
  assert.equal(blocked.status, 'security_block')
  assert.equal(clicked.length, 0)

  reviseWebPlan(planId, parseWebPlan([{ action: 'click', role: 'link', target: 'My Orders' }]))
  const revised = await executeStoredWebPlan(
    planId,
    adapters(['- link "My Orders"', '- text "My Orders"'], clicked),
  )
  assert.equal(revised.status, 'completed')
  assert.equal(clicked.length, 1)
})

test('aborts before a click when the user stops the plan', async () => {
  const planId = createWebPlan(
    'Chrome',
    parseWebPlan([{ action: 'click', role: 'link', target: 'Orders' }]),
  )
  const controller = new AbortController()
  const clicked: Array<{ windowName: string; role: string; target: string }> = []
  const result = await executeStoredWebPlan(planId, {
    ...adapters(['- link "Orders"'], clicked),
    waitForWindowFocus: async () => controller.abort(),
  }, controller.signal)

  assert.equal(result.status, 'aborted')
  assert.equal(clicked.length, 0)
})
