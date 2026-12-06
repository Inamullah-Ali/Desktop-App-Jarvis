import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { createDocument } from './documentFiles.ts'

describe('createDocument Excel output', () => {
  it('writes and verifies a header plus ten student rows', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-excel-test-'))
    const filePath = path.join(directory, 'students.xlsx')
    const rows = [
      ['Roll No', 'Name', 'Marks'],
      ...Array.from({ length: 10 }, (_, index) => [`${index + 1}`, `Student ${index + 1}`, 70 + index]),
    ]

    try {
      const summary = await createDocument(filePath, 'excel', JSON.stringify(rows), 10)
      assert.deepEqual(summary, { rowCount: 11, columnCount: 3 })

      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.readFile(filePath)
      const worksheet = workbook.worksheets[0]
      assert.equal(worksheet.actualRowCount, 11)
      assert.equal(worksheet.getCell('A1').value, 'Roll No')
      assert.equal(worksheet.getCell('B2').value, 'Student 1')
      assert.equal(worksheet.getCell('C11').value, 79)
      assert.equal(worksheet.views[0]?.state, 'normal')
      assert.equal(worksheet.views[0]?.activeCell, 'A1')
      assert.equal(worksheet.columns.length, 3)
      assert.ok(worksheet.columns.every((column) => (column.width ?? 0) >= 20))
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  it('rejects a header-only workbook when the request requires ten records', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-excel-test-'))
    const filePath = path.join(directory, 'students.xlsx')

    try {
      await assert.rejects(
        createDocument(filePath, 'excel', JSON.stringify([['Roll No', 'Name', 'Marks']]), 10),
        /has 0 data rows; the request requires 10 data rows/,
      )
      assert.equal(fs.existsSync(filePath), false)
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  it('rejects empty or blank-row Excel content without creating a file', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-excel-test-'))
    const filePath = path.join(directory, 'empty.xlsx')

    try {
      await assert.rejects(createDocument(filePath, 'excel', JSON.stringify([['Name', 'Marks'], ['', '']])))
      assert.equal(fs.existsSync(filePath), false)
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  it('converts JSON object rows into named worksheet columns', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-excel-test-'))
    const filePath = path.join(directory, 'object-rows.xlsx')

    try {
      await createDocument(filePath, 'excel', JSON.stringify([
        { Name: 'Ayesha', Marks: 90 },
        { Name: 'Bilal', Marks: 82 },
      ]))
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.readFile(filePath)
      const worksheet = workbook.worksheets[0]
      assert.equal(worksheet.getCell('A1').value, 'Name')
      assert.equal(worksheet.getCell('B1').value, 'Marks')
      assert.equal(worksheet.getCell('A3').value, 'Bilal')
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  it('splits Markdown table cells into worksheet columns', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-excel-test-'))
    const filePath = path.join(directory, 'markdown-table.xlsx')

    try {
      await createDocument(
        filePath,
        'excel',
        '| Roll No | Name | Marks |\n| --- | --- | ---: |\n| 001 | Ayesha | 90 |',
      )
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.readFile(filePath)
      const worksheet = workbook.worksheets[0]
      assert.equal(worksheet.actualRowCount, 2)
      assert.equal(worksheet.getCell('B2').value, 'Ayesha')
      assert.equal(worksheet.getCell('C2').value, '90')
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})
