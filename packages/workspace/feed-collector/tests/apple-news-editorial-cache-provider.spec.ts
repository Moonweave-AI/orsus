/** Synthetic native record-source fixtures; no actual News files, account state or access settings are opened. */
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { credentialKey, type CredentialRecord } from '@moonweaveai/orsus-credentials'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppleNewsCacheError } from '../src/apple-news-cache-types.ts'
import { AppleNewsEditorialCacheAccount, createAppleNewsEditorialCacheSystem, decodeAppleNewsEditorialStores,
  parseAppleNewsEditorialRecords, type AppleNewsEditorialCacheSystem } from '../src/apple-news-editorial-cache-provider.ts'
import fixture from './fixtures/apple-news-native/editorial-native.json' with { type: 'json' }
import { DECODER_LIMIT_MS, startOsascriptOnce } from './apple-news-osascript.ts'

vi.mock('node:os', async () => ({ ...await vi.importActual<typeof import('node:os')>('node:os'), userInfo: vi.fn() }))
startOsascriptOnce()
const limits = { maxBytes: 1_048_576, maxItems: 10, timeoutMs: DECODER_LIMIT_MS }
const signal = () => new AbortController().signal
const timestamp = '2026-01-02T03:04:05.000Z'
const decoded = { configs: [{ key: fixture.config.base.identifier, record: fixture.config }],
  lists: [{ key: fixture.list.base.identifier, record: fixture.list }] }
const top = parseAppleNewsEditorialRecords(decoded, 'top-stories', 10, timestamp)
const trending = parseAppleNewsEditorialRecords(decoded, 'trending', 10, timestamp)
const temporary: string[] = []
beforeEach(() => { vi.mocked(userInfo).mockImplementation(() => { throw new Error('Real OS account lookup forbidden in fixture tests') }) })
afterEach(async () => { vi.restoreAllMocks(); for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true }) })

function persistence() {
  const records = new Map<string, CredentialRecord>()
  return { records, store: {
    readRecord: vi.fn(async (key: string) => records.get(key)),
    modifyRecord: vi.fn(async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key)); if (next !== undefined) records.set(key, next)
      return records.get(key)
    }),
  } }
}
function carrier(): AppleNewsEditorialCacheSystem {
  return { available: () => true, scope: vi.fn(async () => 'synthetic-uid-container-records'), validate: vi.fn(async () => {}),
    read: vi.fn(async view => view === 'top-stories' ? top : trending) }
}
function html(id: string) {
  return new Response(`<meta property="og:type" content="article"><meta property="og:title" content="Publisher story">
    <meta property="og:description" content="Public synopsis"><meta name="apple-itunes-app" content="app-id=1066498020, app-argument=https://apple.news/${id}">`)
}
function articleFromRequest(url: string | URL | Request): string {
  return (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).split('/').at(-1) ?? ''
}
function account(system = carrier(), saved = persistence(), fetcher = vi.fn<typeof fetch>(async url => html(articleFromRequest(url))),
  lifetime = new AbortController()) {
  return { provider: new AppleNewsEditorialCacheAccount(saved.store, lifetime.signal, limits, system, fetcher),
    system, saved, fetcher, lifetime }
}

it('preserves the native Top Stories array and exact configured Trending reference order', () => {
  expect(top.articleIDs).toEqual(fixture.config.todayFeedTopStoriesArticleIDs)
  expect(top).not.toHaveProperty('listID')
  expect(trending.articleIDs).toEqual(fixture.list.article_IDs)
  expect(trending.listID).toBe(fixture.config.trendingArticleListID)
  expect(parseAppleNewsEditorialRecords(decoded, 'trending', 1, timestamp).articleIDs).toEqual([fixture.list.article_IDs[0]])
})
it('rejects wrong record types, key mismatches, missing references, deleted records and duplicate native IDs', () => {
  for (const record of [{ ...fixture.config, base: { ...fixture.config.base, record_type: 4 } },
    { ...fixture.config, base: { ...fixture.config.base, identifier: 'different-cache-key' } },
    { ...fixture.config, base: { ...fixture.config.base, deleted_from_cloud: true } },
    { ...fixture.config, todayFeedTopStoriesArticleIDs: ['https://example.org/article'] },
    { ...fixture.config, todayFeedTopStoriesArticleIDs: [...top.articleIDs, ...top.articleIDs] }]) {
    expect(() => parseAppleNewsEditorialRecords({ ...decoded, configs: [{ key: fixture.config.base.identifier, record }] }, 'top-stories', 10, timestamp)).toThrow()
  }
  expect(() => parseAppleNewsEditorialRecords({ ...decoded, lists: [] }, 'trending', 10, timestamp)).toThrow('empty')
  expect(() => parseAppleNewsEditorialRecords({ ...decoded, lists: [{ key: 'wrong-key', record: fixture.list }] }, 'trending', 10, timestamp)).toThrow('invalid-store')
})
it('reports multiple eligible cached configurations as ambiguous without guessing current region or selecting newest', () => {
  const other = { key: 'other-region-cache', record: { ...fixture.config, base: { ...fixture.config.base, identifier: 'other-region-cache' } } }
  expect(() => parseAppleNewsEditorialRecords({ ...decoded, configs: [...decoded.configs, other] }, 'top-stories', 10, timestamp)).toThrow('ambiguous-cache')
})
it('requires separate explicit editorial consent and publishes timestamped cache summaries without publication/body claims', async () => {
  const a = account()
  for (const purpose of ['saved', 'channel-cache', 'following-cache']) {
    a.saved.records.set(credentialKey('feed-collector', `apple-news-native-${purpose}`), { kind: 'grant', payload: { version: 1, revision: 'a'.repeat(64), scope: 'b'.repeat(64) } })
  }
  expect(await a.provider.connection()).toBe('disconnected')
  expect(await a.provider.read('top-stories', 10, signal(), 'other-purpose')).toBeUndefined()
  expect(a.system.scope).not.toHaveBeenCalled()
  expect(await a.provider.connect(signal())).toBe('connected')
  const key = await a.provider.accountKey(signal())
  const rows = await a.provider.read('trending', 10, signal(), key ?? '')
  expect(rows?.map(row => row.id)).toEqual(trending.articleIDs)
  expect(rows?.[0]?.summary).toContain(`Apple News cached configured Trending · local cache ${timestamp}`)
  expect(rows?.[0]?.summary).toContain('active region unverified')
  expect(rows?.[0]).not.toHaveProperty('publishedAt'); expect(rows?.[0]).not.toHaveProperty('content')
  expect(a.saved.records.size).toBe(4)
  expect(await a.provider.disconnect()).toBe(true)
  expect([...a.saved.records.values()].filter(value => value.kind === 'grant' && typeof value.payload === 'object' && value.payload && 'scope' in value.payload)).toHaveLength(3)
  a.provider.dispose()
})
it('restores the same independent revision after reconnect and restart, preserving old consent after failed replace or clear', async () => {
  const a = account(); await a.provider.connect(signal()); const key = await a.provider.accountKey(signal())
  expect(await a.provider.connect(signal())).toBe('connected'); expect(await a.provider.accountKey(signal())).toBe(key)
  vi.mocked(a.system.validate).mockRejectedValueOnce(new AppleNewsCacheError('ambiguous-cache'))
  expect(await a.provider.connect(signal())).toBe('ambiguous-cache'); expect(await a.provider.accountKey(signal())).toBe(key)
  a.saved.store.modifyRecord.mockRejectedValueOnce(new Error('storage failed'))
  await expect(a.provider.disconnect()).rejects.toThrow('storage'); expect(await a.provider.accountKey(signal())).toBe(key)
  a.lifetime.abort()
  const b = account(a.system, a.saved); expect(await b.provider.connection()).toBe('connected'); expect(await b.provider.accountKey(signal())).toBe(key)
  vi.mocked(b.system.scope).mockResolvedValue('different-container')
  expect(await b.provider.accountKey(signal())).toBeNull(); b.provider.dispose()
})
it('exposes permission and ambiguity failures without committing consent or fetching metadata', async () => {
  for (const code of ['permission-required', 'ambiguous-cache'] as const) {
    const a = account(); vi.mocked(a.system.scope).mockRejectedValue(new AppleNewsCacheError(code))
    expect(await a.provider.connect(signal())).toBe(code); expect(a.saved.records.size).toBe(0)
    expect(a.fetcher).not.toHaveBeenCalled(); a.provider.dispose()
  }
})
it('fences a native snapshot whose completion arrives after explicit revoke', async () => {
  const a = account(); await a.provider.connect(signal()); const key = await a.provider.accountKey(signal())
  let entered: () => void = () => {}; const waiting = new Promise<void>((resolve) => { entered = resolve })
  let release: () => void = () => {}; const barrier = new Promise<void>((resolve) => { release = resolve })
  vi.mocked(a.system.read).mockImplementation(async () => { entered(); await barrier; return top })
  const pending = a.provider.read('top-stories', 10, signal(), key ?? '')
  await waiting; await a.provider.disconnect(); release()
  expect(await pending).toBeUndefined(); expect(a.fetcher).not.toHaveBeenCalled(); a.provider.dispose()
})
it('fences the final credential snapshot after revoke and validates exact public share identity', async () => {
  const a = account(); await a.provider.connect(signal()); const key = await a.provider.accountKey(signal())
  let armed = false; let count = 0
  let entered: () => void = () => {}; const waiting = new Promise<void>((resolve) => { entered = resolve })
  let release: () => void = () => {}; const barrier = new Promise<void>((resolve) => { release = resolve })
  a.fetcher.mockImplementation(async (url) => { armed = true; return html(articleFromRequest(url)) })
  a.saved.store.readRecord.mockImplementation(async (name) => {
    const snapshot = a.saved.records.get(name)
    if (armed && ++count === 2) { entered(); await barrier }
    return snapshot
  })
  const pending = a.provider.read('top-stories', 10, signal(), key ?? '')
  await waiting; await a.provider.disconnect(); release(); expect(await pending).toBeUndefined(); a.provider.dispose()
  const b = account(); await b.provider.connect(signal()); b.fetcher.mockResolvedValue(html('A1111111111111111111111'))
  await expect(b.provider.read('top-stories', 10, signal(), await b.provider.accountKey(signal()) ?? '')).rejects.toThrow('failed'); b.provider.dispose()
})
it.skipIf(process.platform !== 'darwin')('decodes current native-written KVS format, clients, faultable records and ordered references', { timeout: 30_000 }, async () => {
  const config = Buffer.from(fixture.configData, 'base64'); const list = Buffer.from(fixture.listData, 'base64')
  expect(await decodeAppleNewsEditorialStores(config, list, limits, signal())).toEqual(decoded)
  const wrongVersion = Buffer.from(config); wrongVersion[3] = 8
  await expect(decodeAppleNewsEditorialStores(wrongVersion, list, limits, signal())).rejects.toThrow('invalid-store')
  await expect(decodeAppleNewsEditorialStores(Buffer.from([255]), list, limits, signal())).rejects.toThrow('invalid-store')
})

async function nativeFixture() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'orsus-news-editorial-fixture-'))); temporary.push(base)
  const home = join(base, 'home'); const cache = join(home, 'Library', 'Containers', 'com.apple.news', 'Data', 'Library', 'Caches')
  const directory = join(cache, 'fixture-production'); await mkdir(directory, { recursive: true, mode: 0o700 })
  const config = join(directory, 'for-you-config-record-source'); const list = join(directory, 'article-list-record-source')
  await writeFile(config, Buffer.from(fixture.configData, 'base64'), { mode: 0o600 })
  await writeFile(list, Buffer.from(fixture.listData, 'base64'), { mode: 0o600 })
  const uid = process.getuid?.(); if (uid === undefined) throw new Error('POSIX fixture required')
  vi.mocked(userInfo).mockReturnValue({ uid, gid: process.getgid?.() ?? uid, username: 'fixture', homedir: home, shell: '/bin/sh' })
  return { home, cache, directory, config, list }
}
it.skipIf(process.platform !== 'darwin')('reads only synthetic fixed-container files, keeps source bytes unchanged and retains scope through native atomic updates', { timeout: 30_000 }, async () => {
  const files = await nativeFixture(); const system = createAppleNewsEditorialCacheSystem(limits)
  const before = await readFile(files.config)
  const scope = await system.scope(signal()); await system.validate(signal())
  const snapshot = await system.read('trending', 2, signal())
  expect(snapshot.articleIDs).toEqual(trending.articleIDs)
  expect(new Date(snapshot.cacheModifiedAt).toISOString()).toBe(snapshot.cacheModifiedAt)
  expect(await readFile(files.config)).toEqual(before)
  await rename(files.config, files.config + '.previous'); await writeFile(files.config, before, { mode: 0o600 })
  expect(await system.scope(signal())).toBe(scope)
  await rename(files.directory, files.directory + '.previous'); await mkdir(files.directory, { mode: 0o700 })
  await writeFile(files.config, before, { mode: 0o600 })
  await writeFile(files.list, Buffer.from(fixture.listData, 'base64'), { mode: 0o600 })
  await expect(system.scope(signal())).rejects.toThrow('ambiguous-cache')
})
it.skipIf(process.platform !== 'darwin')('rejects unsafe links and ownership modes, ambiguous directories and total file bounds', { timeout: 30_000 }, async () => {
  const files = await nativeFixture(); const system = createAppleNewsEditorialCacheSystem(limits)
  await rename(files.config, files.config + '.outside'); await symlink(files.config + '.outside', files.config)
  await expect(system.scope(signal())).rejects.toThrow('scope-changed')
  await rm(files.config); await rename(files.config + '.outside', files.config); await chmod(files.config, 0o666)
  await expect(system.scope(signal())).rejects.toThrow('scope-changed')
  await chmod(files.config, 0o600)
  await expect(createAppleNewsEditorialCacheSystem({ ...limits, maxBytes: 100 }).read('trending', 1, signal())).rejects.toThrow('invalid-store')
})
