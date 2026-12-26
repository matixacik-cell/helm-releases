/**
 * The dot runner (src/runner/main.ts): Helm's dots without a window, as ONE Node file,
 * out/runner/dots-runner.mjs. Everything is bundled in (Helm's main and the window's pure state
 * code); only Node's own modules stay outside. scripts/dots-vm/pack.mjs adds the tool scripts.
 */
import { builtinModules } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

const nodeBuiltins = [...builtinModules, ...builtinModules.map((m) => `node:${m}`)]

export default defineConfig({
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)),
      '@renderer': fileURLToPath(new URL('../src/renderer/src', import.meta.url))
    }
  },
  build: {
    ssr: fileURLToPath(new URL('../src/runner/main.ts', import.meta.url)),
    outDir: 'out/runner',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: true,
    rollupOptions: {
      external: nodeBuiltins,
      output: { format: 'es', entryFileNames: 'dots-runner.mjs', codeSplitting: false }
    }
  },
  ssr: { noExternal: true, target: 'node' },
  define: { __HELM_SOURCE_DIR__: JSON.stringify('') }
})
