import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ComputerHelper } from './helper'

// Deliberate allowlist at the disk boundary, even for a newer helper. Never
// save a raw reply, a window title, an error message or a bundle path.
export async function writeCensus(helper: ComputerHelper, dataDir: string) {
  const result = await helper.call<{ apps: Record<string, unknown>[]; scanMs: number; indexMs: number; accessibility: boolean }>('census', {}, 180_000)
  const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 0
  const apps = result.apps.map(row => ({
    name: typeof row.name === 'string' ? row.name.split('/').pop() : '',
    found: row.found === true,
    source: ['list', 'windows', 'executable'].includes(String(row.source)) ? String(row.source) : 'none',
    windows: number(row.windows), refused: row.refused === true,
    webAreas: number(row.webAreas), emptyWebAreas: number(row.emptyWebAreas),
    beforeText: row.beforeText === true, beforeControls: number(row.beforeControls),
    afterText: row.afterText === true, afterControls: number(row.afterControls),
    textMode: row.textMode === true, truncated: row.truncated === true,
    lookupMs: number(row.lookupMs), windowsMs: number(row.windowsMs),
    readMs: number(row.readMs), askMs: number(row.askMs), fillMs: number(row.fillMs)
  }))
  const report = { apps, accessibility: result.accessibility === true, scanMs: number(result.scanMs), indexMs: number(result.indexMs) }
  await writeFile(join(dataDir, 'computer-census.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
}
