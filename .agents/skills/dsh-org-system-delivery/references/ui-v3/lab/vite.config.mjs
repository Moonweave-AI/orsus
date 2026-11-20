// Design lab: renders real ui-primitives source with proposed v3 theme and CSS-module overrides.
import { resolve, dirname, basename } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
// The lab lives at .agents/skills/dsh-org-system-delivery/references/ui-v3/lab; the repository root is six levels up.
const REPO = process.env.CANTILUNE_REPO || resolve(here, '../../../../../..')
const WEB_NM = resolve(REPO, 'apps/web/node_modules')
const { default: react } = await import(pathToFileURL(resolve(WEB_NM, '@vitejs/plugin-react/dist/index.js')).href)
const PRIM = resolve(REPO, 'packages/client/ui-primitives/src')
const OVR = resolve(here, 'src/primitives-next')
/** Redirect a primitive's Foo.module.css to src/primitives-next/Foo.module.css when a proposal exists. */
function primitiveCssOverride() {
  return {
    name: 'lab-primitive-css-override', enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer || !source.endsWith('.module.css') || !importer.startsWith(PRIM)) return null
      const cand = resolve(OVR, basename(source))
      return existsSync(cand) ? cand : null
    },
  }
}
export default {
  root: here,
  base: './',
  plugins: [primitiveCssOverride(), react()],
  resolve: {
    alias: {
      '@prim': PRIM,
      '@theme': resolve(REPO, 'packages/client/ui-theme/src/styles'),
      react: resolve(WEB_NM, 'react'),
      'react-dom': resolve(WEB_NM, 'react-dom'),
    },
    dedupe: ['react', 'react-dom'],
  },
  server: { port: 8820, fs: { allow: [here, REPO] } },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
}
