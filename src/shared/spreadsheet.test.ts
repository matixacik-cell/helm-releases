import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { columnName, columnWidths, isMoneyHeader, sheetWorkbook, STYLE, type SheetCell, type SheetOptions } from './spreadsheet'

const SHOPPING: { columns: string[]; rows: SheetCell[][] } = {
  columns: ['#', 'Item', 'Qty', 'Unit Price', 'Total'],
  rows: [[1, 'Organic bananas', 6, 0.35, '=C2*D2'], [2, 'Whole milk 1L', 2, 1.49, '=C3*D3'], [3, 'Sourdough bread', 1, 4.2, '=C4*D4']]
}

function sheet(columns: string[], rows: SheetCell[][], options?: SheetOptions) {
  const book = unzipSync(sheetWorkbook(columns, rows, options))
  return { book, xml: strFromU8(book['xl/worksheets/sheet1.xml']!), styles: strFromU8(book['xl/styles.xml']!) }
}
const cellXml = (xml: string, ref: string) => new RegExp(`<c r="${ref}"[^>]*?(?:/>|>.*?</c>)`).exec(xml)?.[0] ?? ''

describe('sheetWorkbook look', () => {
  it('ships a stylesheet whose cell styles match the indexes it uses', () => {
    const { book, styles } = sheet(SHOPPING.columns, SHOPPING.rows)
    expect(strFromU8(book['[Content_Types].xml']!)).toContain('/xl/styles.xml')
    expect(strFromU8(book['xl/_rels/workbook.xml.rels']!)).toContain('Target="styles.xml"')
    const xfs = [.../<cellXfs[^>]*>(.*)<\/cellXfs>/.exec(styles)![1]!.matchAll(/<xf /g)]
    expect(xfs.length).toBe(12)
    expect(Math.max(...Object.values(STYLE))).toBe(xfs.length - 1)
    expect(styles).toContain('<name val="Arial"/>')
    expect(styles).toContain('formatCode="#,##0.00"')
    expect(styles).toContain('rgb="FF262626"') // charcoal header, never green
  })

  it('styles a bold header, freezes it and stripes the body', () => {
    const { xml } = sheet(SHOPPING.columns, SHOPPING.rows)
    expect(xml).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>')
    expect(cellXml(xml, 'A1')).toContain(`s="${STYLE.headerRight}"`) // a number column
    expect(cellXml(xml, 'B1')).toContain(`s="${STYLE.header}"`)
    expect(cellXml(xml, 'B2')).toContain(`s="${STYLE.text}"`)
    expect(cellXml(xml, 'B3')).toContain(`s="${STYLE.zebraText}"`)
  })

  it('sizes columns to their longest value, within 6..60', () => {
    expect(columnWidths(['#', 'Item'], [[1, 'Organic bananas']], [false, false])).toEqual([6, 18])
    expect(columnWidths(['Note'], [['x'.repeat(200)]], [false])).toEqual([60])
    expect(columnWidths(['Price'], [[1234.5]], [true])).toEqual([11]) // "1,234.50" + padding
    const { xml } = sheet(SHOPPING.columns, SHOPPING.rows)
    expect(xml).toContain('<col min="2" max="2" width="18" customWidth="1"/>')
  })

  it('gives money columns two decimals and leaves other numbers General', () => {
    expect(['Price', 'Unit Price', 'Total', 'Cost (EUR)', 'Amount $', 'Value', 'Sum'].every(isMoneyHeader)).toBe(true)
    expect(['#', 'Qty', 'Item', 'Totality', 'Summary'].some(isMoneyHeader)).toBe(false)
    const { xml } = sheet(SHOPPING.columns, SHOPPING.rows)
    expect(cellXml(xml, 'D2')).toBe(`<c r="D2" s="${STYLE.money}"><v>0.35</v></c>`)
    expect(cellXml(xml, 'C2')).toBe(`<c r="C2" s="${STYLE.number}"><v>6</v></c>`)
  })

  it('writes formulas only when asked, with a cached value', () => {
    const inert = sheet(SHOPPING.columns, SHOPPING.rows).xml
    expect(inert).not.toContain('<f>')
    expect(cellXml(inert, 'E2')).toContain('<t xml:space="preserve">=C2*D2</t>')
    const { xml, book } = sheet(SHOPPING.columns, SHOPPING.rows, { formulas: true })
    expect(cellXml(xml, 'E2')).toBe(`<c r="E2" s="${STYLE.money}"><f>C2*D2</f><v>2.1</v></c>`)
    expect(cellXml(xml, 'E3')).toContain(`s="${STYLE.zebraMoney}"`)
    expect(strFromU8(book['xl/workbook.xml']!)).toContain('fullCalcOnLoad="1"')
    // Unknown functions are left for the app to calculate.
    expect(cellXml(sheet(['A'], [['=TODAY()']], { formulas: true }).xml, 'A2')).toBe(`<c r="A2" s="${STYLE.number}"><f>TODAY()</f></c>`)
  })

  it('adds a bold Total row that sums the whole money columns', () => {
    const { xml } = sheet(SHOPPING.columns, SHOPPING.rows, { formulas: true, totals: true })
    expect(cellXml(xml, 'A5')).toContain('>Total</t>')
    expect(cellXml(xml, 'A5')).toContain(`s="${STYLE.totalText}"`)
    expect(cellXml(xml, 'E5')).toBe(`<c r="E5" s="${STYLE.totalMoney}"><f>SUM(E2:E4)</f><v>9.28</v></c>`)
    expect(cellXml(xml, 'D5')).not.toContain('<f>') // a unit price is not summed when a Total column exists
    const prices = sheet(['Item', 'Price'], [['Milk', 1.49], ['Bread', 4.2]], { totals: true }).xml
    expect(cellXml(prices, 'B4')).toBe(`<c r="B4" s="${STYLE.totalMoney}"><f>SUM(B2:B3)</f><v>5.69</v></c>`)
    const chosen = sheet(SHOPPING.columns, SHOPPING.rows, { formulas: true, totals: ['Qty'] }).xml
    expect(cellXml(chosen, 'C5')).toContain('<f>SUM(C2:C4)</f><v>9</v>')
    expect(sheet(['Item'], [], { totals: true }).xml).not.toContain('<f>')
  })

  it('names columns past Z', () => {
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA'])
  })
})
