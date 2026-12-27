/** Actual Settings transactions retain the prior effective grants when a source cannot be authorized. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import z from '@moonweaveai/schemastery'
import { brandString } from '@moonweaveai/orsus-brand'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { Config as configSchema, type Config } from '../src/index.ts'
import type { NativeMessageEpoch } from '../src/capture-types.ts'
import { createWechatFeedOnboarding, type WechatOnboardingOptions } from '../src/wechat-onboarding.ts'

function fields(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Missing synthetic configuration')
  return Object.fromEntries(Object.entries(value))
}

it('preserves omitted account grants when candidate authorization fails', async () => {
  const schema = z.object({ ...configSchema.dict, home: z.string().default('') }).required().volatile()
  const fixture = await configurationFixture({ schema, hmr: false })
  await fixture.ctx.fiber.dispose()
  const native = { executable: '', sha256: '', timeoutMs: 1000, maxInflight: 1, stopTimeoutMs: 1000 }
  const bundle = join(fixture.profile.dir, 'node_modules/test-bundle/cordis.patch.yml')
  const document: unknown = JSON.parse(await readFile(bundle, 'utf8'))
  if (!Array.isArray(document)) throw new Error('Invalid synthetic profile document')
  const first: unknown = document[0]
  if (typeof first !== 'object' || first === null || !('insert' in first) || !Array.isArray(first.insert)) {
    throw new Error('Missing synthetic profile entries')
  }
  const entries: readonly unknown[] = first.insert
  const row = entries.find(entry => typeof entry === 'object' && entry !== null && 'id' in entry && entry.id === 'first')
  if (typeof row !== 'object' || row === null) throw new Error('Missing synthetic profile entry')
  Reflect.set(row, 'config', { home: '', runtimeEnabled: false, native, accountIds: ['inherited-account'] })
  await writeFile(bundle, JSON.stringify(document))
  await writeFile(fixture.profile.patchPath, JSON.stringify([{ id: 'first', config: { home: '', runtimeEnabled: false, native } }]))
  const ctx = await fixture.start()
  const descriptor = () => ctx.settings.describe({ redactSecrets: true }).find(entry => entry.ns === 'first')
  const config = (): Config => {
    const accepted = configSchema(fields(descriptor()?.value)).get()
    return { ...accepted, accountIds: [...accepted.accountIds], conversationIds: [...accepted.conversationIds] }
  }
  expect(config().accountIds).toEqual([])
  expect(descriptor()?.base).toMatchObject({ accountIds: ['inherited-account'] })
  expect(descriptor()?.user).not.toHaveProperty('accountIds')
  const previous = structuredClone(config())
  const previousPatch = await readFile(fixture.profile.patchPath, 'utf8')
  const osHome = join(fixture.home, 'synthetic-os-home')
  const sourceRoot = join(osHome, 'Documents/xwechat_files/wxid_fixture/db_storage')
  await mkdir(join(sourceRoot, 'message'), { recursive: true })
  await writeFile(join(sourceRoot, 'message/message_0.db'), 'metadata-only fixture', { mode: 0 })
  const runtime: WechatOnboardingOptions['runtime'] = {
    health: async () => ({ runtime: 'ready', sources: [], epoch: brandString<NativeMessageEpoch>('synthetic-epoch') }),
    refresh: vi.fn(async () => {}),
    authorizeWechatCandidate: vi.fn(async () => { throw new Error('Existing source authorization unavailable') }),
    wechatArticleFeedAvailable: () => false, wechatArticleAccountKey: async () => null,
  }
  const provider = createWechatFeedOnboarding({ platform: 'darwin', namespace: 'first', osHome,
    storageHome: join(fixture.home, 'synthetic-messages'), config, settings: ctx.settings, runtime,
    assets: { service: { executable: '/synthetic/service', sha256: 'a'.repeat(64) },
      reader: { executable: '/synthetic/reader', sha256: 'b'.repeat(64) } }, lifetime: new AbortController().signal,
    sourceDefaults: () => ({ intervalMs: 5000, timeoutMs: 5000, checkIntervalMs: 1,
      maxTextBytes: 1024, batchRows: 10, batchBytes: 2048, watchIntervalMs: 500, media: { max_bytes: 1024, max_pixels: 1000 } }),
  })
  const discovered = await provider.discover(new AbortController().signal)
  if (discovered.status !== 'ready' || !discovered.candidates[0]) throw new Error('Missing synthetic account')
  expect(await provider.connect(discovered.candidates[0].id, new AbortController().signal))
    .toEqual({ status: 'unavailable', reason: 'needs-supported-authorization' })
  expect(runtime.authorizeWechatCandidate).toHaveBeenCalledOnce()
  expect(config()).toEqual(previous)
  expect(await readFile(fixture.profile.patchPath, 'utf8')).toBe(previousPatch)
  await ctx.fiber.dispose()
  const restarted = await fixture.start()
  const persisted = restarted.settings.describe().find(entry => entry.ns === 'first')?.value
  expect(configSchema(fields(persisted)).get().accountIds).toEqual([])
})
