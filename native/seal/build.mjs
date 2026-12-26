import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

if (process.platform === 'darwin') {
  const local = name => fileURLToPath(new URL(name, import.meta.url))
  const output = local('../../.cache/seal/')
  mkdirSync(output, { recursive: true })
  execFileSync('xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macosx14.0',
    '-module-cache-path', output + 'modules', local('seal.swift'), '-o', output + 'helm-seal'], { stdio: 'inherit' })
}
