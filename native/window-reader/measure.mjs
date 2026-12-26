import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const local = path => fileURLToPath(new URL(path, import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'reader-check-'))
const tool = local('../../.cache/window-reader/helm-read-window')
try {
  const fixtures = join(scratch, 'fixtures')
  execFileSync('xcrun', ['swiftc', '-module-cache-path', local('../../.cache/window-reader/modules'), local('fixtures.swift'), '-o', fixtures])
  execFileSync(fixtures, [scratch])
  for (const mode of ['fast', 'accurate']) {
    const child = spawn(tool, ['--' + mode], { stdio: ['pipe', 'pipe', 'ignore'] })
    const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    for (const name of ['light', 'dark', 'small', 'retina']) {
      const file = join(scratch, name)
      const labels = JSON.parse(readFileSync(file + '.json', 'utf8'))
      const times = []
      let missed
      for (let i = 0; i < 6; i++) {
        const start = performance.now()
        child.stdin.write(JSON.stringify(file + '.jpg') + '\n')
        const { lines } = JSON.parse((await output.next()).value)
        times.push(Math.round(performance.now() - start))
        missed = labels.filter(label => !lines.some(line => line.text === label.text &&
          Math.abs(line.x + line.w / 2 - label.x) < 10 && Math.abs(line.y + line.h / 2 - label.y) < 10))
      }
      console.log(mode, name, 'first', times[0], 'median', times.slice(1).sort((a,b) => a-b)[2],
        'matched', labels.length - missed.length, '/', labels.length, 'misses', missed.map(l => l.text).join(', '))
      if (mode === 'accurate' && missed.length > labels.length / 2) process.exitCode = 1
    }
    child.stdin.end()
  }
} finally { rmSync(scratch, { recursive: true, force: true }) }
