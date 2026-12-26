#!/usr/bin/env node
/**
 * Builds native/helm-tools for this computer (npm run native:build). The app works without it:
 * a package holds the binary only when it was built first (scripts/after-pack.cjs).
 */
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'native', 'helm-tools')
// Compiled-in source paths would carry this computer's home folder, which the release check refuses.
// A target.cfg setting adds to .cargo/config.toml's flags (RUSTFLAGS would replace them).
const remap = `--remap-path-prefix=${homedir()}=/build`
const r = spawnSync('cargo', ['build', '--release', '--config', `target.'cfg(all())'.rustflags=[${JSON.stringify(remap)}]`], { cwd, stdio: 'inherit' })
if (r.error) {
  process.stderr.write(`Could not run cargo (${r.error.message}). Install Rust from https://rustup.rs and try again.\n`)
  process.exit(1)
}
process.exit(r.status ?? 1)
