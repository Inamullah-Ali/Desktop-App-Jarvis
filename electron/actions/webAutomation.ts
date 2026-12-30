import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import ExcelJS from 'exceljs'
import { openChromuxPage } from './chromux'
import {
  detectWebsitePageError,
  parseVisibleDarazOrderPage,
  parseVisibleWebTable,
  type DarazOrder,
} from './webAutomationData'

const DARAZ_HOME_URL = 'https://www.daraz.pk'
const MAX_VISIBLE_PAGE_TEXT_LENGTH = 200_000
let latestDarazOrdersFilePath: string | null = null

export function getLatestDarazOrdersFilePath(): string | null {
  return latestDarazOrdersFilePath
}

function reserveDesktopFile(prefix: string): string {
  const desktop = app.getPath('desktop')
  fs.mkdirSync(desktop, { recursive: true })
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const baseName = `${prefix}_${timestamp}`

  for (let suffix = 0; suffix < 100; suffix++) {
    const fileName = `${baseName}${suffix === 0 ? '' : `_${suffix}`}.xlsx`
    const filePath = path.join(desktop, fileName)
    try {
      const descriptor = fs.openSync(filePath, 'wx')
      fs.closeSync(descriptor)
      return filePath
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
        continue
      }
      throw error
    }
  }
  throw new Error('Could not reserve a unique Excel filename on the Desktop.')
}

async function writeWorkbook(workbook: ExcelJS.Workbook, filePath: string): Promise<void> {
  try {
    await workbook.xlsx.writeFile(filePath)
  } catch (error) {
    try {
      fs.unlinkSync(filePath)
    } catch (cleanupError) {
      console.error('[WebDataExport] Could not remove the incomplete workbook:', cleanupError)
    }
    throw error
  }
}

async function writeOrdersToExcel(orders: DarazOrder[]): Promise<string> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Jarvice'
  workbook.created = new Date()
  const worksheet = workbook.addWorksheet('Orders')
  worksheet.columns = [
    { header: 'Order ID', key: 'orderId', width: 24 },
    { header: 'Date', key: 'date', width: 20 },
    { header: 'Shop', key: 'shop', width: 28 },
    { header: 'Product', key: 'product', width: 42 },
    { header: 'Quantity', key: 'quantity', width: 12 },
    { header: 'Amount', key: 'amount', width: 22 },
    { header: 'Status', key: 'status', width: 24 },
  ]
  worksheet.views = [{ state: 'frozen', ySplit: 1 }]
  worksheet.getRow(1).font = { bold: true }
  worksheet.addRows(orders)
  worksheet.autoFilter = { from: 'A1', to: 'G1' }

  const filePath = reserveDesktopFile('Daraz_Orders')
  await writeWorkbook(workbook, filePath)
  latestDarazOrdersFilePath = filePath
  console.info(`[DarazOrderExport] Saved ${orders.length} visible orders to the Desktop.`)
  return `Daraz orders workbook saved: ${filePath} (${orders.length} orders).`
}

export const OPEN_DARAZ_IN_CHROME_TOOL = {
  name: 'open_daraz_in_chrome',
  description:
    'Opens Daraz in the isolated Chromux profile and returns its accessibility snapshot. The AI tab stays in the background. Never automate past login, CAPTCHA, access-denied, or other security checks.',
  parameters: {
    type: 'OBJECT',
    properties: {},
    required: [],
  },
}

export async function openDarazInChrome(): Promise<string> {
  return openChromuxPage(DARAZ_HOME_URL, 'agent-daraz')
}

export const EXPORT_DARAZ_ORDERS_TOOL = {
  name: 'export_daraz_orders_to_excel',
  description:
    'Creates an Excel workbook from order fields visible in the latest browser snapshot. Call only after the user has completed login/security checks and the visible page is verified as My Orders. Never use it to bypass a block or infer hidden order data.',
  parameters: {
    type: 'OBJECT',
    properties: {
      visible_page_text: {
        type: 'STRING',
        description: 'Relevant order-page text from the latest browser snapshot, including visible order IDs, dates, totals, and statuses.',
      },
    },
    required: ['visible_page_text'],
  },
}

export async function exportDarazOrdersToExcel(args: Record<string, unknown>): Promise<string> {
  const visiblePageText = typeof args.visible_page_text === 'string'
    ? args.visible_page_text.trim()
    : ''
  if (!visiblePageText) throw new Error('Provide order-page text from the latest Chromux snapshot.')
  if (visiblePageText.length > MAX_VISIBLE_PAGE_TEXT_LENGTH) {
    throw new Error('The visible page text is too large to export.')
  }

  const parsedPage = parseVisibleDarazOrderPage(visiblePageText)
  if (parsedPage.status === 'security-block') {
    return 'Daraz is showing an access or verification error. I stopped without exporting; please handle it manually or skip this task.'
  }
  if (parsedPage.status === 'wrong-page') {
    return 'I could not verify that the visible page is Daraz My Orders. No Excel file was created.'
  }
  if (parsedPage.status === 'empty') {
    return 'No readable order IDs were present in the visible Chromux snapshot. No Excel file was created.'
  }

  return writeOrdersToExcel(parsedPage.orders)
}

export const EXPORT_VISIBLE_WEB_DATA_TOOL = {
  name: 'export_visible_web_data_to_excel',
  description:
    'Saves a table extracted from the final Chromux accessibility snapshot to an Excel workbook on the Desktop. Every data cell must appear in the supplied visible-page text; hidden page data and invented values are rejected.',
  parameters: {
    type: 'OBJECT',
    properties: {
      visible_page_text: {
        type: 'STRING',
        description: 'The final Chromux accessibility snapshot used to verify and extract the visible table.',
      },
      headers: {
        type: 'ARRAY',
        items: { type: 'STRING' },
        description: 'Column names for the visible table.',
      },
      rows: {
        type: 'ARRAY',
        items: {
          type: 'ARRAY',
          items: { type: 'STRING' },
        },
        description: 'Visible table rows, with every cell copied from the supplied visible-page text.',
      },
      file_name: {
        type: 'STRING',
        description: 'Optional filename stem using letters, numbers, underscores, or hyphens.',
      },
    },
    required: ['visible_page_text', 'headers', 'rows'],
  },
}

export async function exportVisibleWebDataToExcel(args: Record<string, unknown>): Promise<string> {
  const visiblePageText = typeof args.visible_page_text === 'string'
    ? args.visible_page_text.trim()
    : ''
  if (!visiblePageText) throw new Error('Provide the final visible page text from the Chromux snapshot.')
  if (visiblePageText.length > MAX_VISIBLE_PAGE_TEXT_LENGTH) {
    throw new Error('The visible page text is too large to export.')
  }
  if (detectWebsitePageError('Website', visiblePageText)) {
    throw new Error('The visible page contains a website error or security block; no workbook was created.')
  }

  const table = parseVisibleWebTable(args.headers, args.rows, visiblePageText)
  let fileName = 'Web_Data'
  if ('file_name' in args) {
    if (
      typeof args.file_name !== 'string' ||
      !/^[A-Za-z0-9_-]{1,40}$/.test(args.file_name)
    ) {
      throw new Error('The workbook filename must contain 1-40 letters, numbers, underscores, or hyphens.')
    }
    fileName = args.file_name
  }
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Jarvice'
  workbook.created = new Date()
  const worksheet = workbook.addWorksheet('Visible Data')
  worksheet.addRow(table.headers)
  worksheet.getRow(1).font = { bold: true }
  table.rows.forEach((row) => worksheet.addRow(row))
  worksheet.views = [{ state: 'frozen', ySplit: 1 }]
  worksheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: table.headers.length },
  }

  const filePath = reserveDesktopFile(fileName)
  await writeWorkbook(workbook, filePath)
  if (fileName === 'Daraz_Orders') latestDarazOrdersFilePath = filePath
  return `Excel file saved: ${filePath} (${table.rows.length} rows).`
}
