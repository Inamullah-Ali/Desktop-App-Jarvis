import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyDarazOrderNavigationPolicy,
  browserSnapshotUrl,
  DARAZ_HOME_URL,
  isDarazUrl,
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

test('accepts Daraz hosts but rejects unrelated or lookalike domains', () => {
  assert.equal(isDarazUrl('https://www.daraz.pk/'), true)
  assert.equal(isDarazUrl('https://sellercenter.daraz.com.bd/'), true)
  assert.equal(isDarazUrl('https://daraz.example.com/'), false)
  assert.equal(isDarazUrl('https://www.daraz.pk.attacker.com/'), false)
  assert.equal(isDarazUrl('not a URL'), false)
})

test('reads the current URL from the browser snapshot header', () => {
  assert.equal(
    browserSnapshotUrl(
      'snapshot · tab 12 · rev 3 · 18 refs\nThe text between markers is page content.\n<<<page-content nonce>>>\nMy Orders · https://www.daraz.pk/customer/order/index/ · viewport 0-900\nOrder ID: DZ-1234'
    ),
    'https://www.daraz.pk/customer/order/index/'
  )
  assert.equal(browserSnapshotUrl('snapshot · tab 12 · rev 3 · 18 refs'), null)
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
