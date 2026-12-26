import { strToU8, zipSync } from 'fflate'
export type SheetCell = string | number | boolean | null

/**
 * How a sheet is written beyond its plain cells.
 * formulas: a text cell that starts with "=" becomes a real formula (the document tool only; reply cards keep it inert text).
 * totals: true adds a bold Total row that sums the money columns; a list of column names sums exactly those.
 */
export type SheetOptions = { formulas?: boolean; totals?: boolean | string[] }

const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const SPREADSHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const PREFIX = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

export function officeXmlText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * The money rule: a column whose header names money (price, cost, total, amount, subtotal, sum, value,
 * eur, usd, € or $) shows its numbers and formulas with two decimals. Every other number stays General.
 */
export const isMoneyHeader = (header: string): boolean =>
  /\b(price|prices|cost|costs|total|totals|amount|amounts|subtotal|sum|value|eur|usd)\b|[€$£]/i.test(header)
/** A per-unit money column (Unit Price, Rate) is left out of an automatic Total when a column like Total exists. */
const isPerUnit = (header: string): boolean => /\b(unit|per|each|rate)\b/i.test(header)

/** Cell styles, by index into styles.xml cellXfs. */
export const STYLE = { text: 1, money: 2, zebraText: 3, zebraMoney: 4, header: 5, totalText: 6, totalMoney: 7, number: 8, zebraNumber: 9, headerRight: 10, totalNumber: 11 } as const

// Padding is a 1-character indent, so text and numbers never touch the cell lines.
// Fonts: 0 Arial, 1 Arial bold white (header), 2 Arial bold (total). Fills: 2 charcoal, 3 zebra gray, 4 total gray.
// Borders: 1 thin light gray, 2 thin with a dark top line (total).
const STYLES = '<styleSheet xmlns="' + SPREADSHEET + '">' +
  '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>' +
  '<fonts count="3"><font><sz val="11"/><color rgb="FF1F1F1F"/><name val="Arial"/><family val="2"/></font>' +
  '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/><family val="2"/></font>' +
  '<font><b/><sz val="11"/><color rgb="FF1F1F1F"/><name val="Arial"/><family val="2"/></font></fonts>' +
  '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FF262626"/><bgColor indexed="64"/></patternFill></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFF5F5F5"/><bgColor indexed="64"/></patternFill></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFE8E8E8"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border>' +
  '<border><left style="thin"><color rgb="FFD4D4D4"/></left><right style="thin"><color rgb="FFD4D4D4"/></right><top style="thin"><color rgb="FFD4D4D4"/></top><bottom style="thin"><color rgb="FFD4D4D4"/></bottom><diagonal/></border>' +
  '<border><left style="thin"><color rgb="FFD4D4D4"/></left><right style="thin"><color rgb="FFD4D4D4"/></right><top style="medium"><color rgb="FF262626"/></top><bottom style="thin"><color rgb="FFD4D4D4"/></bottom><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="12"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="164" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="0" fontId="2" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="164" fontId="2" fillId="4" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf>' +
  '<xf numFmtId="0" fontId="2" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" indent="1"/></xf></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'

export function columnName(index: number): string {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

const isFormula = (value: SheetCell, options: SheetOptions): value is string =>
  !!options.formulas && typeof value === 'string' && value.length > 1 && value.startsWith('=')

/** How wide a column is drawn, in characters: the longest header or cell plus padding, kept between 6 and 60. */
export function columnWidths(columns: string[], rows: SheetCell[][], money: boolean[], options: SheetOptions = {}): number[] {
  return columns.map((header, index) => {
    let longest = header.length + 2 // bold header text runs wider
    for (const row of rows) {
      const value = row[index]
      const text = isFormula(value ?? null, options) ? '000,000.00'
        : typeof value === 'number' ? (money[index] ? value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(value))
        : typeof value === 'boolean' ? 'FALSE' : value ?? ''
      longest = Math.max(longest, ...text.split('\n').map((line) => line.length))
    }
    return Math.min(60, Math.max(6, Math.ceil(longest + 3)))
  })
}

/**
 * A cached value for simple formulas (arithmetic on numbers and cells, SUM/AVERAGE/MIN/MAX/COUNT over ranges),
 * so previews and apps that do not recalculate still show the number. Anything else is left to the app.
 */
function evaluate(formula: string, lookup: (col: number, row: number) => number | undefined): number | undefined {
  const text = formula.toUpperCase().replace(/\s+/g, '')
  const tokens = text.match(/[A-Z]+\d+:[A-Z]+\d+|[A-Z]+\d+|[A-Z]+(?=\()|\d+(?:\.\d+)?|[-+*/(),]/g) ?? []
  if (!tokens.length || tokens.join('') !== text) return undefined
  const ref = (text: string) => {
    const [, letters = '', digits = '0'] = /^([A-Z]+)(\d+)$/.exec(text) ?? []
    let col = 0
    for (const letter of letters) col = col * 26 + letter.charCodeAt(0) - 64
    return [col - 1, Number(digits) - 1] as const
  }
  let at = 0
  const fail = (): never => { throw new Error('unsupported') }
  const values = (): number[] => {
    const token = tokens[at++] ?? fail()
    if (token.includes(':')) {
      const [from, to] = token.split(':').map(ref) as [readonly [number, number], readonly [number, number]]
      const list: number[] = []
      for (let r = Math.min(from[1], to[1]); r <= Math.max(from[1], to[1]); r++) {
        for (let c = Math.min(from[0], to[0]); c <= Math.max(from[0], to[0]); c++) {
          const value = lookup(c, r)
          if (value !== undefined) list.push(value)
        }
      }
      return list
    }
    at--
    return [sum()]
  }
  const atom = (): number => {
    const token = tokens[at++] ?? fail()
    if (token === '-') return -atom()
    if (token === '+') return atom()
    if (token === '(') { const value = sum(); if (tokens[at++] !== ')') fail(); return value }
    if (/^\d/.test(token)) return Number(token)
    if (/^[A-Z]+\d+$/.test(token)) return lookup(...ref(token)) ?? 0
    if (/^(SUM|AVERAGE|MIN|MAX|COUNT)$/.test(token) && tokens[at++] === '(') {
      const list: number[] = []
      if (tokens[at] !== ')') for (;;) { list.push(...values()); if (tokens[at] !== ',') break; at++ }
      if (tokens[at++] !== ')') fail()
      if (token === 'SUM') return list.reduce((a, b) => a + b, 0)
      if (token === 'COUNT') return list.length
      if (!list.length) return token === 'AVERAGE' ? fail() : 0
      return token === 'AVERAGE' ? list.reduce((a, b) => a + b, 0) / list.length : token === 'MIN' ? Math.min(...list) : Math.max(...list)
    }
    return fail()
  }
  const product = (): number => {
    let value = atom()
    while (tokens[at] === '*' || tokens[at] === '/') {
      const op = tokens[at++]
      const next = atom()
      if (op === '/' && next === 0) fail()
      value = op === '*' ? value * next : value / next
    }
    return value
  }
  function sum(): number {
    let value = product()
    while (tokens[at] === '+' || tokens[at] === '-') value = tokens[at++] === '+' ? value + product() : value - product()
    return value
  }
  try {
    const value = sum()
    return at === tokens.length && Number.isFinite(value) ? Math.round(value * 1e10) / 1e10 : undefined
  } catch { return undefined }
}

export function sheetWorkbook(columns: string[], rows: SheetCell[][], options: SheetOptions = {}): Uint8Array<ArrayBuffer> {
  const money = columns.map(isMoneyHeader)
  const body: SheetCell[][] = rows.map((row) => [...row])
  const totals = options.totals
  const totalColumns = new Set<number>()
  if (totals && rows.length) {
    if (Array.isArray(totals)) columns.forEach((header, index) => { if (totals.includes(header)) totalColumns.add(index) })
    else {
      const all = columns.map((_, index) => index).filter((index) => money[index])
      const whole = all.filter((index) => !isPerUnit(columns[index]!))
      for (const index of whole.length ? whole : all) totalColumns.add(index)
    }
  }
  const totalRow = totalColumns.size ? columns.map((_, index): SheetCell =>
    totalColumns.has(index) ? `=SUM(${columnName(index)}2:${columnName(index)}${rows.length + 1})` : null) : undefined
  if (totalRow && !totalColumns.has(0)) totalRow[0] = 'Total'
  const all = totalRow ? [...body, totalRow] : body
  // Sheet row (0 = header) -> is this value a formula? The Total row's sums always are, even with formulas off.
  const formulaAt = (value: SheetCell, row: number): value is string =>
    row > rows.length ? typeof value === 'string' && value.startsWith('=SUM(') : isFormula(value, options)

  // Cached values, worked out row by row, so a formula can use any number above or beside it.
  const cache = new Map<string, number | undefined>()
  const numberAt = (col: number, row: number): number | undefined => {
    if (row === 0) return undefined
    const value = all[row - 1]?.[col]
    if (typeof value === 'number') return value
    if (!formulaAt(value ?? null, row)) return undefined
    const key = `${col}:${row}`
    if (cache.has(key)) return cache.get(key)
    cache.set(key, undefined) // a loop gives up instead of recursing forever
    const result = evaluate((value as string).slice(1), numberAt)
    cache.set(key, result)
    return result
  }

  const cell = (value: SheetCell, col: number, row: number, style: number): string => {
    const r = `${columnName(col)}${row + 1}`
    if (formulaAt(value, row)) {
      const cached = numberAt(col, row)
      return `<c r="${r}" s="${style}"><f>${officeXmlText(value.slice(1))}</f>${cached === undefined ? '' : `<v>${cached}</v>`}</c>`
    }
    if (typeof value === 'number') return `<c r="${r}" s="${style}"><v>${value}</v></c>`
    if (typeof value === 'boolean') return `<c r="${r}" s="${style}" t="b"><v>${Number(value)}</v></c>`
    // Inline strings preserve leading zeros and avoid interpreting spreadsheet formulas.
    return `<c r="${r}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${officeXmlText(value ?? '')}</t></is></c>`
  }
  const styleOf = (row: number, col: number, value: SheetCell): number => {
    const numeric = typeof value === 'number' || formulaAt(value, row)
    const zebra = row % 2 === 0
    if (totalRow && row === all.length) return !numeric ? STYLE.totalText : money[col] ? STYLE.totalMoney : STYLE.totalNumber
    if (!numeric) return zebra ? STYLE.zebraText : STYLE.text
    return money[col] ? (zebra ? STYLE.zebraMoney : STYLE.money) : (zebra ? STYLE.zebraNumber : STYLE.number)
  }
  // A header sits over its values: right when the column holds only numbers, else left.
  const numberColumn = columns.map((_, col) => body.some((row) => row[col] != null) &&
    body.every((row) => row[col] == null || typeof row[col] === 'number' || formulaAt(row[col] ?? null, 1)))
  const header = `<row r="1" ht="22" customHeight="1">${columns.map((name, col) => cell(name, col, 0, numberColumn[col] ? STYLE.headerRight : STYLE.header)).join('')}</row>`
  const data = all.map((row, index) => {
    const r = index + 1
    // Every column gets a cell so borders and zebra stripes run the full width.
    return `<row r="${r + 1}" ht="18" customHeight="1">${columns.map((_, col) => cell(row[col] ?? null, col, r, styleOf(r, col, row[col] ?? null))).join('')}</row>`
  }).join('')
  const widths = columnWidths(columns, all, money, { formulas: true })
  const cols = `<cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>`
  const view = '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>'
  const entries = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': `<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${OFFICE_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${SPREADSHEET}" xmlns:r="${OFFICE_REL}"><sheets><sheet name="Sheet" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${OFFICE_REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${OFFICE_REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${SPREADSHEET}">${view}<sheetFormatPr defaultRowHeight="18"/>${cols}<sheetData>${header}${data}</sheetData></worksheet>`
  }
  return new Uint8Array(zipSync(Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, strToU8(PREFIX + text)]))))
}
