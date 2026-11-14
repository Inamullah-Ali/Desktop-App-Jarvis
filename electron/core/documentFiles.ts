import { nowDate } from '../../lib/date'
import ExcelJS from 'exceljs'
import { Document, Packer, Paragraph } from 'docx'
import PDFDocument from 'pdfkit'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export type DocumentFormat = 'pdf' | 'word' | 'excel'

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
      : typeof parsed === 'object' && parsed !== null && 'rows' in parsed
        ? (parsed as { rows: unknown }).rows
        : null
    if (!Array.isArray(rows) || rows.some((row) => !Array.isArray(row))) {
      throw new Error('Excel JSON must be an array of rows or an object containing a rows array.')
    }
    return rows as unknown[][]
  }
  return parseDelimitedRows(content)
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

async function writeExcel(filePath: string, title: string, content: string): Promise<void> {
  const rows = getWorksheetRows(content)
  if (rows.length === 0) throw new Error('Excel content is empty.')
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Jarvis'
  workbook.created = nowDate()
  const worksheet = workbook.addWorksheet(title.slice(0, 31) || 'Sheet1')
  worksheet.addRows(rows)
  worksheet.columns.forEach((column) => {
    const values = column.values ?? []
    column.width = Math.min(60, Math.max(12, ...values.map((value) => String(value ?? '').length + 2)))
  })
  if (rows.length > 0) {
    worksheet.getRow(1).font = { bold: true }
    worksheet.views = [{ state: 'frozen', ySplit: 1 }]
  }
  await workbook.xlsx.writeFile(filePath)
}

export async function createDocument(
  outputPath: string,
  format: DocumentFormat,
  content: string,
): Promise<void> {
  if (content.length > 5_000_000) throw new Error('Document content is too large (maximum 5 MB).')
  const title = path.basename(outputPath, path.extname(outputPath))
  const temporaryPath = path.join(path.dirname(outputPath), `.${randomUUID()}.tmp`)

  try {
    if (format === 'pdf') await writePdf(temporaryPath, title, content)
    else if (format === 'word') await writeWord(temporaryPath, title, content)
    else await writeExcel(temporaryPath, title, content)

    fs.copyFileSync(temporaryPath, outputPath, fs.constants.COPYFILE_EXCL)
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath)
  }
}
