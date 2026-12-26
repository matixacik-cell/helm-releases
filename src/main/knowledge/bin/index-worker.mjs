// @ts-check
/**
 * The knowledge index's writer, on its own thread: the big "extract, chunk, replace in SQLite" step of an
 * import never runs on Electron's main thread. A file goes straight from helm-tools into the database here,
 * so its text never passes through the main process at all. The search index is WAL, so searches keep
 * working from the main thread's connection while this one writes.
 */
import { spawn } from 'node:child_process'
import { parentPort, workerData } from 'node:worker_threads'

const sqlite = /** @type {typeof import('node:sqlite')} */ (process.getBuiltinModule('node:sqlite'))

/** Open only while a job runs: an idle writer holds no file, so a knowledge folder can always be deleted. */
function open() {
  const db = new sqlite.DatabaseSync(workerData.file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 30000;')
  return db
}

const WAIT_MS = 300_000

/** One source's rows, in one transaction. `begin` opens it; `add` takes a chunk; `commit` or `rollback` ends it. */
function replacing(db, { base, source, title, stamp }) {
  db.exec('BEGIN')
  const { id } = /** @type {{ id: number | bigint }} */ (
    db.prepare('INSERT INTO sources (base, source, stamp) VALUES (?, ?, ?) ON CONFLICT (base, source) DO UPDATE SET stamp = excluded.stamp RETURNING id').get(base, source, stamp)
  )
  db.prepare('DELETE FROM chunks WHERE rowid IN (SELECT chunk_rowid FROM chunk_rows WHERE source_id = ?)').run(id)
  db.prepare('DELETE FROM chunk_rows WHERE source_id = ?').run(id)
  const ins = db.prepare('INSERT INTO chunks (title, heading, body, base, source, line) VALUES (?, ?, ?, ?, ?, ?)')
  const map = db.prepare('INSERT INTO chunk_rows (chunk_rowid, source_id) VALUES (?, ?)')
  let count = 0
  return {
    add(c) {
      map.run(ins.run(title, c.heading, c.text, base, source, c.line).lastInsertRowid, id)
      count++
    },
    count: () => count,
    commit: () => db.exec('COMMIT'),
    rollback: () => db.exec('ROLLBACK')
  }
}

function replaceChunks(db, job) {
  const tx = replacing(db, job)
  try {
    for (const c of job.chunks) tx.add(c)
    tx.commit()
    return { ok: true, count: tx.count() }
  } catch (err) {
    tx.rollback()
    return { ok: false, error: String(err) }
  }
}

/** helm-tools prints one chunk per line and a last line that says it finished. */
function replaceFromTool(db, job) {
  return new Promise((resolve) => {
    let tx
    try {
      tx = replacing(db, job)
    } catch (err) {
      resolve({ ok: false, error: String(err) })
      return
    }
    let child
    let settled = false
    let hasText = null
    let held = ''
    const finish = (ok, error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        if (ok && hasText !== null) {
          tx.commit()
          resolve({ ok: true, count: tx.count(), hasText })
        } else {
          tx.rollback()
          resolve({ ok: false, error: error ?? 'the tool did not finish' })
        }
      } catch (err) {
        resolve({ ok: false, error: String(err) })
      }
    }
    const timer = setTimeout(() => {
      child?.kill()
      finish(false, 'timed out')
    }, WAIT_MS)
    try {
      child = spawn(job.exe, job.args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch (err) {
      finish(false, String(err))
      return
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text) => {
      if (settled) return
      held += text
      let from = 0
      try {
        for (let nl = held.indexOf('\n', from); nl !== -1; nl = held.indexOf('\n', from)) {
          const line = held.slice(from, nl)
          from = nl + 1
          if (!line) continue
          const row = JSON.parse(line)
          if (row.done) hasText = !!row.hasText
          else tx.add(row)
        }
      } catch (err) {
        child.kill()
        finish(false, String(err))
        return
      }
      held = held.slice(from)
    })
    child.on('error', (err) => finish(false, String(err)))
    child.on('close', (code) => finish(code === 0, `exit ${code}`))
  })
}

parentPort?.on('message', async (job) => {
  let answer
  try {
    const db = open()
    try {
      answer = job.chunks ? replaceChunks(db, job) : await replaceFromTool(db, job)
    } finally {
      db.close()
    }
  } catch (err) {
    answer = { ok: false, error: String(err) }
  }
  parentPort?.postMessage({ id: job.id, ...answer })
})
