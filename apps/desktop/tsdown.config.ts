import { defineConfig } from 'tsdown'
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { repositoryClientBuildEnvironment, resolveClientBuildEnvironment } from '../../scripts/client-build-environment.ts'
import { packagedImportsPlugin } from './scripts/desktop-bundle-imports.mjs'

// This config runs after the workspace tsdown pass, not inside it: the main bundle inlines
// workspace devDependencies from their lib/ output, which the concurrent workspace pass does
// not order ahead of this package (root package.json build:lib:host).
const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  dependencies: Record<string, string>
}
/** electron-builder ships the manifest `dependencies` next to the main bundle; Electron provides `electron` and Node. */
const mainProcessImports = { packages: new Set(['electron', ...Object.keys(manifest.dependencies)]), nodeBuiltins: true }
/**
 * The `require` polyfill of a sandboxed preload resolves only these modules
 * (Electron: Process Sandboxing, "Preload scripts").
 */
const preloadImports = { packages: new Set(['electron', 'events', 'timers', 'url']), nodeBuiltins: false }

const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url))

/** Use the client environment this build already received, otherwise the repository's own version and commit. */
const clientEnvironment = resolveClientBuildEnvironment(process.env.ORSUS_CLIENT_VERSION === undefined
  ? repositoryClientBuildEnvironment(REPOSITORY_ROOT, process.env)
  : process.env)
const clientVersion = clientEnvironment.ORSUS_CLIENT_VERSION
if (clientVersion === undefined) throw new Error('desktop build: the client environment carries no ORSUS_CLIENT_VERSION')

/** Inline the one public build value the Node entry reads; every other variable stays a runtime lookup. */
const clientVersionDefine = { 'process.env.ORSUS_CLIENT_VERSION': JSON.stringify(clientVersion) }

// electron-builder selects the main and worker bundles by filename.
const nodeEntryBundle = {
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
  codeSplitting: false,
} as const

export default defineConfig([
  {
    entry: ['lib/types/command-manager-entry.js'],
    plugins: [packagedImportsPlugin({ packages: new Set(), nodeBuiltins: true })],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    codeSplitting: false,
    deps: { alwaysBundle: ['@moonweaveai/orsus-atomic-write'] },
  },
  {
    ...nodeEntryBundle,
    entry: ['lib/types/main.js'],
    plugins: [packagedImportsPlugin(mainProcessImports)],
    define: clientVersionDefine,
    onSuccess: async () => {
      await build({
        configFile: false,
        plugins: [{
          name: 'desktop-brand-font',
          async generateBundle() {
            for (const name of ['brand-font.css', 'orsus-display-400.woff2', 'orsus-display-500.woff2', 'orsus-display-600.woff2', 'montserrat-regular.woff2', 'montserrat-light.woff2', 'montserrat-medium.woff2', 'Montserrat-OFL.txt']) {
              this.emitFile({
                type: 'asset',
                fileName: name,
                source: await readFile(new URL(`../../packages/client/ui-theme/src/styles/${name}`, import.meta.url)),
              })
            }
          },
        }],
        root: fileURLToPath(new URL('.', import.meta.url)),
        esbuild: { jsx: 'automatic' },
        define: { 'process.env.NODE_ENV': JSON.stringify('production') },
        build: {
          outDir: 'lib/welcome',
          emptyOutDir: true,
          lib: {
            entry: 'src/client/welcome.tsx',
            formats: ['iife'],
            name: 'DesktopWelcome',
            fileName: () => 'welcome.js',
            cssFileName: 'welcome',
          },
        },
      })
      const screenBarEntry = resolve(REPOSITORY_ROOT, 'packages/experimental/client-ui-screen-bar/src/client/bar-entry.tsx')
      if (existsSync(screenBarEntry)) {
        const themeStylesDir = resolve(REPOSITORY_ROOT, 'packages/client/ui-theme/src/styles')
        const virtualEntryId = resolve(fileURLToPath(new URL('.', import.meta.url)), '__orsus_screen_bar_entry__.tsx')
        const screenBarSource = [
          `import ${JSON.stringify(resolve(themeStylesDir, 'tokens.css'))}`,
          `import ${JSON.stringify(resolve(themeStylesDir, 'base.css'))}`,
          `import ${JSON.stringify(resolve(themeStylesDir, 'design-platform.css'))}`,
          `import { mountScreenBarApp } from ${JSON.stringify(screenBarEntry)}`,
          "const palette = window.matchMedia('(prefers-color-scheme: dark)')",
          "const syncPalette = () => { document.body.toggleAttribute('data-ds-dark-theme', palette.matches) }",
          'syncPalette()',
          "palette.addEventListener('change', syncPalette)",
          "const container = document.getElementById('root')",
          "if (container === null) throw new Error('desktop screen-bar: missing React root')",
          'const unmount = mountScreenBarApp(container)',
          "window.addEventListener('pagehide', () => {",
          "  palette.removeEventListener('change', syncPalette)",
          '  unmount()',
          '}, { once: true })',
        ].join('\n')
        await build({
          configFile: false,
          plugins: [{
            name: 'desktop-screen-bar-entry',
            enforce: 'pre',
            resolveId(id) {
              return id === virtualEntryId ? virtualEntryId : undefined
            },
            load(id) {
              return id === virtualEntryId ? screenBarSource : undefined
            },
          }],
          root: fileURLToPath(new URL('.', import.meta.url)),
          esbuild: { jsx: 'automatic' },
          define: { 'process.env.NODE_ENV': JSON.stringify('production') },
          build: {
            outDir: 'lib/screen-bar',
            emptyOutDir: true,
            lib: {
              entry: virtualEntryId,
              formats: ['iife'],
              name: 'DesktopScreenBar',
              fileName: () => 'bar.js',
              cssFileName: 'bar',
            },
          },
        })
        await writeFile(
          new URL('./lib/screen-bar/index.html', import.meta.url),
          `<!doctype html>
<html lang="en" style="background:transparent">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Orsus Screen Bar</title>
<link rel="stylesheet" href="./bar.css">
<script src="./bar.js" defer></script>
</head>
<body style="margin:0;padding:0;background:transparent;overflow:hidden">
<div id="root"></div>
</body>
</html>
`,
          'utf8',
        )
      }
    },
    deps: { neverBundle: ['electron'] },
  },
  {
    ...nodeEntryBundle,
    entry: ['lib/types/feed-worker.js'],
    plugins: [packagedImportsPlugin(mainProcessImports)],
  },
  ...([
    'preload-app',
    'preload-welcome',
    'preload-platform-account',
    'preload-mandatory',
    'preload-update-dialog',
    'screen-bar-preload',
    'screen-overlay-preload',
  ] as const).map(name => ({
    // Sandboxed Electron preloads run as CommonJS even though the application package is ESM.
    entry: { [name]: `lib/types/${name}.js` },
    plugins: [packagedImportsPlugin(preloadImports)],
    ...(name === 'preload-welcome' ? { define: clientVersionDefine } : {}),
    outDir: 'lib',
    format: 'cjs' as const,
    codeSplitting: false,
    platform: 'node' as const,
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    deps: { neverBundle: ['electron'] },
  })),
])
