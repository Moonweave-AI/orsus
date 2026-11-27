/** Dedicated SDK entries retain their Worker, dependency closure and original notices. */
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { Module } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build, loadConfigFromFile } from 'vite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { preludeAssets } from '../prelude-assets.ts'

async function fixture(version = '0.14.0') {
  const temporary = await mkdtemp(join(tmpdir(), 'prelude-assets-'))
  onTestFinished(() => rm(temporary, { recursive: true, force: true }))
  const root = await realpath(temporary)
  await writeFile(join(root, 'package.json'), '{"type":"module"}')
  await writeFile(join(root, 'index.html'), '<!doctype html><html><head></head><body>Application</body></html>')
  const sdk = join(root, 'node_modules/@prelude.so/js-sdk')
  const core = join(root, 'node_modules/@prelude.so/core')
  const lock = join(root, 'node_modules/browser-tabs-lock')
  const lodash = join(root, 'node_modules/lodash')
  await Promise.all([sdk, core, lock, lodash].map(path => mkdir(path, { recursive: true })))
  await mkdir(join(sdk, 'dist/inline'), { recursive: true })
  await mkdir(join(core, 'dist'))
  await writeFile(join(sdk, 'package.json'), JSON.stringify({ name: '@prelude.so/js-sdk', version, type: 'module',
    exports: { './signals': './dist/inline/signals.js' }, license: 'Apache-2.0' }))
  await writeFile(join(sdk, 'README.md'), 'Upstream SDK instructions\n')
  await writeFile(join(sdk, 'NOTICE'), 'Upstream SDK notice\n')
  await writeFile(join(sdk, 'dist/inline/signals.js'), 'import lock from "browser-tabs-lock"; export const marker = lock; '
    + 'export function spawn() { return new Worker(new URL("./core-worker.js", import.meta.url), {type:"module"}) }')
  await writeFile(join(sdk, 'dist/inline/core-worker.js'), 'self.onmessage = () => self.postMessage("ready")')
  await writeFile(join(core, 'package.json'), '{"name":"@prelude.so/core","version":"0.2.1","main":"dist/index.js"}')
  await writeFile(join(core, 'dist/index.js'), 'export const init = true')
  await writeFile(join(core, 'README.md'), 'Upstream core instructions\n')
  await writeFile(join(lock, 'package.json'), '{"name":"browser-tabs-lock","version":"1.3.0","main":"index.js"}')
  await writeFile(join(lock, 'index.js'), 'module.exports = 42')
  await writeFile(join(lock, 'LICENSE'), 'Upstream lock license\n')
  await writeFile(join(lodash, 'package.json'), '{"name":"lodash","version":"4.18.1","main":"index.js"}')
  await writeFile(join(lodash, 'index.js'), 'module.exports = {}')
  await writeFile(join(lodash, 'LICENSE'), 'Upstream lodash license\n')
  return { root, sdk, plugin: preludeAssets(pathToFileURL(join(root, 'package.json'))) }
}

/** pnpm's command shims point NODE_PATH at the workspace's hoisted packages, which would satisfy a removed fixture dependency. */
function isolateFromNodePath(): void {
  const initPaths: unknown = Reflect.get(Module, '_initPaths')
  if (typeof initPaths !== 'function') throw new Error('Node no longer exposes its global module path reset')
  const reset = (): void => { Reflect.apply(initPaths, Module, []) }
  onTestFinished(() => {
    vi.unstubAllEnvs()
    reset()
  })
  vi.stubEnv('NODE_PATH', undefined)
  reset()
}

it('publishes the SDK worker with the production output configuration while excluding preview workers', async () => {
  const { root, plugin } = await fixture()
  const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' },
    fileURLToPath(new URL('../vite.config.ts', import.meta.url)), undefined, 'silent', undefined, 'runner')
  if (!loaded?.config.worker) throw new Error('Missing production worker output configuration')
  const manifest: unknown = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  if (typeof manifest !== 'object' || manifest === null || !('files' in manifest) || !Array.isArray(manifest.files)) {
    throw new Error('Missing published frontend file list')
  }
  expect(manifest.files).toContain('dist')
  expect(manifest.files).toContain('!dist/preview')
  await writeFile(join(root, 'index.html'), '<!doctype html><html><body><script type="module" src="./preview-entry.js"></script></body></html>')
  await writeFile(join(root, 'preview-entry.js'), 'new Worker(new URL("./preview-worker.js", import.meta.url), {type:"module"})')
  await writeFile(join(root, 'preview-worker.js'), 'self.onmessage = () => self.postMessage("preview")')
  await build({ root, configFile: false, logLevel: 'silent', base: './', plugins: [plugin],
    worker: loaded.config.worker, build: { outDir: join(root, 'dist') } })
  const files = await readdir(join(root, 'dist/assets/feed-prelude'))
  const worker = files.find(file => /^core-worker-.*\.js$/.test(file))
  if (!worker) throw new Error('Missing published SDK worker')
  expect((await readdir(join(root, 'dist/preview'))).some(file => /^preview-worker-.*\.js$/.test(file))).toBe(true)
  const sdk = await readFile(join(root, 'dist/assets/feed-prelude/signals.js'), 'utf8')
  expect(sdk).toContain(worker)
  expect(sdk).not.toContain('preview/')
  const workerReference = sdk.match(/["']([^"']*core-worker-[^"']+\.js)["']/)?.[1]
  if (!workerReference) throw new Error('Missing SDK worker URL')
  const publishedPath = new URL(workerReference, 'https://packaged.invalid/assets/feed-prelude/signals.js').pathname
  expect(publishedPath).toBe(`/assets/feed-prelude/${worker}`)
  expect(await readFile(join(root, 'dist', publishedPath.slice(1)), 'utf8')).toContain('ready')
  expect(sdk).not.toContain('browser-tabs-lock')
  expect(sdk).toContain('42')
  const html = await readFile(join(root, 'dist/index.html'), 'utf8')
  expect(html).not.toContain('signals.js')
  expect(await readFile(join(root, 'dist/assets/feed-prelude/notices/js-sdk/NOTICE'), 'utf8')).toBe('Upstream SDK notice\n')
  expect(await readFile(join(root, 'dist/assets/feed-prelude/notices/core/README.md'), 'utf8')).toBe('Upstream core instructions\n')
  expect(await readFile(join(root, 'dist/assets/feed-prelude/notices/browser-tabs-lock/LICENSE'), 'utf8')).toBe('Upstream lock license\n')
  expect(await readFile(join(root, 'dist/assets/feed-prelude/notices/lodash/LICENSE'), 'utf8')).toBe('Upstream lodash license\n')
  expect(await readFile(join(root, 'dist/assets/feed-prelude/notices/declared-package-license.txt'), 'utf8'))
    .toContain('not an upstream package file')
})

it('fails a build when the installed SDK differs from the pinned asset version', async () => {
  const { root, plugin } = await fixture('0.13.0')
  await expect(build({ root, configFile: false, logLevel: 'silent', plugins: [plugin] }))
    .rejects.toThrow('Prelude asset dependency version mismatch: js-sdk')
})

it('fails a build when the worker-owning SDK dependency is missing', async () => {
  isolateFromNodePath()
  const { root, sdk, plugin } = await fixture()
  await rm(sdk, { recursive: true, force: true })
  await expect(build({ root, configFile: false, logLevel: 'silent', plugins: [plugin] }))
    .rejects.toThrow('@prelude.so/js-sdk/signals')
})
