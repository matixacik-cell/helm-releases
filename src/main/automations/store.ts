/**
 * Where automations live on disk (the app-data folder, never the repo):
 *   automations.json            the automations, run history, wake + dismissed runs
 *   automation-runs/<run>.json  one run's task: the chat seed + every engine event
 *                               (the window builds the task from it, also after a
 *                               run that happened while Helm was closed)
 * Writes are atomic (temp file + rename), so a crash never leaves half a file.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Automation, AutomationRun, RunChatSeed, TimedEvent, WakeTime } from '@shared/automations'

export interface StoredData {
  version: 1
  automations: Automation[]
  /** Newest first. */
  runs: AutomationRun[]
  wake: { enabled: boolean; applied: WakeTime | null }
  /** Runs whose task the user deleted: never shown again. */
  dismissed: string[]
}

export interface Transcript {
  seed: RunChatSeed
  events: TimedEvent[]
}

/** Run history kept per automation (older runs and their transcripts go). */
export const RUNS_PER_AUTOMATION = 30

const EMPTY: StoredData = { version: 1, automations: [], runs: [], wake: { enabled: false, applied: null }, dismissed: [] }

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

export class AutomationStore {
  readonly file: string
  readonly runsDir: string
  data: StoredData

  constructor(readonly dir: string) {
    this.file = join(dir, 'automations.json')
    this.runsDir = join(dir, 'automation-runs')
    this.data = this.load()
  }

  load(): StoredData {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<StoredData>
      return {
        version: 1,
        automations: Array.isArray(raw.automations) ? raw.automations : [],
        runs: Array.isArray(raw.runs) ? raw.runs : [],
        wake: { enabled: raw.wake?.enabled === true, applied: raw.wake?.applied ?? null },
        dismissed: Array.isArray(raw.dismissed) ? raw.dismissed.filter((x): x is string => typeof x === 'string') : []
      }
    } catch {
      return structuredClone(EMPTY)
    }
  }

  save(): void {
    try {
      mkdirSync(this.dir, { recursive: true })
      this.prune()
      writeAtomic(this.file, JSON.stringify(this.data, null, 1))
    } catch (err) {
      process.stderr.write(`helm: could not save automations: ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }

  /** Keep the newest RUNS_PER_AUTOMATION runs of each automation; drop the rest and their transcripts. */
  private prune(): void {
    const count = new Map<string, number>()
    const keep: AutomationRun[] = []
    const known = new Set(this.data.automations.map((a) => a.id))
    for (const r of this.data.runs) {
      const n = (count.get(r.automationId) ?? 0) + 1
      count.set(r.automationId, n)
      // A deleted automation's runs stay while their tasks may still be adopted (bounded the same way).
      if (n <= RUNS_PER_AUTOMATION && (known.has(r.automationId) || n <= 5)) keep.push(r)
      else this.dropTranscript(r.id)
    }
    this.data.runs = keep
    const ids = new Set(keep.map((r) => r.id))
    this.data.dismissed = this.data.dismissed.filter((id) => ids.has(id))
  }

  writeTranscript(runId: string, t: Transcript): void {
    try {
      mkdirSync(this.runsDir, { recursive: true })
      writeAtomic(join(this.runsDir, `${safe(runId)}.json`), JSON.stringify(t))
    } catch (err) {
      process.stderr.write(`helm: could not save an automation run: ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }

  readTranscript(runId: string): Transcript | null {
    try {
      const t = JSON.parse(readFileSync(join(this.runsDir, `${safe(runId)}.json`), 'utf8')) as Transcript
      return t && t.seed && Array.isArray(t.events) ? t : null
    } catch {
      return null
    }
  }

  dropTranscript(runId: string): void {
    rmSync(join(this.runsDir, `${safe(runId)}.json`), { force: true })
  }

  /** Transcript files whose run is gone (a crash between writes). */
  sweepTranscripts(): void {
    if (!existsSync(this.runsDir)) return
    const ids = new Set(this.data.runs.map((r) => safe(r.id)))
    for (const f of readdirSync(this.runsDir)) {
      if (f.endsWith('.json') && !ids.has(f.slice(0, -5))) rmSync(join(this.runsDir, f), { force: true })
      if (f.endsWith('.tmp')) rmSync(join(this.runsDir, f), { force: true })
    }
  }
}

const safe = (id: string) => id.replace(/[^a-z0-9_-]/gi, '')
