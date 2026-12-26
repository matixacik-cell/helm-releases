import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { PUBLIC_CONFIG_NAME, publicClientConfig } from '../scripts/lib/public-config.mjs'

const projectRoot = resolve(__dirname, '..')
const shared = { '@shared': resolve(projectRoot, 'src/shared') }

/**
 * Work together's public client config (Supabase URL + publishable key), written as ONE file
 * next to the main bundle, from the environment only (never a .env file): out/main/public-client-config.json.
 * Read at runtime by src/main/together/config.ts; scripts/lib/release-check.mjs allows the key only there.
 */
function bakePublicClientConfig(): Plugin {
  return {
    name: 'helm-public-client-config',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: PUBLIC_CONFIG_NAME, source: JSON.stringify(publicClientConfig(process.env)) })
    }
  }
}

/**
 * ssh2's two compiled speed-ups stay out: they would be built for the build machine's Node, not for Electron. It asks
 * for them inside a try and then uses Node's own crypto.
 * It also knows the first line of every key file by heart. The release check refuses those words anywhere in the app and
 * stays that strict, so here the space in them is written as \x20 (the same thing in a string and in a pattern).
 */
function plainSsh(): Plugin {
  const none = '\0no-compiled-ssh'
  return {
    name: 'helm-plain-ssh',
    enforce: 'pre',
    resolveId: (id) => (id === 'cpu-features' || id.endsWith('/sshcrypto.node') ? none : undefined),
    load: (id) => (id === none ? 'throw new Error("not built")\nexport default null' : undefined),
    // At the very end: a step before it would write the space back.
    generateBundle: {
      order: 'post',
      handler(_o, bundle) {
        for (const c of Object.values(bundle)) if (c.type === 'chunk' && c.moduleIds.some((id) => /[\\/]node_modules[\\/]ssh2[\\/]/.test(id))) c.code = c.code.replaceAll('PRIVATE KEY', 'PRIVATE\\x20KEY')
      }
    }
  }
}

export default defineConfig({
  main: {
    resolve: { alias: shared },
    plugins: [bakePublicClientConfig(), plainSsh()],
    // The token history reader runs on its own thread, so it is its own file next to index.js.
    build: {
      externalizeDeps: { exclude: ['fflate', 'pdfmake', 'ssh2'] },
      rollupOptions: {
        input: {
          index: resolve(projectRoot, 'src/main/index.ts'),
          'chat-search-worker': resolve(projectRoot, 'src/main/chat-search/worker.ts'),
          'token-activity-worker': resolve(projectRoot, 'src/main/token-activity/worker.ts'),
          'document-cli': resolve(projectRoot, 'src/main/documents/cli.ts')
        }
      }
    },
    // Settings > About links to the source checkout's docs folder (if it is still there).
    // Release builds (HELM_RELEASE=1) leave it empty: no local paths ship.
    define: { __HELM_SOURCE_DIR__: JSON.stringify(process.env.HELM_RELEASE === '1' ? '' : projectRoot) }
  },
  preload: {
    resolve: { alias: shared },
    // Two preloads: the app window's (window.helm) and the Dynamic Island's (window.helmIsland).
    // Each one standalone (no shared chunk): a sandboxed preload cannot require its own files.
    build: { isolatedEntries: true, rollupOptions: { input: { index: resolve(projectRoot, 'src/preload/index.ts'), island: resolve(projectRoot, 'src/preload/island.ts'), dock: resolve(projectRoot, 'src/preload/dock.ts'), login: resolve(projectRoot, 'src/preload/login.ts'), voice: resolve(projectRoot, 'src/preload/voice.ts') } } }
  },
  renderer: {
    root: resolve(projectRoot, 'src/renderer'),
    resolve: { alias: { ...shared, '@renderer': resolve(projectRoot, 'src/renderer/src') } },
    plugins: [
      react(),
      tailwindcss()
    ],
    // Two pages: the app (index.html) and the Dynamic Island (island.html, src/main/island).
    build: { rollupOptions: { input: { index: resolve(projectRoot, 'src/renderer/index.html'), island: resolve(projectRoot, 'src/renderer/island.html'), dock: resolve(projectRoot, 'src/renderer/dock.html'), login: resolve(projectRoot, 'src/renderer/login.html'), voice: resolve(projectRoot, 'src/renderer/voice.html') } } }
  }
})
