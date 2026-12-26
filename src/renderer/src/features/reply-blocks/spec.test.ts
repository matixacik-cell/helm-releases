import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { parseChart, parseSheet, sheetCsv, sortSheetRows } from './spec'
import { sheetWorkbook } from '@shared/spreadsheet'

describe('reply sheets', () => {
  it('reads quoted CSV, preserves text identifiers and sorts numbers with blanks at the end', () => {
    const sheet = parseSheet('# Orders\r\nItem,Count,Code\r\n"One, blue",12,001\r\n"Two ""small""",2,008\r\n"An\nextra",,000')
    expect(sheet?.title).toBe('Orders')
    expect(sheet?.rows).toEqual([['One, blue', 12, '001'], ['Two "small"', 2, '008'], ['An\nextra', '', '000']])
    expect(sortSheetRows(sheet!.rows, 1, false).map((row) => row[1])).toEqual([2, 12, ''])
    expect(sortSheetRows(sheet!.rows, 1, true).map((row) => row[1])).toEqual([12, 2, ''])
  })

  it('reads plain JSON objects without treating inherited properties as cells', () => {
    const sheet = parseSheet('[{"name":"Iris","count":1},{"name":"Maya","note":true}]')
    expect(sheet?.columns).toEqual(['name', 'count', 'note'])
    expect(sheet?.rows).toEqual([['Iris', 1, null], ['Maya', null, true]])
    expect(parseSheet('Name,Count\n"unclosed')).toBeNull()
  })

  it('exports a real worksheet and keeps formula-looking text inert', () => {
    const data = [['=2+2', 17], ['<tag>&', false]]
    expect(sheetCsv(['Label', 'Value'], data)).toContain("'=2+2,17")
    const book = unzipSync(sheetWorkbook(['Label', 'Value'], data))
    expect(Object.keys(book)).toContain('[Content_Types].xml')
    const xml = strFromU8(book['xl/worksheets/sheet1.xml']!)
    expect(xml).toContain('<t xml:space="preserve">=2+2</t>')
    expect(xml).toContain('<t xml:space="preserve">&lt;tag&gt;&amp;</t>')
    expect(xml).toContain('<c r="B2" s="2"><v>17</v></c>')
    expect(xml).not.toContain('<f>')
  })
})

describe('reply charts', () => {
  it('validates series values and retains legitimate negative comparisons', () => {
    const valid = { type: 'bar', labels: ['May', 'June'], series: [{ name: 'Orders', values: [0, -50] }] }
    expect(parseChart(JSON.stringify(valid))?.series[0]?.values).toEqual([0, -50])
    expect(parseChart(JSON.stringify({ ...valid, type: 'pie' }))).toBeNull()
    expect(parseChart(JSON.stringify({ ...valid, labels: ['May'] }))).toBeNull()
  })
})
