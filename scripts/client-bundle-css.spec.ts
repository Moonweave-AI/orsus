/**
 * Stylesheets and images enter client bundles through plugin loaders, which
 * must register their physical files as watch dependencies.
 */
import { globSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clientBundle } from '../packages/client/tsdown.client.ts'

interface BundlePlugin {
  name: string
  resolveId?: (source: string, importer?: string) => string | null
  load?: (this: { addWatchFile(id: string): void }, id: string) => Promise<string | null>
}

function bundlePlugin(name: 'orsus-css-modules-inline' | 'orsus-css-global-inline' | 'orsus-css-text-inline' | 'orsus-image-inline'): BundlePlugin {
  const configs = clientBundle(
    join(import.meta.dirname, '../packages/client/ui-sidebar'),
    ['lib/types/index.js'],
  )({ env: { ORSUS_BUILD_FACE: 'client' } })
  const client = configs.find(config => config.platform === 'browser')
  if (client === undefined) throw new Error('client config missing')
  const plugins = (client as { plugins: BundlePlugin[] }).plugins
  const plugin = plugins.find(candidate => candidate.name === name)
  if (plugin === undefined) throw new Error(`${name} missing from client config`)
  return plugin
}

describe('client bundle CSS Modules', () => {
  it('retains the workspace discussion registry names in the production highlight selectors', async () => {
    const plugin = bundlePlugin('orsus-css-modules-inline')
    const importer = join(import.meta.dirname, '../packages/client/ui-space/src/client/SpaceDocumentEditor.tsx')
    const virtualId = plugin.resolveId?.('./SpaceDocumentEditor.module.css', importer)
    if (typeof virtualId !== 'string' || plugin.load === undefined) throw new Error('CSS Modules plugin hooks are incomplete')
    const watched: string[] = []
    const output = await plugin.load.call({ addWatchFile: id => watched.push(id) }, virtualId)
    expect(watched).toEqual([join(import.meta.dirname, '../packages/client/ui-space/src/client/SpaceDocumentEditor.module.css')])
    expect(output).toContain('::highlight(space-comments)')
    expect(output).toContain('::highlight(space-comment-active)')
    expect(output).not.toMatch(/::highlight\([^)]*_space-comment/)
  })

  it('leaves container names as written, so a query matches a container declared in another stylesheet', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-client-css-container-'))
    try {
      const stylesheet = join(root, 'Fixture.module.css')
      await writeFile(stylesheet, '.frame { container: panel / inline-size; }\n@container panel (max-width: 700px) { .frame { color: red; } }\n')
      const plugin = bundlePlugin('orsus-css-modules-inline')
      const virtualId = plugin.resolveId?.('./Fixture.module.css', join(root, 'index.ts'))
      if (typeof virtualId !== 'string' || plugin.load === undefined) {
        throw new Error('CSS Modules plugin hooks are incomplete')
      }

      const output = await plugin.load.call({ addWatchFile: () => {} }, virtualId)

      expect(output).toContain('container:panel/inline-size')
      expect(output).toContain('@container panel')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('exports a composing class with the classes it composes, and refuses one from another file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-client-css-composes-'))
    try {
      const stylesheet = join(root, 'Fixture.module.css')
      const plugin = bundlePlugin('orsus-css-modules-inline')
      const virtualId = plugin.resolveId?.('./Fixture.module.css', join(root, 'index.ts'))
      const { load } = plugin
      if (typeof virtualId !== 'string' || load === undefined) throw new Error('CSS Modules plugin hooks are incomplete')
      const read = () => load.call({ addWatchFile: () => {} }, virtualId)
      await writeFile(stylesheet, '.dot { color: red; }\n.rail { composes: dot; composes: shared from global; top: 5px; }\n')

      expect(await read()).toMatch(/"rail": ?"([\w-]+)_rail \1_dot shared"/)

      await writeFile(stylesheet, '.rail { composes: dot from "./Other.module.css"; }\n')
      await expect(read()).rejects.toThrow('only classes of the same file')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('declares every container name that a stylesheet queries', () => {
    const declared = new Set<string>()
    const queried = new Map<string, string>()
    for (const file of globSync('packages/*/*/src/**/*.css', { cwd: join(import.meta.dirname, '..') })) {
      const css = readFileSync(join(import.meta.dirname, '..', file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const match of css.matchAll(/(?<![-\w])container:\s*([A-Za-z][\w-]*)\s*\//g)) declared.add(match[1]!)
      for (const match of css.matchAll(/container-name:\s*([^;}]+)/g)) {
        for (const name of match[1]!.trim().split(/\s+/)) declared.add(name)
      }
      for (const match of css.matchAll(/@container\s+(?!not\b)([A-Za-z][\w-]*)/g)) queried.set(match[1]!, file)
    }
    expect([...queried].filter(([name]) => !declared.has(name))).toEqual([])
  })

  it('registers the source stylesheet as a watch dependency', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-client-css-watch-'))
    try {
      const stylesheet = join(root, 'Fixture.module.css')
      const importer = join(root, 'index.ts')
      await writeFile(stylesheet, '.root { color: red; }\n')
      const plugin = bundlePlugin('orsus-css-modules-inline')
      const virtualId = plugin.resolveId?.('./Fixture.module.css', importer)
      if (typeof virtualId !== 'string' || plugin.load === undefined) {
        throw new Error('CSS Modules plugin hooks are incomplete')
      }
      const watched: string[] = []

      const output = await plugin.load.call({ addWatchFile: id => watched.push(id) }, virtualId)

      expect(watched).toEqual([stylesheet])
      expect(output).toContain('data-plugin-css')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('client bundle global CSS', () => {
  it('compiles a side-effect stylesheet into a watched style injector', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-client-global-css-watch-'))
    try {
      const stylesheet = join(root, 'base.css')
      const importer = join(root, 'index.ts')
      await writeFile(stylesheet, 'body { color: red; }\n')
      const plugin = bundlePlugin('orsus-css-global-inline')
      const virtualId = plugin.resolveId?.('./base.css', importer)
      if (typeof virtualId !== 'string' || plugin.load === undefined) {
        throw new Error('global CSS plugin hooks are incomplete')
      }
      const watched: string[] = []

      const output = await plugin.load.call({ addWatchFile: id => watched.push(id) }, virtualId)

      expect(watched).toEqual([stylesheet])
      expect(output).toContain('data-plugin-css')
      expect(output).toContain('body{color:red}')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('compiles inline stylesheets as watched text without a module side effect', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-client-inline-css-watch-'))
    try {
      const stylesheet = join(root, 'base.css')
      const importer = join(root, 'index.ts')
      await writeFile(stylesheet, 'body { color: red; }\n')
      const plugin = bundlePlugin('orsus-css-text-inline')
      const virtualId = plugin.resolveId?.('./base.css?inline', importer)
      if (typeof virtualId !== 'string' || plugin.load === undefined) {
        throw new Error('inline CSS plugin hooks are incomplete')
      }
      const watched: string[] = []

      const output = await plugin.load.call({ addWatchFile: id => watched.push(id) }, virtualId)

      expect(watched).toEqual([stylesheet])
      expect(output).toContain('export default "body{color:red}"')
      expect(output).not.toContain('data-plugin-css')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('client bundle images', () => {
  it('embeds an imported image as a watched data URL and ignores other modules', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-client-image-watch-'))
    try {
      const image = join(root, 'preview.svg')
      const importer = join(root, 'index.ts')
      await writeFile(image, '<svg/>')
      const plugin = bundlePlugin('orsus-image-inline')
      const id = plugin.resolveId?.('./preview.svg', importer)
      if (typeof id !== 'string' || plugin.load === undefined) throw new Error('image plugin hooks are incomplete')
      const watched: string[] = []

      const output = await plugin.load.call({ addWatchFile: file => watched.push(file) }, id)

      expect(watched).toEqual([image])
      expect(output).toBe(`export default "data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}";`)
      expect(plugin.resolveId?.('./index.ts', importer)).toBeNull()
      expect(await plugin.load.call({ addWatchFile: file => watched.push(file) }, importer)).toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
