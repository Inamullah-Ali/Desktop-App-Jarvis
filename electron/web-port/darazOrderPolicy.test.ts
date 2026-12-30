import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyDarazOrderNavigationPolicy,
  browserSnapshotUrl,
  DARAZ_HOME_URL,
  isDarazUrl,
  isDarazOrdersPageUrl,
  isDarazOrdersRequest,
  requestsDarazOrderSpreadsheet,
  requestsOrderExtraction,
  requestsExcelExport,
  requestsOrderData,
  requestsWorkbookStatus
} from './darazOrderPolicy.ts'

test('recognizes Daraz order requests and defaults unspecified order lookups to Daraz', () => {
  assert.equal(isDarazOrdersRequest('Daraz se order nikalo'), true)
  assert.equal(isDarazOrdersRequest('Show my orders'), true)
  assert.equal(
    isDarazOrdersRequest('Nayi sare order jo hai unki ek list bana ke Excel file banao'),
    true
  )
  assert.equal(isDarazOrdersRequest('Show my Amazon orders'), false)
})

test('recognizes requests to read or export visible orders without treating navigation as a data request', () => {
  const request = 'Nayi sare order jo hai unki ek list bana ke Excel file banao'
  assert.equal(isDarazOrdersRequest(request), true)
  assert.equal(requestsOrderData(request), true)
  assert.equal(requestsExcelExport(request), true)
  assert.equal(requestsExcelExport('Excel file ban gai?'), false)
  assert.equal(requestsOrderData('Open my orders page'), false)
  assert.equal(requestsExcelExport('Show my order status'), false)
})

test('order extraction commands imply a workbook request', () => {
  assert.equal(requestsOrderExtraction('Daraz se order nikalo'), true)
  assert.equal(requestsOrderExtraction('Daraz se mere orders nikal do'), true)
  assert.equal(requestsOrderExtraction('Show my orders'), false)
  assert.equal(requestsDarazOrderSpreadsheet('Daraz se order nikalo'), true)
  assert.equal(requestsDarazOrderSpreadsheet('Excel file ban gai?'), false)
  assert.equal(requestsWorkbookStatus('Excel file ban gai?'), true)
  assert.equal(requestsWorkbookStatus('Excel file banao'), false)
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

test('recognizes the verified Daraz My Orders page URL', () => {
  assert.equal(
    isDarazOrdersPageUrl('https://my.daraz.pk/customer/order/index/?status=all'),
    true
  )
  assert.equal(isDarazOrdersPageUrl('https://www.daraz.pk/'), false)
  assert.equal(isDarazOrdersPageUrl('https://www.amazon.com/customer/order/index/'), false)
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
