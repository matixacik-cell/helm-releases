#!/usr/bin/env node
/**
 * The dot runner as a folder the dots computer runs: out/dots-vm/app/
 *
 *   dots-runner.mjs (+ .map)       npm run build:runner
 *   src/main/<tool>/bin/           the scripts Helm hands the AIs (propose_setup, helm-plan, the guard hook...)
 *   build/pi/                      Helm's own small copy of Pi (scripts/stage-pi.mjs), pure JS
 *   helm-dots                      the command (`helm-dots pair`, `helm-dots status`...)
 *   VERSION                        the commit it was built from
 *
 *   setup.sh                       installs the rest there (the app runs it itself, docs/HANDOFF-hero-computer.md)
 *
 *   node scripts/dots-vm/pack.mjs [--no-build] [--archive=<file>]
 * --archive also writes it all as one .tgz: scripts/after-pack.cjs puts that into the app.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeArchive } from './archive.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = join(root, 'out', 'dots-vm', 'app')
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' })

if (!process.argv.includes('--no-build')) run(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '-c', 'config/vite.runner.config.mts'])
if (!existsSync(join(root, 'build', 'pi', 'dist', 'bundle', 'cli.js'))) run(process.execPath, ['scripts/stage-pi.mjs'])

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync(join(root, 'out', 'runner'), out, { recursive: true })
// Only the tools a dot can use on a Linux computer with no window (no computer use or Studio); the
// browser tools drive each dot's own computer (src/runner/computer/).
for (const tool of ['automations', 'plan', 'shell-guard', 'connectors', 'browser']) {
  cpSync(join(root, 'src', 'main', tool, 'bin'), join(out, 'src', 'main', tool, 'bin'), {
    recursive: true,
    filter: (src) => !/\.(test\.ts|cmd)$/.test(src)
  })
}
cpSync(join(root, 'build', 'pi'), join(out, 'build', 'pi'), { recursive: true })
cpSync(join(root, 'scripts', 'dots-vm', 'setup.sh'), join(out, 'setup.sh'))
writeFileSync(join(out, 'package.json'), JSON.stringify({ name: 'helm-dots', private: true, type: 'module' }, null, 2))
writeFileSync(join(out, 'helm-dots'), '#!/bin/sh\n# Tinihero dots on this computer: helm-dots pair | requests | approve <request> | status | clis | install-clis\nexec node "$(dirname "$(readlink -f "$0")")/dots-runner.mjs" "$@"\n')
chmodSync(join(out, 'helm-dots'), 0o755)
let version = 'unknown'
try {
  version = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root }).toString().trim()
} catch {
  // not a checkout
}
writeFileSync(join(out, 'VERSION'), `${version}\n`)
console.log(`packed: ${out} (${version})`)
const archive = process.argv.find((a) => a.startsWith('--archive='))?.slice('--archive='.length)
if (archive) console.log(`archive: ${archive} (${writeArchive(out, archive)} files, ${Math.round(statSync(archive).size / 1024)} kB)`)
