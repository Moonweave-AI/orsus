/**
 * Pins shared client-bundle preset rules: module-edge purity, source-map
 * chaining, and physical watch dependencies hidden behind virtual CSS Modules.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { ClientModuleSystem, type ClientModuleLoaderTarget } from '@moonweaveai/orsus-client-modules/client'
import { build, type Rolldown, type TsdownBundle, type UserConfig } from 'tsdown'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { clientBundle, requestedExternals, staticLinked } from '../packages/client/tsdown.client.ts'

type ResolveId = (source: string) => null | { id: string; external: boolean }

interface CssModulePlugin {
  name: string
  resolveId?: (source: string, importer: string | undefined) => null | string
  load?: (this: { addWatchFile: (id: string) => void }, id: string) => Promise<unknown>
}

interface SourceMapPlugin {
  name: string
  load?: (id: string) => Promise<unknown>
}

interface InputIsolationPlugin {
  name: string
  generateBundle: (this: {
    getModuleInfo(id: string): { importedIds: string[]; dynamicallyImportedIds: string[] } | null
  }, options: unknown, bundle: Record<string, {
      type: 'chunk'
      modules: Record<string, object>
      imports: string[]
      dynamicImports: string[]
    }>) => void
}

function packageDir(packagePath: string): string {
  return fileURLToPath(new URL(`../packages/${packagePath}`, import.meta.url))
}

/** A representative dynamic bundle using the shared client baseline. */
const REQUESTING_PACKAGE = '@moonweaveai/orsus-client-ui-conversation'
const REQUESTING_PACKAGE_DIR = packageDir('client/ui-conversation')

function clientConfigs(dir = REQUESTING_PACKAGE_DIR) {
  return clientBundle(dir, ['lib/types/index.js'])(
    { env: { ORSUS_BUILD_FACE: 'client' } },
  ).filter(config => config.platform === 'browser')
}

async function buildFixtureClient(root: string) {
  const config = clientConfigs(root)[0]
  if (config === undefined) throw new Error('client config missing')
  return await build({ ...config, cwd: root, config: false, tsconfig: false,
    write: false, clean: false, exports: false, report: false, logLevel: 'silent' })
}

/** The shipped module system over in-memory compiled chunks, with the requesting package as its one module at `rev`. */
function fixtureModuleSystem(rev: string, scripts: ReadonlyMap<string, string>, onFetch?: (url: string) => void) {
  const target: ClientModuleLoaderTarget = { mode: 'queue', pendingQueue: [],
    load(registration) { this.pendingQueue.push(registration) },
    create() { throw new Error('the test constructs the actual module system directly') } }
  const url = `plugins/??${REQUESTING_PACKAGE}/client.js&rev=${rev}`
  return new ClientModuleSystem({
    manifest: { rev, release: { version: 'test', commit: 'test' }, plugins: [], modules: [{
      id: REQUESTING_PACKAGE, url, initialUrl: url, rev, inject: [], external: [],
    }] },
    staticModules: {}, bootstrapModule: { id: '@moonweaveai/orsus-client-modules', exports: {} }, registrationTarget: target,
    async loadBundle(requested) {
      onFetch?.(requested)
      const fileName = requested.includes('/??') ? 'client.js' : new URL(requested, 'https://client.test/').pathname.split('/').at(-1)
      const script = fileName === undefined ? undefined : scripts.get(fileName)
      if (script === undefined) throw new Error(`missing compiled chunk: ${fileName}`)
      runInNewContext(script, { window: { __ModuleLoader__: target } })
    },
  })
}

describe('client bundle build faces', () => {
  it('names both configs and the loader registration after the package directory manifest', () => {
    const root = mkdtempSync(join(tmpdir(), 'orsus-client-manifest-'))
    onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@moonweaveai/orsus-client-fixture' }))
    const configs = clientBundle(root, ['lib/types/index.js'])({ env: { ORSUS_BUILD_FACE: 'client' } })
    expect(configs.map(config => config.name)).toEqual([
      '@moonweaveai/orsus-client-fixture', '@moonweaveai/orsus-client-fixture/client',
    ])
    const outputOptions = configs[1]?.outputOptions
    if (typeof outputOptions !== 'object' || typeof outputOptions.banner !== 'function') {
      throw new Error('client banner missing')
    }
    expect(outputOptions.banner({ type: 'chunk', isEntry: true, isDynamicEntry: false, fileName: 'client.js', imports: [],
      name: 'client', facadeModuleId: null, moduleIds: [], exports: [], dynamicImports: [], modules: {} } satisfies Rolldown.RenderedChunk))
      .toBe('window.__ModuleLoader__.load({ id: "@moonweaveai/orsus-client-fixture", factory: (require, module = { exports: {} }) => {')
  })

  it('rejects a package directory without a named manifest', () => {
    const root = mkdtempSync(join(tmpdir(), 'orsus-client-manifest-'))
    onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
    expect(() => clientBundle(root, ['lib/types/index.js']))
      .toThrow(/cannot read .*package\.json; pass the package directory/)
    writeFileSync(join(root, 'package.json'), JSON.stringify({ private: true }))
    expect(() => staticLinked(root, ['lib/types/index.js'])).toThrow(/declares no string package name/)
  })

  it('opts shared Clients into independent Node ESM and browser factory entries', () => {
    for (const dir of ['client/connection', 'api/gateway', 'typert/registry']) {
      const configs = clientBundle(packageDir(dir), ['lib/types/index.js'], { dualClient: true })(
        { env: { ORSUS_BUILD_FACE: 'client' } },
      )
      const node = configs.find(config => config.name?.endsWith('/client-node'))
      const browser = configs.find(config => config.name?.endsWith('/client'))
      expect(node?.entry).toEqual({ 'client.node': 'lib/types/client/index.js' })
      expect(node).toMatchObject({ platform: 'node', format: ['esm'], sourcemap: true })
      expect(node?.inputOptions).toMatchObject({ resolve: { conditionNames: ['node', 'import', 'module', 'default'] } })
      expect(node?.outputOptions).toMatchObject({ entryFileNames: 'client.node.js' })
      expect(browser?.platform).toBe('browser')
      expect(browser?.outputOptions).toMatchObject({ entryFileNames: 'client.browser.js' })
      expect(configs.find(config => config.platform === 'node' && config.name?.endsWith('/client'))).toBeUndefined()
    }
    const ordinary = clientBundle(REQUESTING_PACKAGE_DIR, ['lib/types/index.js'])(
      { env: { ORSUS_BUILD_FACE: 'client' } },
    )
    expect(ordinary.some(config => config.name?.endsWith('/client-node'))).toBe(false)
    expect(ordinary.find(config => config.platform === 'browser')?.outputOptions)
      .toMatchObject({ entryFileNames: 'client.js' })
  })

  it('watches source in development and consumes emitted JavaScript in the Client build', () => {
    const bundle = clientBundle(REQUESTING_PACKAGE_DIR, ['lib/types/index.js'])
    const development = bundle({ env: {} }).find(config => config.platform === 'browser')
    const artifact = bundle({ env: { ORSUS_BUILD_FACE: 'client' } })
      .find(config => config.platform === 'browser')

    expect(development?.entry).toEqual({ client: 'src/client/index.ts' })
    expect(artifact?.entry).toEqual({ client: 'lib/types/client/index.js' })
  })
})

function dynamicImportFixture(prefix: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const entry = join(root, 'lib/types/client/index.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: REQUESTING_PACKAGE, type: 'module' }))
  writeFileSync(entry, 'export const load = () => import("./terminal.js")\n')
  writeFileSync(join(dirname(entry), 'terminal.js'), 'export const marker = "terminal"\n')
  return root
}

describe('client bundle dynamic imports', () => {
  it('ships only licence comments and keeps the text the module system reads', async () => {
    const root = dynamicImportFixture('orsus-client-comments-')
    writeFileSync(join(root, 'lib/types/client/index.js'), [
      '/*! a licence notice */',
      '/**',
      ' * Documentation of the loader.',
      ' */',
      '// an implementation note',
      'export const load = () => import("./terminal.js")',
      '',
    ].join('\n'))
    const built = await buildFixtureClient(root)
    const chunks = built.flatMap(bundle => bundle.chunks).filter(chunk => chunk.type === 'chunk')
    const entry = chunks.find(chunk => chunk.isEntry)?.code ?? ''
    expect(entry).toContain('a licence notice')
    expect(entry).not.toContain('Documentation of the loader')
    expect(entry).not.toContain('an implementation note')
    const lazy = chunks.find(chunk => !chunk.isEntry)?.fileName
    expect(entry).toMatch(/^window\.__ModuleLoader__\.load\(\{\s*id: "[^"]+",/)
    expect(entry).toContain(`require.async("./${lazy}")`)
    for (const bundle of built) await bundle[Symbol.asyncDispose]()
  })

  it.each(['browser', 'dual-browser', 'node'] as const)('keeps %s readers valid through failed and successful rebuilds', async (face) => {
    const root = dynamicImportFixture('orsus-client-publication-')
    const node = face === 'node'
    const dualClient = face !== 'browser'
    const preserved = ['lib/index.js', 'lib/index.js.map', 'lib/types/client/index.js',
      ...node ? ['lib/client.js', 'lib/client.js.map', 'lib/client.browser.js', 'lib/client.browser.js.map',
        'lib/client.browser.shared.js', 'lib/client.browser.shared.js.map']
        : ['lib/client.node.js', 'lib/client.node.js.map', 'lib/client.node.shared.js', 'lib/client.node.shared.js.map']]
    for (const file of preserved.filter(file => !file.startsWith('lib/types/'))) {
      writeFileSync(join(root, file), 'sibling artifact\n')
    }
    const configs = clientBundle(root, ['lib/types/index.js'], { dualClient })({ env: { ORSUS_BUILD_FACE: 'client' } })
    const config = configs.find(candidate => node ? candidate.name?.endsWith('/client-node') : candidate.platform === 'browser')
    if (config === undefined) throw new Error('client config missing')
    const prefix = node ? 'client.node' : dualClient ? 'client.browser' : 'client'
    const entry = join(root, 'lib', `${prefix}.js`)
    const compile = async (probe?: { name: string; generateBundle?: () => void; writeBundle?: () => void }) => {
      const built = await build({ ...config, cwd: root, config: false, tsconfig: false,
        plugins: [config.plugins, probe], exports: false, report: false, logLevel: 'silent' })
      try {
        return built.flatMap(bundle => bundle.chunks)
          .filter(chunk => chunk.type === 'chunk' && !chunk.isEntry).map(chunk => chunk.fileName)
      } finally {
        for (const bundle of built) await bundle[Symbol.asyncDispose]()
      }
    }
    const [oldChunk] = await compile()
    if (oldChunk === undefined) throw new Error('lazy chunk missing')
    const oldEntry = readFileSync(entry, 'utf8')
    expect(oldEntry).toContain(oldChunk)
    const readOldChunk = () => readFileSync(join(root, 'lib', oldChunk), 'utf8')
    const expectLiveGeneration = () => {
      expect(readFileSync(entry, 'utf8')).toBe(oldEntry)
      expect(readOldChunk()).toContain('"terminal"')
    }
    writeFileSync(join(root, 'lib/types/client/terminal.js'), 'export const marker = "rebuilt"\n')
    await expect(compile({ name: 'failed-rebuild', generateBundle() {
      expectLiveGeneration()
      throw new Error('fixture build failed')
    } })).rejects.toThrow('fixture build failed')
    expectLiveGeneration()
    const [newChunk] = await compile({ name: 'reader-during-rebuild', writeBundle: expectLiveGeneration })
    if (newChunk === undefined) throw new Error('rebuilt lazy chunk missing')
    expect(newChunk).not.toBe(oldChunk)
    expect(readFileSync(entry, 'utf8')).toContain(newChunk)
    expect(readFileSync(join(root, 'lib', newChunk), 'utf8')).toContain('"rebuilt"')
    expect(readOldChunk()).toContain('"terminal"')
    const mapSources = (file: string): string[] => {
      const map = JSON.parse(readFileSync(join(root, 'lib', `${file}.map`), 'utf8')) as { sources: string[] }
      return map.sources.map(source => resolve(root, 'lib', source))
    }
    expect(mapSources(`${prefix}.js`)).toContain(join(root, 'lib/types/client/index.js'))
    expect(mapSources(newChunk)).toContain(join(root, 'lib/types/client/terminal.js'))
    expect(mapSources(oldChunk)).toContain(join(root, 'lib/types/client/terminal.js'))
    expect(readdirSync(join(root, 'lib')).some(file => file.startsWith('.orsus-client-stage-'))).toBe(false)
    for (const file of preserved) expect(existsSync(join(root, file))).toBe(true)
  })

  it('publishes both watched Client faces beside their maps without removing a prior lazy chunk', async () => {
    const root = dynamicImportFixture('orsus-client-watch-publication-')
    const source = join(root, 'src/client')
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'index.ts'), 'export const load = () => import("./terminal.ts")\n')
    writeFileSync(join(source, 'terminal.ts'), 'export const marker = "terminal"\n')
    const configs = clientBundle(root, [], { dualClient: true })({})
      .filter(config => config.name?.includes('/client'))
    const lib = join(root, 'lib')
    const entries = ['client.browser.js', 'client.node.js']
    const bundles: TsdownBundle[] = []
    const ready = new Set<UserConfig>()
    try {
      for (const config of configs) {
        bundles.push(...await build({ ...config, cwd: root, config: false, tsconfig: false, watch: true,
          onSuccess: () => { ready.add(config) }, exports: false, report: false, logLevel: 'info' }))
      }
      await vi.waitFor(() => { expect(ready.size).toBe(configs.length) }, { timeout: 5_000 })
      const previous = entries.map(file => readFileSync(join(lib, file), 'utf8'))
      const oldChunks = readdirSync(lib).filter(file => /^client\.(?:browser|node)\.terminal-.+\.js$/.test(file))
      expect(oldChunks).toHaveLength(2)
      writeFileSync(join(source, 'terminal.ts'), 'export const marker = "watched rebuild"\n')
      await vi.waitFor(() => {
        for (const [index, file] of entries.entries()) expect(readFileSync(join(lib, file), 'utf8')).not.toBe(previous[index])
        expect(readdirSync(lib).some(file => file.startsWith('.orsus-client-stage-'))).toBe(false)
      }, { timeout: 5_000 })
      for (const old of oldChunks) expect(readFileSync(join(lib, old), 'utf8')).toContain('"terminal"')
      for (const file of entries) expect(existsSync(join(lib, `${file}.map`))).toBe(true)
    } finally {
      for (const bundle of bundles) await bundle[Symbol.asyncDispose]()
    }
  }, 15_000)

  it('resolves browser conditions for CommonJS factory output and keeps lazy YAML free of Node imports', async () => {
    const root = dynamicImportFixture('orsus-client-browser-conditions-')
    const dependency = join(root, 'node_modules/browser-conditional')
    mkdirSync(dependency, { recursive: true })
    writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name: 'browser-conditional', type: 'module',
      exports: { node: './node.js', default: './browser.js' } }))
    writeFileSync(join(dependency, 'node.js'), 'throw new Error("Node condition selected"); export const marker = "node";')
    writeFileSync(join(dependency, 'browser.js'), 'export const marker = "browser";')
    const yamlManifest = createRequire(join(packageDir('client/ui-space'), 'package.json')).resolve('yaml/package.json')
    symlinkSync(dirname(yamlManifest), join(root, 'node_modules/yaml'), 'dir')
    writeFileSync(join(root, 'lib/types/client/index.js'),
      'export { marker } from "browser-conditional"; export const load = () => import("yaml");')
    const builds = await buildFixtureClient(root)
    try {
      const chunks = builds.flatMap(bundle => bundle.chunks).filter(chunk => chunk.type === 'chunk')
      const output = chunks.map(chunk => chunk.code).join('\n')
      expect(output).toContain('"browser"')
      expect(output).not.toContain('Node condition selected')
      expect(output).not.toMatch(/require\(["'](?:node:)?(?:process|buffer)["']\)/)
      expect(chunks.some(chunk => Object.keys(chunk.modules).some(module => module.includes('/yaml/browser/')))).toBe(true)
      expect(chunks.some(chunk => Object.keys(chunk.modules).some(module => module.includes('/yaml/dist/')))).toBe(false)
    } finally {
      for (const bundle of builds) await bundle[Symbol.asyncDispose]()
    }
  })

  it('keeps optimized self imports and lazy CommonJS namespace conversion loadable', async () => {
    const root = dynamicImportFixture('orsus-client-interop-chunk-')
    const sources = join(root, 'lib/types/client')
    writeFileSync(join(sources, 'shared.js'), 'export const marker = "shared";\n')
    writeFileSync(join(sources, 'legacy.cjs'), 'module.exports = { marker: "legacy" };\n')
    writeFileSync(join(sources, 'index.js'), [
      'export { marker } from "./shared.js";',
      'export const loadSelf = () => import("./shared.js");',
      'export const loadLegacy = () => import("./legacy.cjs");',
    ].join('\n'))
    const builds = await buildFixtureClient(root)
    try {
      const chunks = builds.flatMap(bundle => bundle.chunks).filter(chunk => chunk.type === 'chunk')
      const registrations = new Map<string, { factory: (require: object) => object }>()
      for (const chunk of chunks) runInNewContext(chunk.code, { window: { __ModuleLoader__: {
        load(registration: { chunk?: string; factory: (require: object) => object }) {
          registrations.set(registration.chunk ?? 'client.js', registration)
        },
      } } })
      const loaded = new Map<string, object>()
      const load = (name: string): object => {
        const filename = name.replace(/^\.\//, '')
        const existing = loaded.get(filename)
        if (existing !== undefined) return existing
        const registration = registrations.get(filename)
        if (registration === undefined) throw new Error(`missing compiled chunk ${filename}`)
        const value = registration.factory(Object.assign(load, { async: async (target: string) => load(target) }))
        loaded.set(filename, value)
        return value
      }
      const entry = load('client.js') as { marker: string; loadSelf: () => Promise<object>; loadLegacy: () => Promise<object> }
      expect(entry.marker).toBe('shared')
      expect(await entry.loadSelf()).toMatchObject({ marker: 'shared' })
      expect(await entry.loadLegacy()).toMatchObject({ default: { marker: 'legacy' } })
      expect(await entry.loadLegacy()).toMatchObject({ marker: 'legacy' })
    } finally {
      for (const bundle of builds) await bundle[Symbol.asyncDispose]()
    }
  })

  it.each([false, true])('loads compiled shared chunks with circular grouping %s, lazy identity, reload, and missing-chunk retry', async (cyclic) => {
    const root = dynamicImportFixture('orsus-client-shared-chunk-')
    const sources = join(root, 'lib/types/client')
    writeFileSync(join(sources, 'shared.js'),
      'import { read } from "./reader.js"; export const state = { count: 0 }; export const increment = () => ++state.count; export const readThrough = () => read();\n')
    writeFileSync(join(sources, 'reader.js'), 'import { state } from "./shared.js"; export const read = () => state.count;\n')
    writeFileSync(join(sources, 'index.js'),
      'export { increment, readThrough } from "./shared.js"; export const load = () => import("./terminal.js");\n')
    writeFileSync(join(sources, 'terminal.js'), 'export { increment } from "./shared.js";\n')
    const config = clientConfigs(root)[0]
    if (config === undefined) throw new Error('client config missing')
    const outputOptions = config.outputOptions
    if (typeof outputOptions !== 'object') throw new Error('client output options missing')
    const builds = await build({ ...config, cwd: root, config: false, tsconfig: false,
      ...(cyclic ? { outputOptions: { ...outputOptions, codeSplitting: { groups: [
        { name: 'shared', test: /shared\.js$/, includeDependenciesRecursively: false },
        { name: 'reader', test: /reader\.js$/, includeDependenciesRecursively: false },
      ] } } } : {}),
      write: false, clean: false, exports: false, report: false, logLevel: 'silent' })
    try {
      const chunks = builds.flatMap(bundle => bundle.chunks).filter(chunk => chunk.type === 'chunk')
      const entry = chunks.find(chunk => chunk.fileName === 'client.js')
      if (entry === undefined) throw new Error('entry missing')
      expect(entry.imports.length).toBeGreaterThan(0)
      if (cyclic) {
        expect(chunks.find(chunk => chunk.name === 'shared')?.imports).toContain(chunks.find(chunk => chunk.name === 'reader')?.fileName)
        expect(chunks.find(chunk => chunk.name === 'reader')?.imports).toContain(chunks.find(chunk => chunk.name === 'shared')?.fileName)
      }
      const scripts = new Map(chunks.map(chunk => [chunk.fileName, chunk.code]))
      const fetched: string[] = []
      const loader = fixtureModuleSystem('initial', scripts, (url) => { fetched.push(url) })
      const assertExports = (value: unknown): { increment: () => number; readThrough: () => number; load: () => Promise<unknown> } => {
        if (typeof value !== 'object' || value === null || !('increment' in value) || typeof value.increment !== 'function'
          || !('readThrough' in value) || typeof value.readThrough !== 'function'
          || !('load' in value) || typeof value.load !== 'function') throw new Error('compiled entry exports missing')
        return value as { increment: () => number; readThrough: () => number; load: () => Promise<unknown> }
      }
      const first = assertExports(await loader.import(REQUESTING_PACKAGE))
      expect(first.increment()).toBe(1)
      expect(first.readThrough()).toBe(1)
      expect(fetched).toHaveLength(chunks.length - 1)
      const [lazy, repeated] = await Promise.all([first.load(), first.load()])
      expect(lazy).toBe(repeated)
      if (typeof lazy !== 'object' || lazy === null || !('increment' in lazy) || typeof lazy.increment !== 'function') {
        throw new Error('compiled lazy exports missing')
      }
      expect(lazy.increment).toBe(first.increment)
      const increment = lazy.increment as () => number
      expect(increment()).toBe(2)
      expect(first.readThrough()).toBe(2)
      expect(fetched).toHaveLength(chunks.length)
      loader.invalidate(REQUESTING_PACKAGE, 'next')
      const next = assertExports(await loader.import(REQUESTING_PACKAGE))
      expect(next.increment()).toBe(1)
      expect(fetched.slice(chunks.length).every(url => url.includes('rev=next'))).toBe(true)
      const shared = entry.imports[0]
      if (shared === undefined) throw new Error('shared chunk missing')
      const sharedCode = scripts.get(shared)
      if (sharedCode === undefined) throw new Error('shared output missing')
      scripts.delete(shared)
      loader.invalidate(REQUESTING_PACKAGE, 'missing')
      await expect(loader.import(REQUESTING_PACKAGE)).rejects.toThrow('missing compiled chunk')
      expect(loader.loadCache.has(REQUESTING_PACKAGE)).toBe(false)
      scripts.set(shared, sharedCode)
      expect(assertExports(await loader.import(REQUESTING_PACKAGE)).increment()).toBe(1)
    } finally {
      for (const bundle of builds) await bundle[Symbol.asyncDispose]()
    }
  })

  it('loads colliding dependency basenames through declared asynchronous chunks', async () => {
    const root = dynamicImportFixture('orsus-client-colliding-chunks-')
    const sources = join(root, 'lib/types/client')
    for (const name of ['diagram', 'parser', 'sanitizer']) {
      mkdirSync(join(sources, name))
      writeFileSync(join(sources, name, 'dist.js'), `export const name = ${JSON.stringify(name)};`)
    }
    writeFileSync(join(sources, 'index.js'),
      'export const load = () => Promise.all([import("./diagram/dist.js"), import("./parser/dist.js"), import("./sanitizer/dist.js")]);')
    const builds = await buildFixtureClient(root)
    try {
      const chunks = builds.flatMap(bundle => bundle.chunks).filter(chunk => chunk.type === 'chunk')
      expect(chunks).toHaveLength(4)
      expect(chunks.every(chunk => /^client(?:\.[\w.-]+)?\.js$/.test(chunk.fileName))).toBe(true)
      const scripts = new Map(chunks.map(chunk => [chunk.fileName, chunk.code]))
      const loader = fixtureModuleSystem('test', scripts)
      const result = await loader.import(REQUESTING_PACKAGE)
      if (typeof result !== 'object' || result === null || !('load' in result) || typeof result.load !== 'function') {
        throw new Error('compiled entry exports missing')
      }
      const load = result.load as () => Promise<unknown>
      expect(await load()).toEqual([{ name: 'diagram' }, { name: 'parser' }, { name: 'sanitizer' }])
    } finally {
      for (const bundle of builds) await bundle[Symbol.asyncDispose]()
    }
  })

  it('keeps a dual Client browser chunk disjoint from its Node output', async () => {
    const root = dynamicImportFixture('orsus-dual-client-chunk-')
    const configs = clientBundle(root, ['lib/types/index.js'], { dualClient: true })(
      { env: { ORSUS_BUILD_FACE: 'client' } },
    )
    for (const platform of ['node', 'browser'] as const) {
      const config = configs.find(config => config.name?.endsWith(platform === 'node' ? '/client-node' : '/client'))
      if (config === undefined) throw new Error(`${platform} config missing`)
      const builds = await build({
        ...config, cwd: root, config: false, tsconfig: false,
        write: false, clean: false, exports: false, report: false, logLevel: 'silent',
      })
      try {
        const names = builds.flatMap(bundle => bundle.chunks).map(chunk => chunk.fileName)
        expect(names).toContain(platform === 'node' ? 'client.node.js' : 'client.browser.js')
        expect(names.some(name => platform === 'node' ? /^client\.node\.terminal-[\w-]+\.js$/.test(name) : /^client\.browser\.terminal-[\w-]+\.js$/.test(name))).toBe(true)
      } finally {
        for (const bundle of builds) await bundle[Symbol.asyncDispose]()
      }
    }
  })

  it('compiles import() to the module loader asynchronous operation', async () => {
    const root = dynamicImportFixture('orsus-client-dynamic-import-')
    const config = clientConfigs()[0]
    if (config === undefined) throw new Error('client config missing')

    let builds: TsdownBundle[] = []
    try {
      builds = await build({
        ...config, cwd: root, config: false, tsconfig: false,
        write: false, clean: false, exports: false, report: false, logLevel: 'silent',
      })
      const chunks = builds.flatMap(bundle => bundle.chunks).filter(chunk => chunk.type === 'chunk')
      const output = chunks.find(chunk => chunk.fileName === 'client.js')?.code
      expect(output).toMatch(/require\.async\("\.\/client\.terminal-[\w-]+\.js"\)/)
      expect(output).not.toMatch(/Promise\.resolve\(\)\.then\(\(\) => require\("\.\/client\.terminal-/)
    } finally {
      for (const bundle of builds) await bundle[Symbol.asyncDispose]()
    }
  })
})

function clientSourceMapPath(packagePath: string): string {
  return fileURLToPath(new URL(`../packages/${packagePath}/lib/client.js.map`, import.meta.url))
}

function purityResolveId(dir = REQUESTING_PACKAGE_DIR): ResolveId {
  const configs = clientConfigs(dir)
  const plugins = (configs[0] as { plugins: { name: string; resolveId?: unknown }[] }).plugins
  const gate = plugins.find(p => p.name === 'orsus-client-bundle-purity')
  if (gate?.resolveId === undefined) throw new Error('purity plugin missing from client config')
  return gate.resolveId as ResolveId
}

function cssModulePlugin(): CssModulePlugin {
  const configs = clientConfigs()
  const plugins = (configs[0] as { plugins: CssModulePlugin[] }).plugins
  const plugin = plugins.find(candidate => candidate.name === 'orsus-css-modules-inline')
  if (plugin?.resolveId === undefined || plugin.load === undefined) {
    throw new Error('CSS Modules plugin missing from client config')
  }
  return plugin
}

function sourceMapPlugin(): SourceMapPlugin {
  const configs = clientConfigs()
  const plugins = (configs[0] as { plugins: SourceMapPlugin[] }).plugins
  const plugin = plugins.find(candidate => candidate.name === 'orsus-tsc-sourcemap')
  if (plugin?.load === undefined) throw new Error('tsc sourcemap plugin missing from client config')
  return plugin
}

describe('client bundle purity gate', () => {
  const resolveId = purityResolveId()

  it('leaves default externals and non-scoped specifiers alone', () => {
    expect(resolveId('@moonweaveai/orsus-client-store')).toBeNull()
    expect(resolveId('@moonweaveai/orsus-client-ui-slots')).toBeNull()
    expect(resolveId('@moonweaveai/orsus-client-ui-primitives')).toBeNull()
    expect(resolveId('react')).toBeNull()
    expect(resolveId('zod')).toBeNull()
  })

  it('rejects the retired web-react platform package', () => {
    expect(() => resolveId('@moonweaveai/orsus-client-web-react')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-client-web-react/store')).toThrow(/purity/)
  })

  it('lets inline-safe libraries inline', () => {
    expect(resolveId('@moonweaveai/orsus-session/surface')).toBeNull()
    expect(resolveId('@moonweaveai/orsus-brand')).toBeNull()
    expect(resolveId('@moonweaveai/orsus-deque')).toBeNull()
    expect(resolveId('@moonweaveai/orsus-util-values')).toBeNull()
    expect(resolveId('@moonweaveai/orsus-token-meter/client')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-token-meter')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-token-meter/client/internal')).toThrow(/purity/)
    expect(resolveId('@moonweaveai/orsus-host-open-in-app/shared')).toBeNull()
    expect(resolveId('@moonweaveai/orsus-native-command/types')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-native-command')).toThrow('client bundle purity')
    expect(() => resolveId('@moonweaveai/orsus-host-open-in-app')).toThrow(/purity/)
    expect(resolveId('@moonweaveai/orsus-subagent/harness-types')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-subagent')).toThrow(/purity/)
    expect(resolveId('@moonweaveai/orsus-plugin-manager/registry')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-plugin-manager')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-plugin-manager/registry/internal')).toThrow(/purity/)
    expect(resolveId('@moonweaveai/orsus-experimental-automations/types')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-experimental-automations')).toThrow(/purity/)
    expect(resolveId('@moonweaveai/orsus-experimental-environment-ssh/types')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-experimental-environment-ssh')).toThrow(/purity/)
  })

  it('inlines the browser-safe space validator without admitting its ledger service', () => {
    expect(resolveId('@moonweaveai/orsus-space/types')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-space')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-space/types/internal')).toThrow(/purity/)
  })

  it('inlines only the public space reference codec leaf', () => {
    expect(resolveId('@moonweaveai/orsus-space/references')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-space/references/internal')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-space/references/root')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-space')).toThrow(/purity/)
  })

  it('admits only the pure spill notice entry, not its Host policy', () => {
    expect(resolveId('@moonweaveai/orsus-spill-policy/notice')).toBeNull()
    expect(resolveId('@moonweaveai/orsus-output-retention')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-spill-policy')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-spill-policy/notice/internal')).toThrow(/purity/)
  })

  it('lets exact generated Remote contributions inline without admitting their package implementation', () => {
    expect(resolveId('@moonweaveai/orsus-goal/remote')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-goal')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-goal/client')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-goal/remote/nested')).toThrow(/purity/)
  })

  it('throws on any other @moonweaveai leak', () => {
    expect(() => resolveId('@moonweaveai/orsus-agent')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-client-web')).toThrow(/purity/)
  })

  it('throws on cross-plugin value imports — bare plugin names and /client subpaths alike', () => {
    expect(() => resolveId('@moonweaveai/orsus-client-connection')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-client-ui-session')).toThrow(/purity/)
    expect(() => resolveId('@moonweaveai/orsus-client-ui-layout/client')).toThrow(/purity/)
  })

  it('admits package-specific requests only for the declaring bundle', () => {
    const requesting = purityResolveId(packageDir('api/session-controller'))
    expect(requesting('@moonweaveai/orsus-api-gateway/client')).toBeNull()
    expect(() => resolveId('@moonweaveai/orsus-api-gateway/client')).toThrow(/purity/)
  })

  it('externalizes the baseline independently of each package manifest', () => {
    const requesting = clientConfigs()[0]?.deps as { neverBundle: (specifier: string) => boolean }
    const plain = clientConfigs(packageDir('client/connection'))[0]?.deps as {
      neverBundle: (specifier: string) => boolean
    }

    for (const bundle of [requesting, plain]) {
      for (const specifier of ['react', 'zod', '@tanstack/react-virtual', '@moonweaveai/orsus-client-store']) {
        expect(bundle.neverBundle(specifier)).toBe(true)
      }
      expect(bundle.neverBundle('zod/v3')).toBe(false)
    }
  })
})

describe('client bundle experimental input isolation', () => {
  const experimental = '@moonweaveai/orsus-experimental-client-ui-agent-team'
  const experimentalDir = packageDir('experimental/client-ui-agent-team')

  function fixture() {
    const root = mkdtempSync(join(tmpdir(), 'orsus-client-inputs-'))
    onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
    const owner = join(root, 'client')
    const entry = join(owner, 'lib/types/client/index.js')
    const prototype = join(root, 'prototype/src/index.js')
    for (const file of [entry, prototype]) mkdirSync(dirname(file), { recursive: true })
    writeFileSync(join(owner, 'package.json'), JSON.stringify({ name: REQUESTING_PACKAGE, type: 'module' }))
    writeFileSync(join(root, 'prototype/package.json'), JSON.stringify({ name: experimental, type: 'module' }))
    writeFileSync(prototype, 'export const marker = "experimental sentinel"\n')
    return { root, owner, entry, prototype }
  }

  function config(kind: 'static' | 'dynamic', dir = REQUESTING_PACKAGE_DIR): UserConfig {
    const configs = kind === 'static'
      ? staticLinked(dir, ['lib/types/client/index.js'])({ env: { ORSUS_BUILD_FACE: 'client' } })
      : clientConfigs(dir)
    const browser = configs.find(config => config.platform === 'browser')
    if (browser === undefined) throw new Error('client config missing')
    return browser
  }

  async function bundle(owner: string, config: UserConfig): Promise<string> {
    let builds: TsdownBundle[] = []
    try {
      builds = await build({
        ...config, cwd: owner, config: false, tsconfig: false,
        write: false, clean: false, exports: false, report: false, logLevel: 'silent',
      })
      return builds.flatMap(build => build.chunks.filter(chunk => chunk.type === 'chunk').map(chunk => chunk.code)).join('\n')
    } finally {
      for (const build of builds) await build[Symbol.asyncDispose]()
    }
  }

  function importPath(from: string, to: string): string {
    return relative(dirname(from), to).replaceAll('\\', '/')
  }

  function checkCompilerModule(module: string, imports?: string[]): void {
    const plugins = config('dynamic').plugins as InputIsolationPlugin[]
    const plugin = plugins.find(plugin => plugin.name === 'orsus-client-input-isolation')
    if (plugin === undefined) throw new Error('client input isolation plugin missing')
    plugin.generateBundle.call({
      getModuleInfo: () => imports === undefined ? null : { importedIds: imports, dynamicallyImportedIds: [] },
    }, {}, {
      'client.js': { type: 'chunk', modules: { [module]: {} }, imports: [], dynamicImports: [] },
    })
  }

  it('accepts the exact compiler runtime helper without a source module record', () => {
    expect(() => { checkCompilerModule('\0rolldown/runtime.js') }).not.toThrow()
  })

  it.each(['\0rolldown/other.js', '\0rolldown/runtime.js?user', '\0other/runtime.js'])(
    'rejects the unrecorded module %j',
    (module) => {
      expect(() => { checkCompilerModule(module) }).toThrow(/has no bundler module record/)
    },
  )

  it('checks runtime helper dependencies when the compiler supplies a module record', () => {
    expect(() => { checkCompilerModule('\0rolldown/runtime.js', [experimental]) })
      .toThrow(/client bundle isolation.*experimental/)
  })

  it.each(['static', 'dynamic'] as const)('rejects experimental files folded into a %s client artifact', async (kind) => {
    const { owner, entry, prototype } = fixture()
    writeFileSync(entry, `export { marker } from ${JSON.stringify(importPath(entry, prototype))}\n`)

    await expect(bundle(owner, config(kind))).rejects.toThrow(/client bundle isolation.*experimental/)
    expect(existsSync(join(owner, 'lib/client.js'))).toBe(false)
    expect(existsSync(join(owner, 'lib/index.js'))).toBe(false)
  })

  it.each(['static', 'dynamic'] as const)('keeps retained-name experimental %s inputs outside ordinary artifacts', async (kind) => {
    const { root, owner, entry, prototype } = fixture()
    const name = '@moonweaveai/orsus-tool-terminal'
    writeFileSync(join(root, 'prototype/package.json'), JSON.stringify({ name, type: 'module' }))
    writeFileSync(entry, `export { marker } from ${JSON.stringify(importPath(entry, prototype))}\n`)
    await expect(bundle(owner, config(kind))).rejects.toThrow(/client bundle isolation.*experimental/)
    await expect(bundle(owner, config(kind, packageDir('experimental/tool-terminal')))).resolves.toContain('experimental sentinel')
  })

  it('proves the static library otherwise hides the experimental input in its emitted JavaScript', async () => {
    const { owner, entry, prototype } = fixture()
    writeFileSync(entry, `export { marker } from ${JSON.stringify(importPath(entry, prototype))}\n`)
    const guarded = config('static')
    const plugins = guarded.plugins as Array<{ name: string }>
    const unguarded: UserConfig = {
      ...guarded,
      plugins: plugins.filter(plugin => plugin.name !== 'orsus-client-input-isolation'),
      outputOptions: { sourcemapExcludeSources: false },
    }

    await expect(bundle(owner, unguarded)).resolves.toContain('experimental sentinel')
    await expect(bundle(owner, guarded)).rejects.toThrow(/client bundle isolation.*experimental/)
  })

  it.each(['static', 'dynamic'] as const)('allows an experimental %s artifact to keep its own inputs', async (kind) => {
    const { owner, entry, prototype } = fixture()
    writeFileSync(entry, `export { marker } from ${JSON.stringify(importPath(entry, prototype))}\n`)

    await expect(bundle(owner, config(kind, experimentalDir))).resolves.toContain('experimental sentinel')
  })

  it('rejects experimental ownership preserved only by an emitted compiler source map', async () => {
    const { owner, entry, prototype } = fixture()
    writeFileSync(entry, 'export const marker = "experimental sentinel"\n//# sourceMappingURL=index.js.map\n')
    writeFileSync(`${entry}.map`, JSON.stringify({
      version: 3, names: [], mappings: 'AAAA', sources: [importPath(entry, prototype)],
      sourcesContent: ['export const marker = "experimental sentinel"\n'],
    }))

    await expect(bundle(owner, config('static'))).rejects.toThrow(/client bundle isolation.*experimental/)
  })

  it('checks the resolved module when an import alias conceals its experimental package', async () => {
    const { owner, entry, prototype } = fixture()
    writeFileSync(entry, 'export { marker } from "./ordinary.js"\n')

    await expect(bundle(owner, { ...config('static'), alias: { './ordinary.js': prototype } }))
      .rejects.toThrow(/client bundle isolation.*experimental/)
  })

  it('rejects an experimental runtime import left external by a static client library', async () => {
    const { owner, entry } = fixture()
    writeFileSync(entry, `export * from ${JSON.stringify(experimental)}\n`)

    await expect(bundle(owner, config('static'))).rejects.toThrow(/client bundle isolation.*experimental/)
  })

  it.each([false, true])('checks omitted source-map files against their package owner (experimental: %s)', async (experimentalSource) => {
    const { root, owner, entry } = fixture()
    const dependency = join(root, 'dependency')
    mkdirSync(dependency)
    writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name: experimentalSource ? experimental : 'ordinary-library' }))
    writeFileSync(entry, 'export const marker = "mapped sentinel"\n//# sourceMappingURL=index.js.map\n')
    writeFileSync(`${entry}.map`, JSON.stringify({
      version: 3, names: [], mappings: 'AAAA', sourceRoot: importPath(entry, dependency),
      sources: ['unshipped.ts'], sourcesContent: ['export const marker = "mapped sentinel"\n'],
    }))

    const result = bundle(owner, config('static'))
    if (experimentalSource) await expect(result).rejects.toThrow(/client bundle isolation.*experimental/)
    else await expect(result).resolves.toContain('mapped sentinel')
  })

  it.each(['.css', '.module.css', '.css?inline'])('rejects experimental %s inputs behind client CSS virtual loaders', async (extension) => {
    const { owner, entry, prototype } = fixture()
    const css = join(dirname(prototype), `style${extension.replace('?inline', '')}`)
    writeFileSync(css, 'body { color: red; }\n')
    const specifier = `${importPath(entry, css)}${extension.endsWith('?inline') ? '?inline' : ''}`
    writeFileSync(entry, extension === '.css'
      ? `import ${JSON.stringify(specifier)}\nexport const marker = true\n`
      : `export { default as style } from ${JSON.stringify(specifier)}\n`)

    await expect(bundle(owner, config('dynamic'))).rejects.toThrow(/client bundle isolation.*experimental/)
  })

  it.each(['static', 'dynamic'] as const)('keeps ordinary %s bundles and source maps buildable', async (kind) => {
    const { owner, entry } = fixture()
    const source = join(owner, 'src/client/index.ts')
    mkdirSync(dirname(source), { recursive: true })
    writeFileSync(source, 'export const marker = "stable sentinel"\n')
    writeFileSync(entry, 'export const marker = "stable sentinel"\n//# sourceMappingURL=index.js.map\n')
    writeFileSync(`${entry}.map`, JSON.stringify({
      version: 3, names: [], mappings: 'AAAA', sources: [importPath(entry, source)],
      sourcesContent: ['export const marker = "stable sentinel"\n'],
    }))

    await expect(bundle(owner, config(kind))).resolves.toContain('stable sentinel')
  })
})

describe('client bundle module requests', () => {
  it('requests what the declaration lists', () => {
    const requests = requestedExternals('@moonweaveai/orsus-client-fixture', {
      external: ['react', 'react/jsx-runtime', '@moonweaveai/orsus-client-ui-slots'],
    })

    expect([...requests].sort()).toEqual([
      '@moonweaveai/orsus-client-ui-slots', 'react', 'react/jsx-runtime',
    ])
  })

  it('requests nothing when the declaration is absent', () => {
    expect(requestedExternals('@moonweaveai/orsus-client-fixture', {}).size).toBe(0)
  })

  it('rejects a malformed declaration instead of reading past it', () => {
    expect(() => requestedExternals('@moonweaveai/orsus-client-fixture', { external: 'react' }))
      .toThrow(/orsus\.client\.external must be a string array/)
  })
})

describe('client bundle debug artifacts', () => {
  it('emits source maps for plugin TS and TSX outside the Vite module graph', () => {
    const configs = clientConfigs()
    expect(configs[0]?.sourcemap).toBe(true)
    expect(configs[0]?.outputOptions).toMatchObject({ sourcemapExcludeSources: false })
  })

  it('chains emitted tsc maps when the production Client build consumes lib/types', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orsus-client-sourcemap-'))
    try {
      const entry = join(root, 'lib', 'types', 'client', 'index.js')
      const source = join(root, 'src', 'client', 'index.ts')
      const map = { version: 3, names: [], mappings: 'AAAA', sources: ['../../../src/client/index.ts'] }
      mkdirSync(join(root, 'lib', 'types', 'client'), { recursive: true })
      mkdirSync(join(root, 'src', 'client'), { recursive: true })
      writeFileSync(entry, 'export const marker = true\n//# sourceMappingURL=index.js.map\n')
      writeFileSync(`${entry}.map`, JSON.stringify(map))
      writeFileSync(source, 'export const marker: true = true\n')

      await expect(sourceMapPlugin().load!(entry)).resolves.toEqual({
        code: 'export const marker = true',
        map: { ...map, sourcesContent: ['export const marker: true = true\n'] },
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('maps first-party sources to their repository package paths', () => {
    const configs = clientConfigs(packageDir('client/ui-goal'))
    const outputOptions = configs[0]?.outputOptions
    if (typeof outputOptions !== 'object' || outputOptions === null) throw new Error('client output options missing')
    const transform = outputOptions.sourcemapPathTransform
    if (transform === undefined) throw new Error('client sourcemap path transform missing')

    const source = transform('../src/client/GoalBar.tsx', clientSourceMapPath('client/ui-goal'))
    expect(source).toBe('../../../packages/client/ui-goal/src/client/GoalBar.tsx')
    const resolved = new URL(source, 'https://orsus.test/plugins/@moonweaveai/orsus-client-ui-goal/client.js.map')
    expect(resolved.pathname).toBe('/packages/client/ui-goal/src/client/GoalBar.tsx')
  })

  it('maps dual-face host sources to the host package group', () => {
    const configs = clientConfigs(packageDir('host/directory-picker-native'))
    const outputOptions = configs[0]?.outputOptions
    if (typeof outputOptions !== 'object' || outputOptions === null) throw new Error('client output options missing')
    const transform = outputOptions.sourcemapPathTransform
    if (transform === undefined) throw new Error('client sourcemap path transform missing')

    const source = transform('../src/client/index.ts', clientSourceMapPath('host/directory-picker-native'))
    expect(source).toBe('../../../packages/host/directory-picker-native/src/client/index.ts')
  })

  it('maps inlined workspace sources to packages and leaves dependencies outside it unchanged', () => {
    const configs = clientConfigs(packageDir('client/connection'))
    const outputOptions = configs[0]?.outputOptions
    if (typeof outputOptions !== 'object' || outputOptions === null) throw new Error('client output options missing')
    const transform = outputOptions.sourcemapPathTransform
    if (transform === undefined) throw new Error('client sourcemap path transform missing')

    const sourceMapPath = clientSourceMapPath('client/connection')
    const workspaceSource = transform('../src/rpc.ts', sourceMapPath)
    expect(workspaceSource).toBe('../../../packages/client/connection/src/rpc.ts')
    const resolved = new URL(workspaceSource, 'https://orsus.test/plugins/@moonweaveai/orsus-client-connection/client.js.map')
    expect(resolved.pathname).toBe('/packages/client/connection/src/rpc.ts')

    const dependencySource = '../../../../node_modules/.pnpm/zod@4.4.3/node_modules/zod/index.js'
    expect(transform(dependencySource, sourceMapPath)).toBe(dependencySource)
  })
})

describe('client bundle CSS Modules watch graph', () => {
  it('registers the physical stylesheet read behind a virtual module', async () => {
    const plugin = cssModulePlugin()
    const importer = fileURLToPath(new URL(
      '../packages/client/ui-conversation/src/client/queue/QueueDock.tsx',
      import.meta.url,
    ))
    const stylesheet = fileURLToPath(new URL(
      '../packages/client/ui-conversation/src/client/queue/QueueDock.module.css',
      import.meta.url,
    ))
    const virtualId = plugin.resolveId?.('./QueueDock.module.css', importer)
    if (virtualId === null || virtualId === undefined) throw new Error('CSS Modules import was not resolved')
    const addWatchFile = vi.fn()

    await plugin.load?.call({ addWatchFile }, virtualId)

    expect(addWatchFile).toHaveBeenCalledExactlyOnceWith(stylesheet)
  })
})
