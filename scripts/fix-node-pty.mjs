#!/usr/bin/env node
/**
 * postinstall: node-pty 1.1.0's Mac prebuild ships `spawn-helper` without the run bit,
 * so no terminal can start ("posix_spawnp failed"). Make it executable. Harmless elsewhere.
 */
import { chmodSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.cwd(), 'node_modules', 'node-pty', 'prebuilds')
if (existsSync(dir)) {
  for (const d of readdirSync(dir)) {
    const helper = join(dir, d, 'spawn-helper')
    if (existsSync(helper)) chmodSync(helper, 0o755)
  }
}
