#!/usr/bin/env node
/**
 * Builds the hidden browser harness into out/browser-harness/ (main + preload as
 * CommonJS for Electron, the panel renderer with React + Tailwind like the app).
 */
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
export const OUT = join(root, 'out', 'browser-harness')

export async function buildHarness() {
  const alias = { '@shared': join(root, 'src/shared') }
  for (const [name, entry] of [
    ['harness-main', 'src/main/browser/e2e/harness-main.ts'],
    ['harness-preload', 'src/main/browser/e2e/harness-preload.ts']
  ]) {
    await build({
      configFile: false,
      logLevel: 'warn',
      root,
      resolve: { alias },
      build: {
        ssr: join(root, entry),
        outDir: OUT,
        emptyOutDir: false,
        minify: false,
        target: 'node22',
        rollupOptions: {
          external: ['electron', /^node:/],
          output: { format: 'cjs', entryFileNames: `${name}.cjs` }
        }
      }
    })
  }
  await build({
    configFile: false,
    logLevel: 'warn',
    root: join(root, 'src/renderer/features/browser/harness'),
    base: './',
    plugins: [react(), tailwindcss()],
    build: { outDir: join(OUT, 'renderer'), emptyOutDir: true, minify: false }
  })
  return OUT
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildHarness()
  console.log(`built ${OUT}`)
}
