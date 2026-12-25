import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyDarazOrderNavigationPolicy,
  DARAZ_HOME_URL,
  isDarazOrdersRequest
} from './darazOrderPolicy.ts'

test('recognizes Daraz order requests and defaults unspecified order lookups to Daraz', () => {
  assert.equal(isDarazOrdersRequest('Daraz se order nikalo'), true)
  assert.equal(isDarazOrdersRequest('Show my orders'), true)
  assert.equal(isDarazOrdersRequest('Show my Amazon orders'), false)
})

test('starts Daraz order tasks at the homepage instead of a guessed order URL', () => {
  assert.deepEqual(
    applyDarazOrderNavigationPolicy(
      'Daraz se order nikalo',
      'https://www.daraz.pk/customer/order/index/',
      true
    ),
    { type: 'redirect', url: DARAZ_HOME_URL }
  )
})

test('blocks later direct navigation to the Daraz order URL but allows other pages', () => {
  assert.deepEqual(
    applyDarazOrderNavigationPolicy(
      'Daraz se order nikalo',
      'https://www.daraz.pk/customer/order/index/',
      false
    ),
    { type: 'block' }
  )
  assert.deepEqual(
    applyDarazOrderNavigationPolicy(
      'Daraz se order nikalo',
      'https://www.daraz.pk/',
      false
    ),
    { type: 'allow', url: 'https://www.daraz.pk/' }
  )
})
