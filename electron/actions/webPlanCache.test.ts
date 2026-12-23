import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  getCachedWebPlan,
  makeWebPlanCacheKey,
  removeCachedWebPlan,
  saveCachedWebPlan,
} from './webPlanCache.ts'
import { parseWebPlan } from './webPlan.ts'

test('keys plans by normalized site domain and task, and persists successful steps', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvice-web-plan-'))
  const cachePath = path.join(directory, 'web_plan_cache.json')
  try {
    const key = makeWebPlanCacheKey('https://www.daraz.pk/account/orders', 'get_orders')
    assert.equal(key, 'daraz.pk:get_orders')
    const steps = parseWebPlan([{ action: 'click', role: 'link', target: 'My Orders' }])

    await saveCachedWebPlan(cachePath, key, steps)
    const cachedPlan = await getCachedWebPlan(cachePath, key)
    assert.deepEqual(cachedPlan?.steps, steps)
    assert.equal(typeof cachedPlan?.savedAt, 'number')
    assert.equal(await removeCachedWebPlan(cachePath, key), true)
    assert.equal(await getCachedWebPlan(cachePath, key), null)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
})
