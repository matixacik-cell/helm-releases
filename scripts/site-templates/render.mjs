#!/usr/bin/env node
/**
 * Renders the "New site" gallery covers: every scripts/site-templates/pages/<id>.html
 * -> src/renderer/src/features/sites/thumbs/<id>.webp (+ <id>-full.webp), hidden and muted.
 * Usage: node scripts/site-templates/render.mjs [id ...]
 * Only the images ship (Vite bundles them); this script and the pages never go into app.asar.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const out = join(root, 'src', 'renderer', 'src', 'features', 'sites', 'thumbs')
mkdirSync(out, { recursive: true })
const electron = createRequire(import.meta.url)('electron')
const r = spawnSync(electron, [join(here, 'render-main.cjs'), '--', join(here, 'pages'), out, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0' }
})
process.exit(r.status ?? 1)
