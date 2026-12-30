import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  detectWebsitePageError,
  extractDarazOrders,
  parseVisibleDarazOrderPage,
  parseVisibleWebTable,
} from './webAutomationData.ts'

test('extracts labeled order fields from order cards', () => {
  const orders = extractDarazOrders([
    'Order ID: 123456789012\nOrder Date: 2026-11-30\nShop: Mellow Mart\nProduct: Huawei earbuds\nQuantity: 1\nTotal: Rs. 2,450.00\nDelivered',
    'Order No: DZ-998877\nOrder Date: 12/01/2026\nSold by: City Store\nItem: USB-C cable\nQty: 2\nPrice: PKR 1,299.50\nTo Receive',
  ])

  assert.deepEqual(orders, [
    {
      orderId: '123456789012',
      date: '2026-11-30',
      shop: 'Mellow Mart',
      product: 'Huawei earbuds',
      quantity: '1',
      amount: 'Rs. 2,450.00',
      status: 'Delivered',
    },
    {
      orderId: 'DZ-998877',
      date: '12/01/2026',
      shop: 'City Store',
      product: 'USB-C cable',
      quantity: '2',
      amount: 'PKR 1,299.50',
      status: 'To Receive',
    },
  ])
})

test('merges duplicate cards and ignores text without an order ID', () => {
  const orders = extractDarazOrders([
    'Order ID: 123456789012 Order Date: 2026-11-30',
    'Order ID: 123456789012 Total: Rs. 2,450 Delivered',
    'Welcome to My Orders',
  ])

  assert.deepEqual(orders, [{
    orderId: '123456789012',
    date: '2026-11-30',
    shop: '',
    product: '',
    quantity: '',
    amount: 'Rs. 2,450',
    status: 'Delivered',
  }])
})

test('detects access blocks and error pages before following page links', () => {
  assert.equal(
    detectWebsitePageError('Daraz', "We're sorry, an error has occurred."),
    'access_block',
  )
  assert.equal(detectWebsitePageError('Error', 'HTTP ERROR 503'), 'page_error')
  assert.equal(detectWebsitePageError('My Orders', 'Order ID: DZ-12 Delivered'), null)
})

test('only accepts visible order data from a verified My Orders page', () => {
  assert.deepEqual(
    parseVisibleDarazOrderPage('My Orders\nOrder ID: DZ-1234\nOrder Date: 2026-12-01\nTotal: PKR 500\nDelivered'),
    {
      status: 'orders',
      orders: [{
        orderId: 'DZ-1234',
        date: '2026-12-01',
        shop: '',
        product: '',
        quantity: '',
        amount: 'PKR 500',
        status: 'Delivered',
      }],
    },
  )
  assert.deepEqual(
    parseVisibleDarazOrderPage("We're sorry, an error has occurred. Back to Homepage"),
    { status: 'security-block', error: 'access_block' },
  )
  assert.deepEqual(parseVisibleDarazOrderPage('Daraz home page'), { status: 'wrong-page' })
})

test('validates generic Excel rows against the visible page text', () => {
  assert.deepEqual(
    parseVisibleWebTable(
      ['Item', 'Price'],
      [['Wireless Mouse', '$19.99']],
      'Search results\nItem: Wireless Mouse\nPrice: $19.99',
    ),
    { headers: ['Item', 'Price'], rows: [['Wireless Mouse', '$19.99']] },
  )
  assert.throws(
    () => parseVisibleWebTable(['Item', 'Price'], [['Mouse', '$50']], 'Item: Mouse\nPrice: $19.99'),
    /not present in the supplied visible page text/,
  )
  assert.throws(
    () => parseVisibleWebTable(['Item'], [['Mouse', '$50']], 'Item: Mouse'),
    /exactly 1 cells/,
  )
})