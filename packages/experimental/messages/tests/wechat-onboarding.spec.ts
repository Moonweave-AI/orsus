/** Fixed synthetic OS discovery and existing public-service responses exercise source selection transactions. */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import { Peer } from '@moonweaveai/orsus-client-connection'
import FeedController from '@moonweaveai/orsus-feed-collector'
import type { SettingsNamespace, SettingsPathOp } from '@moonweaveai/orsus-settings'
import type { WechatSetupCandidateId } from '@moonweaveai/orsus-feed-collector/types'
import type { RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import type { Config } from '../src/index.ts'
import type { NativeMessageEpoch } from '../src/capture-types.ts'
import { createWechatFeedOnboarding, type WechatOnboardingOptions } from '../src/wechat-onboarding.ts'

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'canti-wechat-onboarding-')))
  roots.push(home)
  const root = join(home, 'Documents/xwechat_files/wxid_fixture/db_storage')
  await mkdir(join(root, 'message'), { recursive: true })
  await writeFile(join(root, 'message/message_0.db'), 'metadata-only discovery must not open this file', { mode: 0 })
  const base: Config = { runtimeEnabled: false, home: '', accountIds: ['prior-account'], conversationIds: ['prior-conversation'],
    native: { executable: '', sha256: '', timeoutMs: 1000, maxInflight: 1, stopTimeoutMs: 1000 } }
  let config = structuredClone(base)
  const user: Record<string, unknown> = {}
  let revision = 0
  const epoch = brandString<NativeMessageEpoch>('synthetic-message-epoch')
  const controls = { available: true, writable: true, failAuthorization: false, captureBlocked: false,
    authorize: async () => {}, afterWrite: async () => {} }
  const writes: (readonly SettingsPathOp[])[] = []
  const settings: WechatOnboardingOptions['settings'] = {
    get writable() { return controls.writable },
    describe: () => [{ ns: brandString<SettingsNamespace>('messages'), autoGenerate: false, schema: {}, value: config,
      user, revision, applies: 'live' }],
    mutate: vi.fn<WechatOnboardingOptions['settings']['mutate']>(async (namespace, ops, expectedRevision) => {
      expect(namespace).toBe('messages')
      if (expectedRevision !== revision) throw Object.assign(new Error('Conflict'), { code: 'SETTINGS_CONFLICT' })
      writes.push(structuredClone(ops))
      for (const op of ops) {
        const field = op.path[0]
        if (!field || op.path.length !== 1) throw new Error('Only exact source configuration fields are expected')
        if (op.op === 'set') user[field] = structuredClone(op.value)
        else Reflect.deleteProperty(user, field)
      }
      config = structuredClone(base)
      for (const [field, value] of Object.entries(user)) Reflect.set(config, field, value)
      revision++
      await controls.afterWrite()
    }),
  }
  const runtime: WechatOnboardingOptions['runtime'] = {
    refresh: vi.fn(async () => {}),
    health: vi.fn<WechatOnboardingOptions['runtime']['health']>(async () => ({ runtime: 'ready', epoch, sources: (config.wechatSources ?? []).map(source => ({
      id: source.id, enabled: source.enabled, state: controls.captureBlocked ? 'blocked' : source.enabled ? 'waiting' : 'paused', observations: 1,
      lastSuccessMs: '1', error: null })) })),
    authorizeWechatCandidate: vi.fn(async () => {
      await controls.authorize()
      if (controls.failAuthorization) throw new Error('Existing native credentials are unavailable')
    }),
    wechatArticleFeedAvailable: () => controls.available && config.runtimeEnabled === true
      && (config.wechatArticleSourceId !== undefined
        ? config.wechatSources?.some(source => source.enabled && source.id === config.wechatArticleSourceId) === true
        : config.wechatSources?.filter(source => source.enabled).length === 1),
    wechatArticleAccountKey: vi.fn(async () => controls.available ? 'verified-native-article-scope' : null),
  }
  const lifetime = new AbortController()
  const options: WechatOnboardingOptions = { platform: 'darwin', osHome: home, storageHome: join(home, 'orsus-messages'),
    namespace: 'messages', settings, config: () => config, runtime, lifetime: lifetime.signal,
    assets: { service: { executable: '/synthetic-bundle/message-service', sha256: 'a'.repeat(64) },
      reader: { executable: '/synthetic-bundle/wechat-scan', sha256: 'b'.repeat(64) } },
    sourceDefaults: () => ({ intervalMs: 5000, timeoutMs: 5000, checkIntervalMs: 1,
      maxTextBytes: 1024, batchRows: 10, batchBytes: 2048, watchIntervalMs: 500, media: { max_bytes: 1024, max_pixels: 1000 } }) }
  const provider = createWechatFeedOnboarding(options)
  async function candidate() {
    const state = await provider.discover(new AbortController().signal)
    if (state.status !== 'ready' || !state.candidates[0]) throw new Error('Missing synthetic account')
    return state.candidates[0].id
  }
  return { provider, options, settings, runtime, controls, writes, user, base, root, lifetime, candidate,
    config: () => config, externalChange: () => { config = Object.assign({}, config, { conversationIds: ['new-owner-grant'] }); revision++ } }
}

it('discovers only opaque candidate labels without authorizing or changing a profile', async () => {
  const f = await fixture()
  const state = await f.provider.discover(new AbortController().signal)
  expect(state).toMatchObject({ status: 'ready', candidates: [{ label: 'wxid_fixture' }] })
  expect(JSON.stringify(state)).not.toContain(f.root)
  expect(state).not.toHaveProperty('connected')
  expect(f.settings.mutate).not.toHaveBeenCalled()
  expect(f.runtime.authorizeWechatCandidate).not.toHaveBeenCalled()
})

it('selects only a current fixed-location candidate and connects only after the native article key is verified', async () => {
  const f = await fixture()
  const id = await f.candidate()
  expect(await f.provider.connect(brandString<WechatSetupCandidateId>('stale-candidate'), new AbortController().signal))
    .toEqual({ status: 'unavailable', reason: 'profile-conflict' })
  expect(f.settings.mutate).not.toHaveBeenCalled()
  const state = await f.provider.connect(id, new AbortController().signal)
  expect(state).toMatchObject({ status: 'ready', connected: id })
  expect(f.config()).toMatchObject({ runtimeEnabled: true, home: f.options.storageHome,
    accountIds: ['prior-account', 'wxid_fixture'], conversationIds: ['prior-conversation'],
    wechatSources: [{ root: f.root, accountId: 'wxid_fixture', enabled: true, readerExecutable: '', readerSha256: '' }] })
  expect(f.runtime.authorizeWechatCandidate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    root: f.root, accountId: 'wxid_fixture', enabled: false, readerExecutable: '/synthetic-bundle/wechat-scan', readerSha256: 'b'.repeat(64) }),
  f.options.storageHome, expect.any(AbortSignal))
  expect(f.settings.mutate).toHaveBeenCalledTimes(1)
  expect(f.runtime.wechatArticleAccountKey).toHaveBeenCalled()
})

it('leaves the previous profile unchanged when existing supported authorization is unavailable', async () => {
  const f = await fixture()
  const id = await f.candidate()
  f.controls.failAuthorization = true
  expect(await f.provider.connect(id, new AbortController().signal)).toEqual({ status: 'unavailable', reason: 'needs-supported-authorization' })
  expect(f.config()).toEqual(f.base)
  expect(f.runtime.wechatArticleAccountKey).not.toHaveBeenCalled()
  expect(f.settings.mutate).not.toHaveBeenCalled()
})

it('does not write or authorize from a read-only profile or an absent bundled runtime', async () => {
  const f = await fixture()
  const id = await f.candidate()
  f.controls.writable = false
  expect(await f.provider.connect(id, new AbortController().signal)).toEqual({ status: 'unavailable', reason: 'profile-read-only' })
  const missing = createWechatFeedOnboarding({ ...f.options, assets: undefined })
  expect(await missing.discover(new AbortController().signal)).toEqual({ status: 'unavailable', reason: 'native-runtime-missing' })
  expect(f.settings.mutate).not.toHaveBeenCalled()
})

it('does not equate successful management calls or native readiness with an authorized article key', async () => {
  const f = await fixture()
  const id = await f.candidate()
  f.controls.available = false
  f.controls.captureBlocked = true
  expect(await f.provider.connect(id, new AbortController().signal))
    .toEqual({ status: 'unavailable', reason: 'configured-not-connected' })
  expect(f.runtime.authorizeWechatCandidate).toHaveBeenCalledTimes(1)
  expect(f.settings.mutate).toHaveBeenCalledTimes(1)
  expect(f.config().wechatSources?.[0]?.enabled).toBe(true)
})

it('refuses a candidate replaced by a symlink before selection and retains the prior profile', async () => {
  const f = await fixture()
  const id = await f.candidate()
  await rm(f.root, { recursive: true })
  const elsewhere = join(f.options.osHome, 'unselected-root')
  await mkdir(join(elsewhere, 'message'), { recursive: true })
  await symlink(elsewhere, f.root)
  expect(await f.provider.connect(id, new AbortController().signal)).toEqual({ status: 'unavailable', reason: 'no-local-account' })
  expect(f.settings.mutate).not.toHaveBeenCalled()
})

it('leaves no durable staging when precommit authorization is cancelled and rejects concurrent connects', async () => {
  const f = await fixture()
  const id = await f.candidate()
  const started = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  f.controls.authorize = async () => { started.resolve(undefined); await release.promise }
  const controller = new AbortController()
  const pending = f.provider.connect(id, controller.signal)
  const outcome = expect(pending).rejects.toThrow()
  await started.promise
  expect(await f.provider.connect(id, new AbortController().signal)).toEqual({ status: 'unavailable', reason: 'profile-conflict' })
  controller.abort()
  release.resolve(undefined)
  await outcome
  expect(f.config()).toEqual(f.base)
})

it('preserves concurrent owner settings edits when candidate authorization fails', async () => {
  const f = await fixture()
  const id = await f.candidate()
  f.controls.authorize = async () => { f.externalChange(); throw Object.assign(new Error('Profile changed'), { code: 'scope_denied' }) }
  expect(await f.provider.connect(id, new AbortController().signal)).toEqual({ status: 'unavailable', reason: 'profile-conflict' })
  expect(f.config().conversationIds).toEqual(['new-owner-grant'])
})

it('does not adopt a newer concurrent edit as its own configuration revision', async () => {
  const f = await fixture()
  const id = await f.candidate()
  f.controls.afterWrite = async () => { f.externalChange() }
  expect(await f.provider.connect(id, new AbortController().signal))
    .toEqual({ status: 'unavailable', reason: 'profile-conflict' })
  expect(f.config().conversationIds).toEqual(['new-owner-grant'])
})

it('reports missing supported authorization after a precommit deadline without changing the profile', async () => {
  const f = await fixture()
  const id = await f.candidate()
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  f.controls.authorize = async () => { deadline.abort(new DOMException('Authorization deadline', 'TimeoutError')) }
  expect(await f.provider.connect(id, new AbortController().signal))
    .toEqual({ status: 'unavailable', reason: 'needs-supported-authorization' })
  expect(f.config()).toEqual(f.base)
})

it('keeps a completed selection when the caller cancels after the configuration commit', async () => {
  const f = await fixture()
  const id = await f.candidate()
  const caller = new AbortController()
  f.controls.afterWrite = async () => { caller.abort() }
  expect(await f.provider.connect(id, caller.signal)).toMatchObject({ status: 'ready', connected: id })
  expect(f.settings.mutate).toHaveBeenCalledTimes(1)
  expect(f.config().wechatArticleSourceId).toBe(f.config().wechatSources?.[0]?.id)
})

it('selects the article source without disabling previously enabled account captures', async () => {
  const f = await fixture()
  const prior = { ...f.options.sourceDefaults(), id: 'prior-capture', root: join(f.options.osHome, 'prior-db'),
    accountId: 'prior-account', readerExecutable: '', readerSha256: '', enabled: true }
  await f.settings.mutate('messages', [{ op: 'set', path: ['wechatSources'], value: [prior] }], 0)
  const id = await f.candidate()
  expect(await f.provider.connect(id, new AbortController().signal)).toMatchObject({ status: 'ready', connected: id })
  expect(f.config().wechatSources?.[0]).toEqual(prior)
  expect(f.config().wechatSources).toHaveLength(2)
  expect(f.config().wechatArticleSourceId).toBe(f.config().wechatSources?.[1]?.id)
})

it.each([false, true])('routes Host discovery and selection through the actual provider with missing prior authorization=%s', async (missing) => {
  const f = await fixture()
  f.controls.failAuthorization = missing
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'connectWechatFeedAccount', args: {} },
    service: 'feedController', signal, uplink: async function* () {} }
  ctx.provide('wechatFeedOnboarding', f.provider)
  const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
  try {
    const discovered = await host.discoverWechatFeedAccounts(signal)
    if (discovered.status !== 'ready' || !discovered.candidates[0]) throw new Error('Missing Host synthetic candidate')
    expect(JSON.stringify(discovered)).not.toContain(f.root)
    const result = await host.connectWechatFeedAccount(discovered.candidates[0].id, signal)
    expect(result).toMatchObject(missing ? { status: 'unavailable', reason: 'needs-supported-authorization' }
      : { status: 'ready', connected: discovered.candidates[0].id })
    expect(f.runtime.authorizeWechatCandidate).toHaveBeenCalledTimes(1)
    expect(f.settings.mutate).toHaveBeenCalledTimes(missing ? 0 : 1)
    if (missing) expect(f.config()).toEqual(f.base)
  } finally { await peer.dispose(); await ctx.fiber.dispose() }
})
