/** Build the official Prelude SDK in its own entry, retaining its Worker and package notices. */
import { createRequire } from 'node:module'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Plugin, Rollup } from 'vite'

/** Keep the authorization SDK worker published while isolating the optional preview workers. */
export const webWorkerOutput: Rollup.OutputOptions = {
  entryFileNames(chunk) {
    const entry = chunk.facadeModuleId?.replaceAll('\\', '/').split('?')[0]
    return entry?.endsWith('/node_modules/@prelude.so/js-sdk/dist/inline/core-worker.js')
      ? 'assets/feed-prelude/[name]-[hash].js'
      : 'preview/[name]-[hash].js'
  },
  // The preview worker's SQLite build stays beside it, outside the published package.
  assetFileNames: asset => asset.names.some(name => name.endsWith('.wasm'))
    ? 'preview/[name]-[hash][extname]'
    : 'assets/[name]-[hash][extname]',
}

/**
 * Emit the pinned SDK only for the dedicated authorization document, without importing it into the app entry.
 * @param packageManifest - Frontend package manifest whose installed dependencies own the SDK.
 * @returns Vite build plugin; missing or mismatched dependencies fail the build.
 */
export function preludeAssets(packageManifest: URL): Plugin {
  return {
    name: 'orsus-prelude-assets',
    async buildStart() {
      const frontend = createRequire(packageManifest)
      const signals = frontend.resolve('@prelude.so/js-sdk/signals')
      const sdkRoot = join(dirname(signals), '../..')
      const sdk = createRequire(join(sdkRoot, 'package.json'))
      const coreRoot = dirname(dirname(sdk.resolve('@prelude.so/core')))
      const lockRoot = dirname(sdk.resolve('browser-tabs-lock'))
      const lock = createRequire(join(lockRoot, 'package.json'))
      const lodashRoot = dirname(lock.resolve('lodash'))
      for (const [name, version, root] of [
        ['js-sdk', '0.14.0', sdkRoot], ['core', '0.2.1', coreRoot], ['browser-tabs-lock', '1.3.0', lockRoot],
        ['lodash', undefined, lodashRoot],
      ] as const) {
        const manifest = await readFile(join(root, 'package.json'), 'utf8')
        const metadata: { version?: string } = JSON.parse(manifest)
        if (version !== undefined && metadata.version !== version) throw new Error(`Prelude asset dependency version mismatch: ${name}`)
        this.emitFile({ type: 'asset', fileName: `assets/feed-prelude/notices/${name}/package.json`, source: manifest })
        for (const file of await readdir(root)) {
          if (!/^(?:readme|licen[cs]e|copying|notice)(?:\.|$)/i.test(file)) continue
          this.emitFile({ type: 'asset', fileName: `assets/feed-prelude/notices/${name}/${file}`,
            source: await readFile(join(root, file)) })
        }
      }
      this.emitFile({ type: 'asset', fileName: 'assets/feed-prelude/notices/declared-package-license.txt',
        source: await readFile(new URL('./third-party-licenses/prelude-declared-Apache-2.0.txt', import.meta.url)) })
      this.emitFile({ type: 'chunk', id: signals, fileName: 'assets/feed-prelude/signals.js', preserveSignature: 'strict' })
    },
  }
}
