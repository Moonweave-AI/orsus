/** Describing, adding and removing profile rows through the real Loader and profile patch. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@moonweaveai/orsus-app-boot'
import ConfigEditor from '../src/index.ts'

const hooks = vi.hoisted(() => ({ afterReconcile: undefined as (() => void) | undefined }))
vi.mock('@moonweaveai/orsus-app-boot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonweaveai/orsus-app-boot')>()
  return { ...actual, reconcileProfilePatches: async (...args: Parameters<typeof actual.reconcileProfilePatches>) => {
    const result = await actual.reconcileProfilePatches(...args)
    hooks.afterReconcile?.()
    return result
  } }
})

const PROBE = fileURLToPath(new URL('./fixtures/probe.mjs', import.meta.url))

async function fixture(homePatch = '[]\n') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'orsus-config-editor-')))
  const live: { ctx?: Awaited<ReturnType<typeof boot>> } = {}
  onTestFinished(async () => { try { await live.ctx?.fiber.dispose() } finally { rmSync(home, { recursive: true, force: true }) } })
  const dir = join(home, 'profiles', 'test')
  initProfile(dir, ['test-bundle'])
  const bundle = join(dir, 'node_modules', 'test-bundle')
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(home, 'package.json'), '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'test-bundle', version: '1.0.0', orsus: { bundle: { patch: 'cordis.patch.yml' } } }))
  writeFileSync(join(bundle, 'cordis.patch.yml'), `- insert:\n    - id: editor\n      name: cordis:editor\n    - id: base-probe\n      name: ${PROBE}\n      config:\n        label: base\n        limit: 5\n`)
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  writeFileSync(join(dir, 'cordis.patch.yml'), homePatch)
  const profile: ProfileContext = {
    name: 'test', startedBundles: ['test-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlays: [], telemetryDisabledEnv: undefined,
  }
  const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (root) => {
    root.provide('profileContext', profile)
    Object.assign(root.loader.builtins, { editor: ConfigEditor })
  })
  live.ctx = ctx
  return { ctx, profile }
}

it('describes an entry without a plugin config as empty layers', async () => {
  const { ctx } = await fixture()
  const entry = ctx.configEditor.entries().find(row => row.options.id === 'editor')!
  expect(ctx.configEditor.describe(entry)).toMatchObject({ inherited: {}, override: {}, effective: {}, overriddenByHigherLayer: [] })
})

it('adds a second row beside existing patch items and skips override items when removing', async () => {
  const { ctx, profile } = await fixture('- id: base-probe\n  config:\n    label: !!js "\'mine\'"\n')
  await ctx.configEditor.addEntry({ id: 'server-a', name: PROBE, config: { label: 'a' } })
  await ctx.configEditor.addEntry({ id: 'server-b', name: PROBE, config: { label: 'b' } })
  await ctx.configEditor.removeEntry('server-a')
  expect([...ctx.configEditor.profileOwnedEntryIds()]).toEqual(['server-b'])
  const text = readFileSync(profile.patchPath, 'utf8')
  expect(text).toContain('id: server-b')
  expect(text).toContain('!!js')
  expect(text).not.toContain('server-a')
})

it('creates the profile patch when it is missing and runs inside the hot-reload exclusion', async () => {
  const { ctx, profile } = await fixture()
  rmSync(profile.patchPath)
  const exclusive = vi.fn(<T>(operation: () => Promise<T>) => operation())
  ctx.provide('hmr', { runExclusive: exclusive } as never)
  await ctx.configEditor.addEntry({ id: 'server-a', name: PROBE })
  expect(exclusive).toHaveBeenCalledOnce()
  expect(readFileSync(profile.patchPath, 'utf8')).toContain('id: server-a')
})

it('reports no profile-owned entry when the profile has no patch file', async () => {
  const { ctx, profile } = await fixture()
  rmSync(profile.patchPath)
  expect(ctx.configEditor.profileOwnedEntryIds().size).toBe(0)
})

it('refuses a profile patch that changes to an unreadable, malformed, or non-sequence file after validation', async () => {
  const swap = async (replace: (path: string) => void) => {
    const { ctx, profile } = await fixture()
    hooks.afterReconcile = () => { hooks.afterReconcile = undefined; replace(profile.patchPath) }
    return ctx.configEditor.addEntry({ id: 'a', name: PROBE })
  }
  await expect(swap((path) => { rmSync(path); mkdirSync(path) })).rejects.toThrow('EISDIR')
  await expect(swap((path) => { writeFileSync(path, 'key: value\n') })).rejects.toThrow('must be a YAML sequence')
  await expect(swap((path) => { writeFileSync(path, '- [unclosed\n') })).rejects.toThrow(/flow sequence/i)
})

it('describes an entry by its schema, layers and keys a higher layer overrides', async () => {
  const { ctx, profile } = await fixture('- id: base-probe\n  config:\n    label: mine\n    limit: 7\n')
  const entry = ctx.configEditor.entries().find(row => row.options.id === 'base-probe')!
  const description = ctx.configEditor.describe(entry)
  expect(description).toMatchObject({
    inherited: { label: 'base', limit: 5 }, override: { label: 'mine', limit: 7 }, effective: { label: 'mine', limit: 7 },
    overriddenByHigherLayer: [], profileOwned: false,
  })
  expect(description.schema).toMatchObject({ type: 'object' })
  // A command-line overlay beats the profile layer without changing the profile file.
  writeFileSync(profile.patchPath, readFileSync(profile.patchPath))
  const overlaid = { ...profile, overlays: [{ id: 'base-probe', config: { label: 'mine', limit: 99 } }] }
  Object.defineProperty(ctx.profileContext, 'overlays', { value: overlaid.overlays })
  expect(ctx.configEditor.describe(entry)).toMatchObject({ overriddenByHigherLayer: ['limit'], effective: { limit: 99 } })
})

it('adds a profile row that starts, refuses a taken id, and removes only rows the profile inserted', async () => {
  const { ctx, profile } = await fixture()
  await ctx.configEditor.addEntry({ id: 'server-a', name: PROBE, config: { label: 'a' } })
  expect(Reflect.get(ctx, 'probe_a')).toBe(true)
  expect(readFileSync(profile.patchPath, 'utf8')).toContain('id: server-a')
  const added = ctx.configEditor.entries().find(row => row.options.id === 'server-a')!
  expect(ctx.configEditor.describe(added).profileOwned).toBe(true)
  expect([...ctx.configEditor.profileOwnedEntryIds()]).toEqual(['server-a'])
  await expect(ctx.configEditor.addEntry({ id: 'server-a', name: PROBE })).rejects.toThrow('already in the composition')
  await expect(ctx.configEditor.addEntry({ id: 'base-probe', name: PROBE })).rejects.toThrow('already in the composition')
  await expect(ctx.configEditor.removeEntry('base-probe')).rejects.toThrow('inserted no entry')
  await ctx.configEditor.removeEntry('server-a')
  expect(ctx.configEditor.profileOwnedEntryIds().size).toBe(0)
  expect(Reflect.get(ctx, 'probe_a')).toBeUndefined()
  expect(ctx.configEditor.entries().some(row => row.options.id === 'server-a')).toBe(false)
  expect(readFileSync(profile.patchPath, 'utf8')).not.toContain('server-a')
})

it('keeps the profile patch as it was when a new row fails to start', async () => {
  const { ctx, profile } = await fixture()
  const before = readFileSync(profile.patchPath, 'utf8')
  await expect(ctx.configEditor.addEntry({ id: 'bad', name: './missing-plugin.mjs' })).rejects.toThrow()
  expect(readFileSync(profile.patchPath, 'utf8')).toBe(before)
  expect(ctx.configEditor.entries().some(row => row.options.id === 'bad')).toBe(false)
})

it('removes one of several rows a single patch item inserted and keeps the others', async () => {
  const { ctx, profile } = await fixture(`- insert:\n    - id: one\n      name: ${PROBE}\n      config:\n        label: one\n    - id: two\n      name: ${PROBE}\n      config:\n        label: two\n`)
  await ctx.configEditor.removeEntry('one')
  const text = readFileSync(profile.patchPath, 'utf8')
  expect(text).toContain('id: two')
  expect(text).not.toContain('id: one')
})
