import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { indexBatch, prepareIndex } from './index-db'

const db = new DatabaseSync(workerData)
db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL')
prepareIndex(db)
let active = false
function pump() {
  active = indexBatch(db)
  // SQLite has one writer. Give the app's synchronous saves time to acquire the
  // lock between batches instead of immediately racing their busy-timeout retries.
  if (active) setTimeout(pump, 8)
}
parentPort!.on('message', () => { if (!active) pump() })
pump()
