export interface DocumentTool {
  nodePath: string
  script: string
}

const shellQuote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'"
const powershellQuote = (path: string) => "'" + path.replaceAll("'", "''") + "'"

export function documentNote(tool: DocumentTool, windows = process.platform === 'win32'): string {
  const args = [tool.nodePath, tool.script]
  const shell = `ELECTRON_RUN_AS_NODE=1 ${args.map((path) => shellQuote(windows ? path.replaceAll('\\', '/') : path)).join(' ')}`
  const commands = windows
    ? `Run the bundled writer with PowerShell: \x60$env:ELECTRON_RUN_AS_NODE='1'; & ${args.map(powershellQuote).join(' ')} --help\x60 (Git Bash: \x60${shell} --help\x60).`
    : `Run the bundled writer with \x60${shell} --help\x60.`
  return [
    'When asked for a file, spreadsheet or document, create the real file in the working folder and mention its relative path. For an Excel file, make .xlsx and use .csv only if XLSX creation fails. Do not paste the whole table in chat.',
    'For .xlsx, .docx or .pdf use Tinihero’s create_document tool if available, or its bundled writer. It needs no Office app, Python package or download.',
    commands
  ].join(' ')
}
