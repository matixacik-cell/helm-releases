import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

if (process.platform === 'darwin') {
  const local = name => fileURLToPath(new URL(name, import.meta.url))
  const output = local('../../.cache/window-reader/')
  mkdirSync(output, { recursive: true })
  execFileSync('xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macosx14.0',
    '-module-cache-path', output + 'modules', local('main.swift'), '-o', output + 'helm-read-window'], { stdio: 'inherit' })
}
