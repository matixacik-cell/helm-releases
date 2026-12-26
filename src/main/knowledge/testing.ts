/**
 * Test fixtures: a folder with one file of every supported kind, made from
 * scratch (a hand-built PDF, Office files zipped by our own writer). Tests only.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeZip } from './zip'

/** A one-page PDF with real text (Helvetica, one line per entry). */
export function makePdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`)
  const content = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out))
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = Buffer.byteLength(out)
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A Word file: [style, text] paragraphs (style "Heading1" etc. or ""). */
export function makeDocx(paras: [string, string][]): Buffer {
  const body = paras
    .map(([style, text]) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`)
    .join('')
  return writeZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`
  })
}

/** A spreadsheet with one sheet of rows (strings go through sharedStrings). */
export function makeXlsx(sheetName: string, rows: (string | number)[][]): Buffer {
  const strings: string[] = []
  const sheet = rows
    .map(
      (r, ri) =>
        `<row r="${ri + 1}">${r
          .map((v, ci) => {
            const ref = `${String.fromCharCode(65 + ci)}${ri + 1}`
            if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`
            strings.push(v)
            return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`
          })
          .join('')}</row>`
    )
    .join('')
  return writeZip({
    'xl/workbook.xml': `<workbook><sheets><sheet name="${xmlEsc(sheetName)}" sheetId="1"/></sheets></workbook>`,
    'xl/sharedStrings.xml': `<sst>${strings.map((s) => `<si><t>${xmlEsc(s)}</t></si>`).join('')}</sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheet}</sheetData></worksheet>`
  })
}

export function makePptx(slides: string[][]): Buffer {
  const files: Record<string, string> = {}
  slides.forEach((paras, i) => {
    files[`ppt/slides/slide${i + 1}.xml`] = `<p:sld><p:cSld><p:spTree>${paras.map((t) => `<a:p><a:r><a:t>${xmlEsc(t)}</a:t></a:r></a:p>`).join('')}</p:spTree></p:cSld></p:sld>`
  })
  return writeZip(files)
}

/** 1x1 PNG. */
export const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

/** A bakery's docs folder with one file of every kind. Returns the folder. */
export function writeFixtureFolder(parent: string, name = 'Bakery docs'): string {
  const dir = join(parent, name)
  mkdirSync(join(dir, 'recipes'), { recursive: true })
  mkdirSync(join(dir, 'node_modules', 'junk'), { recursive: true })
  writeFileSync(join(dir, 'node_modules', 'junk', 'index.md'), '# should never be indexed\nzebracorn')
  writeFileSync(join(dir, '.secret.md'), 'hidden zebracorn')
  writeFileSync(
    join(dir, 'handbook.md'),
    '# Harbor Lights handbook\n\nWelcome to the bakery.\n\n## Refund policy\n\nCustomers get a full refund within 14 days if a cake arrives damaged. Bring the receipt.\n\n## Opening hours\n\nWe open at 6am every weekday and close at 2pm.\n'
  )
  writeFileSync(join(dir, 'notes.txt'), 'The sourdough starter is called Bubbles and lives in the walk-in fridge.\n')
  writeFileSync(join(dir, 'prices.csv'), 'item,price\ncroissant,3.50\nbaguette,2.80\ncinnamon swirl,4.20\n')
  writeFileSync(join(dir, 'oven.py'), 'def preheat(oven):\n    """Bring the deck oven to 230 degrees before the baguettes go in."""\n    oven.set(230)\n')
  writeFileSync(
    join(dir, 'about.html'),
    '<!doctype html><html><head><title>About the bakery</title><style>.x{}</style><script>var tracking = 1</script></head><body><nav>Home | Shop</nav><main><h1>Our story</h1><p>Founded in 1987 by the Marsh family &amp; friends.</p><ul><li>Fresh rye</li><li>Lemon tart</li></ul></main><footer>Copyright</footer></body></html>'
  )
  writeFileSync(join(dir, 'safety.pdf'), makePdf(['Allergen guide', 'All pistachio products are made on a separate line.']))
  writeFileSync(
    join(dir, 'training.docx'),
    makeDocx([
      ['Heading1', 'New staff training'],
      ['', 'Every new baker shadows the head baker for two weeks.'],
      ['Heading2', 'Knife safety'],
      ['', 'Always cut away from the body.']
    ])
  )
  writeFileSync(join(dir, 'suppliers.xlsx'), makeXlsx('Suppliers', [['Supplier', 'Product'], ['Millbrook Farm', 'stoneground flour'], ['Coastal Dairy', 'cultured butter']]))
  writeFileSync(join(dir, 'pitch.pptx'), makePptx([['Wholesale pitch', 'We deliver before dawn'], ['Pricing', 'Volume discount from 40 loaves']]))
  writeFileSync(join(dir, 'recipes', 'focaccia.md'), '# Focaccia\n\nUse rosemary, flaky salt and plenty of olive oil. Proof for 18 hours.\n')
  writeFileSync(join(dir, 'logo.png'), PNG_1X1)
  writeFileSync(join(dir, 'tool.exe'), 'MZ not supported')
  return dir
}
