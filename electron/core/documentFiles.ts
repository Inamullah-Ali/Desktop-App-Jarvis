import { nowDate } from '../../lib/date.ts'
import ExcelJS from 'exceljs'
import { Document, Packer, Paragraph } from 'docx'
import PDFDocument from 'pdfkit'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export type DocumentFormat = 'pdf' | 'word' | 'excel'

export interface ExcelDocumentSummary {
  rowCount: number
  columnCount: number
}

const MIN_EXCEL_COLUMN_WIDTH = 20

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDelimitedRows(content: string): string[][] {
  const firstLine = content.split(/\r?\n/, 1)[0] ?? ''
  const delimiter = firstLine.includes('\t') ? '\t' : ','
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  for (let index = 0; index < content.length; index++) {
    const character = content[index]
    if (character === '"') {
      if (quoted && content[index + 1] === '"') {
        cell += '"'
        index++
      } else {
        quoted = !quoted
      }
    } else if (character === delimiter && !quoted) {
      row.push(cell)
      cell = ''
    } else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && content[index + 1] === '\n') index++
      row.push(cell)
      if (row.some((value) => value.length > 0)) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += character
    }
  }

  if (quoted) throw new Error('Excel data contains an unclosed quoted cell.')
  row.push(cell)
  if (row.some((value) => value.length > 0)) rows.push(row)
  return rows
}

function parseMarkdownRows(content: string): string[][] | undefined {
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (lines.length < 2 || !lines.every((line) => line.startsWith('|'))) return undefined

  return lines
    .map((line) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()))
    .filter((row) => !row.every((cell) => /^:?-{3,}:?$/.test(cell)))
}

function normalizeJsonRows(rows: unknown[]): unknown[][] {
  if (rows.every((row) => Array.isArray(row))) return rows as unknown[][]
  if (rows.every(isRecord)) {
    const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))]
    return [headers, ...rows.map((row) => headers.map((header) => row[header]))]
  }
  throw new Error('Excel JSON rows must all be arrays or all be objects with named columns.')
}

function getWorksheetRows(content: string): unknown[][] {
  const trimmed = content.trim()
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (error) {
      throw new Error(`Excel JSON is invalid: ${error instanceof Error ? error.message : String(error)}`)
    }

    const rows = Array.isArray(parsed)
      ? parsed
      : isRecord(parsed) && Array.isArray(parsed.rows)
        ? parsed.rows
        : null
    if (!rows) {
      throw new Error('Excel JSON must be rows or an object containing a rows array.')
    }
    return normalizeJsonRows(rows)
  }
  return parseMarkdownRows(content) ?? parseDelimitedRows(content)
}

function writePdf(filePath: string, title: string, content: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ autoFirstPage: true, margin: 54, info: { Title: title } })
    const output = fs.createWriteStream(filePath, { flags: 'wx' })
    output.once('error', reject)
    document.once('error', reject)
    output.once('finish', resolve)
    document.pipe(output)
    document.fontSize(18).text(title, { continued: false })
    document.moveDown()
    document.fontSize(11).text(content, { lineGap: 3 })
    document.end()
  })
}

async function writeWord(filePath: string, title: string, content: string): Promise<void> {
  const paragraphs = content.split(/\r?\n/).map((line) => new Paragraph(line))
  const document = new Document({
    sections: [{
      properties: {},
      children: [
        new Paragraph({ text: title, heading: 'Title' }),
        ...paragraphs,
      ],
    }],
  })
  const buffer = await Packer.toBuffer(document)
  fs.writeFileSync(filePath, buffer, { flag: 'wx' })
}

async function writeExcel(
  filePath: string,
  title: string,
  content: string,
  expectedDataRows?: number,
): Promise<ExcelDocumentSummary> {
  const rows = getWorksheetRows(content)
  if (rows.length === 0) throw new Error('Excel content is empty.')
  if (expectedDataRows !== undefined && rows.length !== expectedDataRows + 1) {
    throw new Error(
      `Excel content has ${Math.max(0, rows.length - 1)} data rows; the request requires ${expectedDataRows} data rows plus one header row.`,
    )
  }
  if (rows.some((row) => row.length === 0 || row.every((cell) => cell === null || cell === undefined || String(cell).trim() === ''))) {
    throw new Error('Excel data contains an empty row; provide values for every requested record.')
  }
  if (rows.some((row) => row.some((cell) => cell !== null && cell !== undefined && !['string', 'number', 'boolean'].includes(typeof cell)))) {
    throw new Error('Excel cells must contain only text, numbers, booleans, or empty values.')
  }
  const expectedColumnCount = Math.max(...rows.map((row) => row.length))
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Jarvis'
  workbook.created = nowDate()
  const worksheet = workbook.addWorksheet(title.slice(0, 31) || 'Sheet1')
  worksheet.columns = Array.from({ length: expectedColumnCount }, (_, columnIndex) => {
    const values = rows.map((row) => row[columnIndex])
    const contentWidth = Math.max(...values.map((value) => String(value ?? '').length + 2))
    return { width: Math.min(60, Math.max(MIN_EXCEL_COLUMN_WIDTH, contentWidth)) }
  })
  worksheet.addRows(rows)
  if (rows.length > 0) {
    worksheet.getRow(1).font = { bold: true }
    worksheet.views = [{ state: 'normal', activeCell: 'A1' }]
  }
  await workbook.xlsx.writeFile(filePath)

  const savedWorkbook = new ExcelJS.Workbook()
  await savedWorkbook.xlsx.readFile(filePath)
  const savedWorksheet = savedWorkbook.worksheets[0]
  if (
    !savedWorksheet
    || savedWorksheet.actualRowCount !== rows.length
    || savedWorksheet.actualColumnCount < expectedColumnCount
  ) {
    throw new Error('The saved Excel workbook did not retain all supplied rows and columns.')
  }
  for (let columnIndex = 0; columnIndex < expectedColumnCount; columnIndex++) {
    const width = savedWorksheet.getColumn(columnIndex + 1).width
    if (typeof width !== 'number' || width < MIN_EXCEL_COLUMN_WIDTH) {
      throw new Error(`The saved Excel workbook has an unreadable width for column ${columnIndex + 1}.`)
    }
  }
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    for (let columnIndex = 0; columnIndex < expectedColumnCount; columnIndex++) {
      const expectedValue = rows[rowIndex][columnIndex]
      const savedValue = savedWorksheet.getCell(rowIndex + 1, columnIndex + 1).value
      const bothEmpty = (expectedValue === null || expectedValue === undefined)
        && (savedValue === null || savedValue === undefined)
      if (expectedValue !== savedValue && !bothEmpty) {
        throw new Error(`The saved Excel workbook did not retain the supplied value at row ${rowIndex + 1}, column ${columnIndex + 1}.`)
      }
    }
  }
  return { rowCount: savedWorksheet.actualRowCount, columnCount: savedWorksheet.actualColumnCount }
}

export async function createDocument(
  outputPath: string,
  format: DocumentFormat,
  content: string,
  expectedDataRows?: number,
): Promise<ExcelDocumentSummary | undefined> {
  if (content.length > 5_000_000) throw new Error('Document content is too large (maximum 5 MB).')
  const title = path.basename(outputPath, path.extname(outputPath))
  const temporaryPath = path.join(path.dirname(outputPath), `.${randomUUID()}.tmp`)

  try {
    let excelSummary: ExcelDocumentSummary | undefined
    if (format === 'pdf') await writePdf(temporaryPath, title, content)
    else if (format === 'word') await writeWord(temporaryPath, title, content)
    else excelSummary = await writeExcel(temporaryPath, title, content, expectedDataRows)

    fs.copyFileSync(temporaryPath, outputPath, fs.constants.COPYFILE_EXCL)
    return excelSummary
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath)
  }
}
