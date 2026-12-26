/**
 * The Office skills' Python scripts run on a computer with plain Python (Helm's change, skills/SOURCES.md).
 * They import `defusedxml`, which is not part of Python: without it `comment.py` ends in
 * "ModuleNotFoundError: No module named 'defusedxml'".
 * `python3 -S` leaves out every installed package, so the package is missing here whatever the machine has.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const python = ['python3', 'python'].find((p) => spawnSync(p, ['-S', '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'], { timeout: 20_000, windowsHide: true }).status === 0)
const skills = join(process.cwd(), 'skills')
const office = (skill: string) => join(skills, skill, 'scripts', 'office')
/** -S: no installed packages. -B: no __pycache__ written into the skills folder. */
const py = (args: string[], cwd?: string) => {
  const r = spawnSync(python!, ['-S', '-B', ...args], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', windowsHide: true, ...(cwd ? { cwd } : {}) })
  return { ...r, stdout: r.stdout.replaceAll('\r\n', '\n'), stderr: r.stderr.replaceAll('\r\n', '\n') } // Windows' line ends
}

const MAKE_DOCX = `
import sys, zipfile
parts = {
  "[Content_Types].xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  "_rels/.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  "word/_rels/document.xml.rels": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>',
  "word/document.xml": '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Fees are capped </w:t></w:r><w:r><w:t>at 500.</w:t></w:r></w:p></w:body></w:document>',
}
with zipfile.ZipFile(sys.argv[1], "w") as z:
  for name, text in parts.items():
    z.writestr(name, text)
`
const READ_PART = 'import sys, zipfile; print(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]).decode("utf-8"))'
/** Loads the stand-in the way the scripts do, then runs `code` with `defusedxml` meaning the stand-in. */
const withStandIn = (skill: string, code: string) => py(['-c', `import sys\nsys.path.insert(0, sys.argv[1])\nfrom helpers import defused_fallback\nimport defusedxml.minidom, defusedxml.ElementTree as ET\nfrom defusedxml.common import DefusedXmlException\n${code}`, office(skill)])

describe.skipIf(!python)('the Office scripts without the defusedxml package', () => {
  let dir: string
  let docx: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-office-scripts-'))
    docx = join(dir, 'doc.docx')
    expect(py(['-c', MAKE_DOCX, docx]).status).toBe(0)
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('the package really is missing in these runs', () => {
    const r = py(['-c', 'import defusedxml'])
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain("No module named 'defusedxml'")
  })
  it('word: merge_runs.py runs and joins the split text', () => {
    const out = join(dir, 'merged.docx')
    const r = py([join(skills, 'word', 'scripts', 'merge_runs.py'), docx, '-o', out])
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(py(['-c', READ_PART, out, 'word/document.xml']).stdout).toContain('Fees are capped at 500.</w:t>')
  })
  it('word: comment.py runs and writes the comment', () => {
    const out = join(dir, 'annotated.docx')
    const r = py([join(skills, 'word', 'scripts', 'comment.py'), docx, 'This cap is too low', '-o', out])
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('Added comment id=0')
    expect(py(['-c', READ_PART, out, 'word/comments.xml']).stdout).toContain('This cap is too low')
  })
  it.each(['word', 'excel', 'powerpoint'])('%s: validate.py names the one package it still needs, in one line, no traceback', (skill) => {
    const r = py([join(office(skill), 'validate.py'), docx])
    expect(r.status).toBe(2)
    expect(r.stderr.trim()).toBe('Error: validate.py needs the Python package lxml, which is not installed on this computer, so nothing was checked. The user can add it with: python3 -m pip install lxml')
    expect(r.stderr).not.toContain('Traceback')
    expect(r.stdout).toBe('')
  })
  it('powerpoint: clean.py gets past its imports (it then says what it needs)', () => {
    const r = py([join(skills, 'powerpoint', 'scripts', 'clean.py')])
    expect(r.stderr).not.toContain('ModuleNotFoundError')
    expect(r.stderr).not.toContain('Traceback')
  })
  it("word's skill text says what validate.py needs", () => {
    expect(readFileSync(join(skills, 'word', 'SKILL.md'), 'utf8')).toContain('validate.py needs the Python package lxml')
  })

  it('the stand-in is the same file in all three skills, and no script is left with a bare import', () => {
    const copy = (skill: string) => readFileSync(join(office(skill), 'helpers', 'defused_fallback.py'), 'utf8')
    expect(copy('excel')).toBe(copy('word'))
    expect(copy('powerpoint')).toBe(copy('word'))
    const bare = py(['-c', `
import pathlib, sys
bad = []
for f in pathlib.Path(sys.argv[1]).rglob("*.py"):
    if f.name == "defused_fallback.py" or not any(part in ("word", "excel", "powerpoint") for part in f.parts):
        continue
    text = f.read_text(encoding="utf-8")
    if "defusedxml" in text and "import defused_fallback" not in text:
        bad.append(str(f))
print("\\n".join(bad))
`, skills])
    expect(bad(bare.stdout)).toEqual([])
  })
  const bad = (out: string) => out.split('\n').filter(Boolean)

  it('the stand-in parses like the real thing', () => {
    const r = withStandIn('word', `
dom = defusedxml.minidom.parseString('<a xmlns="urn:x"><b k="v">hi</b></a>')
print(dom.documentElement.namespaceURI, dom.getElementsByTagName("b")[0].getAttribute("k"))
print(defusedxml.minidom.parse(sys.argv[2]).documentElement.tagName)
print(ET.parse(sys.argv[2]).getroot().tag)
print([el.tag for _, el in defusedxml.ElementTree.iterparse(sys.argv[2])])
`.replaceAll('sys.argv[2]', JSON.stringify(xml('<r><c/></r>'))))
    expect(r.stderr).toBe('')
    expect(r.stdout.trim().split('\n')).toEqual(['urn:x v', 'r', 'r', "['c', 'r']"])
  })
  it('it refuses what defusedxml refuses: declared entities (the "billion laughs" trick) and external ones', () => {
    const bomb = '<!DOCTYPE r [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]><r>&b;</r>'
    const external = '<!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><r>&x;</r>'
    const r = withStandIn('word', `
for text in (${JSON.stringify(bomb)}, ${JSON.stringify(external)}):
    for parse in (defusedxml.minidom.parseString, ET.fromstring):
        try:
            parse(text)
            print("PARSED")
        except DefusedXmlException as e:
            print("refused:", type(e).__name__)
try:
    ET.parse(${JSON.stringify(xml(bomb))})
    print("PARSED")
except DefusedXmlException as e:
    print("refused:", type(e).__name__)
`)
    expect(r.stderr).toBe('')
    expect(r.stdout.trim().split('\n')).toEqual(Array(5).fill('refused: EntitiesForbidden'))
  })
  it('broken XML raises the errors the scripts already catch', () => {
    const r = withStandIn('word', `
from xml.parsers.expat import ExpatError
try:
    defusedxml.minidom.parseString("<a><b></a>")
except ExpatError:
    print("ExpatError")
try:
    ET.parse(${JSON.stringify(xml('<a><b></a>'))})
except ET.ParseError:
    print("ParseError")
`)
    expect(r.stderr).toBe('')
    expect(r.stdout.trim().split('\n')).toEqual(['ExpatError', 'ParseError'])
  })
  /** A scratch XML file with this text. */
  function xml(text: string): string {
    const file = join(dir, `x-${Math.abs(hash(text))}.xml`)
    if (!existsSync(file)) writeFileSync(file, text)
    return file
  }
  const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)
})
