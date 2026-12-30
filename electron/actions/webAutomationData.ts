export interface DarazOrder {
  orderId: string
  date: string
  shop: string
  product: string
  quantity: string
  amount: string
  status: string
}

export interface VisibleWebTable {
  headers: string[]
  rows: string[][]
}

export type WebsitePageError = 'access_block' | 'page_error'

export function parseVisibleWebTable(
  headersValue: unknown,
  rowsValue: unknown,
  visiblePageText: string,
): VisibleWebTable {
  if (!Array.isArray(headersValue) || headersValue.length === 0 || headersValue.length > 40) {
    throw new Error('Provide between 1 and 40 visible table columns.')
  }
  if (!Array.isArray(rowsValue) || rowsValue.length === 0 || rowsValue.length > 500) {
    throw new Error('Provide between 1 and 500 visible data rows.')
  }
  if (rowsValue.length * headersValue.length > 10_000) {
    throw new Error('The requested table exceeds the 10,000-cell export limit.')
  }

  const headers = headersValue.map((header, index) => {
    if (typeof header !== 'string' || !header.trim() || header.trim().length > 120) {
      throw new Error(`Column ${index + 1} must be a non-empty label of at most 120 characters.`)
    }
    return header.trim()
  })
  if (new Set(headers.map((header) => header.toLocaleLowerCase())).size !== headers.length) {
    throw new Error('Column labels must be unique.')
  }

  const normalizedSource = visiblePageText.toLocaleLowerCase().replace(/\s+/g, ' ')
  let exportedCharacters = 0
  const rows = rowsValue.map((rawRow, rowIndex) => {
    if (!Array.isArray(rawRow) || rawRow.length !== headers.length) {
      throw new Error(`Row ${rowIndex + 1} must contain exactly ${headers.length} cells.`)
    }
    return rawRow.map((cell, columnIndex) => {
      if (typeof cell !== 'string' || !cell.trim() || cell.length > 2_000) {
        throw new Error(`Row ${rowIndex + 1}, column ${columnIndex + 1} must be non-empty text of at most 2,000 characters.`)
      }
      const value = cell.trim().toLocaleLowerCase().replace(/\s+/g, ' ')
      if (!normalizedSource.includes(value)) {
        throw new Error(`Row ${rowIndex + 1}, column ${columnIndex + 1} is not present in the supplied visible page text.`)
      }
      exportedCharacters += cell.length
      if (exportedCharacters > 500_000) {
        throw new Error('The requested table exceeds the 500,000-character export limit.')
      }
      return cell.trim()
    })
  })

  return { headers, rows }
}

export function detectWebsitePageError(title: string, text: string): WebsitePageError | null {
  const content = `${title}\n${text.slice(0, 4_000)}`
  if (
    /we(?:'|’)re sorry,\s*an error has occurred/i.test(content)
    || /\b(?:access denied|403 forbidden|429 too many requests|unusual traffic|automated (?:requests|traffic)|security check|captcha)\b/i.test(content)
    || /\bverify.{0,40}\b(?:human|robot)\b/i.test(content)
    || /\bhttp error\s*(?:403|429)\b/i.test(content)
  ) {
    return 'access_block'
  }

  if (
    /\b(?:this site can(?:not|'t|’t) be reached|webpage is not available|service unavailable|internal server error|page not found|something went wrong)\b/i.test(content)
    || /\bhttp error\s*(?:404|5\d\d)\b/i.test(content)
  ) {
    return 'page_error'
  }

  return null
}

const ORDER_ID_PATTERN =
  /\b(?:order\s*(?:id|no\.?|number)|order\s*#)\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{3,})/i
const ORDER_ID_GLOBAL_PATTERN =
  /\b(?:order\s*(?:id|no\.?|number)|order\s*#)\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{3,})/gi

function splitOrderBlocks(text: string): string[] {
  const matches = [...text.matchAll(ORDER_ID_GLOBAL_PATTERN)]
  if (matches.length === 0) return []

  return matches.map((match, index) => {
    const start = match.index ?? 0
    const end = matches[index + 1]?.index ?? text.length
    return text.slice(start, end).trim()
  })
}

function extractOrder(block: string): DarazOrder | null {
  const orderId = block.match(ORDER_ID_PATTERN)?.[1]
  if (!orderId) return null

  const shop = block.match(
    /\b(?:shop(?:ping)?(?:\s+name)?|seller|sold\s+by|store|merchant)\s*[:：-]\s*([^\r\n|]+)/i,
  )?.[1]?.trim() ?? ''
  const product = block.match(
    /\b(?:product(?:\s+name)?|item(?:\s+name)?)\s*[:：-]\s*([^\r\n|]+)/i,
  )?.[1]?.trim() ?? ''
  const quantityMatch = block.match(
    /\b(?:quantity|qty)\s*[:：-]?\s*(\d+)\b|\b(\d+)\s*(?:items?|units?)\b/i,
  )
  const quantity = quantityMatch?.[1] ?? quantityMatch?.[2] ?? ''
  const date = block.match(
    /\b(?:order\s*date|placed(?:\s+on)?|date)\s*:?\s*((?:\d{4}[-/]\d{1,2}[-/]\d{1,2})|(?:\d{1,2}[-/]\d{1,2}[-/]\d{2,4})|(?:[A-Z][a-z]+\s+\d{1,2},?\s+\d{4}))/i,
  )?.[1] ?? ''
  const amount = block.match(
    /\b(?:order\s+total|total|amount|price|paid)\s*:?\s*((?:(?:PKR|Rs\.?|৳|Tk\.?|BDT|LKR|USD|\$)\s*[\d,.]+)|(?:[\d,.]+\s*(?:PKR|Rs\.?|৳|Tk\.?|BDT|LKR|USD)))/i,
  )?.[1] ?? ''
  const status = block.match(
    /\b(refund\s+in\s+progress|ready\s+to\s+ship|out\s+for\s+delivery|to\s+ship|to\s+receive|delivered|shipped|processing|packed|completed|cancelled|canceled|returned|refunded|pending)\b/i,
  )?.[1] ?? ''

  return { orderId, date, shop, product, quantity, amount, status }
}

export function extractDarazOrders(textBlocks: string[]): DarazOrder[] {
  const orders = new Map<string, DarazOrder>()

  for (const text of textBlocks) {
    const normalized = text.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ')
    const blocks = splitOrderBlocks(normalized)
    for (const block of blocks) {
      const order = extractOrder(block)
      if (!order) continue

      const key = order.orderId.toLocaleLowerCase()
      const existing = orders.get(key)
      if (!existing) {
        orders.set(key, order)
        continue
      }

      orders.set(key, {
        orderId: existing.orderId,
        date: existing.date || order.date,
        shop: existing.shop || order.shop,
        product: existing.product || order.product,
        quantity: existing.quantity || order.quantity,
        amount: existing.amount || order.amount,
        status: existing.status || order.status,
      })
    }
  }

  return [...orders.values()]
}

export type VisibleDarazOrderPage =
  | { status: 'security-block'; error: WebsitePageError }
  | { status: 'wrong-page' }
  | { status: 'empty' }
  | { status: 'orders'; orders: DarazOrder[] }

export function parseVisibleDarazOrderPage(text: string): VisibleDarazOrderPage {
  const pageError = detectWebsitePageError('Daraz', text)
  if (pageError) return { status: 'security-block', error: pageError }
  if (!/\b(?:my\s+orders?|order\s+history)\b/i.test(text)) return { status: 'wrong-page' }
  const orders = extractDarazOrders([text])
  return orders.length > 0 ? { status: 'orders', orders } : { status: 'empty' }
}
