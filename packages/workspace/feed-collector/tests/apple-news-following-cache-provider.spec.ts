/** Selected local following-cache fixtures never read a real News file or cloud account. */
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { userInfo, tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@moonweaveai/orsus-brand'
import { credentialKey, type CredentialRecord } from '@moonweaveai/orsus-credentials'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppleNewsCacheError, type AppleNewsCacheSystem, type AppleNewsChannelId } from '../src/apple-news-cache-provider.ts'
import type { AppleNewsArticleId } from '../src/apple-news-native-provider.ts'
import { AppleNewsCachedFollowingAccount, AppleNewsNotFollowedError, createAppleNewsFollowingCacheSystem,
  decodeAppleNewsFollowingStore, parseAppleNewsFollowingMembership,
  type AppleNewsFollowingCacheSystem } from '../src/apple-news-following-cache-provider.ts'
import { DECODER_LIMIT_MS, startOsascriptOnce } from './apple-news-osascript.ts'

vi.mock('node:os', async () => ({ ...await vi.importActual<typeof import('node:os')>('node:os'), userInfo: vi.fn() }))
startOsascriptOnce()
const limits = { maxBytes: 1_048_576, maxItems: 10, timeoutMs: DECODER_LIMIT_MS }
const channel = brandString<AppleNewsChannelId>('Tabcdefghijklmnopqrstuv')
const article = brandString<AppleNewsArticleId>('Aabcdefghijklmnopqrstuv')
const signal = () => new AbortController().signal
const temporary: string[] = []

beforeEach(() => { vi.mocked(userInfo).mockImplementation(() => { throw new Error('Real OS account lookup forbidden in fixture tests') }) })
afterEach(async () => { vi.restoreAllMocks(); for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true }) })

function persistence() {
  const records = new Map<string, CredentialRecord>()
  return { records, store: {
    readRecord: vi.fn(async (key: string) => records.get(key)),
    modifyRecord: vi.fn(async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const value = await update(records.get(key)); if (value !== undefined) records.set(key, value)
      return records.get(key)
    }),
  } }
}
function cache(): AppleNewsCacheSystem {
  return { available: () => true, scope: vi.fn(async () => 'fixture-cache'), validate: vi.fn(async () => {}),
    read: vi.fn(async () => [{ articleID: article, feedID: channel, sourceChannelID: channel, order: '100' }]) }
}
function following(): AppleNewsFollowingCacheSystem {
  return { available: () => true, scope: vi.fn(async () => 'fixture-following-directory'), read: vi.fn(async () => [channel]) }
}
function metadata(): Response {
  return new Response(`<meta property="og:type" content="article"><meta property="og:title" content="Followed publisher story">
    <meta property="og:description" content="Native cached synopsis">
    <meta name="apple-itunes-app" content="app-id=1066498020, app-argument=https://apple.news/${article}">`)
}
function account(native = following(), saved = persistence(), fetcher = vi.fn<typeof fetch>(async () => metadata()),
  lifetime = new AbortController()) {
  const cached = cache()
  return { provider: new AppleNewsCachedFollowingAccount(saved.store, lifetime.signal, limits, cached, native, fetcher),
    native, saved, fetcher, lifetime, cached }
}

it('requires native type0 and exact subscription/tag identity rather than a local-follow substitute', () => {
  const valid = { key: `tag-${channel}-subscription`, tagID: channel, type: 0, order: '1' }
  expect(parseAppleNewsFollowingMembership([valid])).toEqual([channel])
  for (const value of [{ ...valid, type: 2 }, { ...valid, key: `tag-${channel}` }, { ...valid, tagID: article },
    { ...valid, order: '1.2' }, { ...valid, tagID: `https://apple.news/${channel}` }]) {
    expect(() => parseAppleNewsFollowingMembership([value])).toThrow('invalid-store')
  }
  expect(() => parseAppleNewsFollowingMembership([valid, valid])).toThrow('invalid-store')
})
it('does not authorize following with Saved or direct-channel grants and reads only an explicitly selected followed channel', async () => {
  const a = account()
  for (const purpose of ['apple-news-native-saved', 'apple-news-native-channel-cache']) {
    a.saved.records.set(credentialKey('feed-collector', purpose), { kind: 'grant', payload: {
      version: 1, revision: 'a'.repeat(64), scope: 'b'.repeat(64) } })
  }
  expect(await a.provider.connection()).toBe('disconnected')
  expect(await a.provider.read(channel, 1, signal(), 'no-following-grant')).toBeUndefined()
  expect(a.native.scope).not.toHaveBeenCalled(); expect(a.native.read).not.toHaveBeenCalled()
  expect(await a.provider.connect(signal())).toBe('connected')
  const key = await a.provider.accountKey(signal())
  const rows = await a.provider.read(`https://apple.news/${channel}`, 1, signal(), key ?? '')
  expect(rows?.[0]).toMatchObject({ id: article, summary: `Apple News cached following channel · ${channel}\nNative cached synopsis` })
  expect(a.cached.read).toHaveBeenCalledWith(channel, 1, expect.any(AbortSignal))
  expect(a.saved.records.size).toBe(3)
  a.provider.dispose()
})
it('retains its separate revision across reconnect and restart and clears only its own consent', async () => {
  const a = account(); await a.provider.connect(signal()); const key = await a.provider.accountKey(signal())
  expect(await a.provider.connect(signal())).toBe('connected'); expect(await a.provider.accountKey(signal())).toBe(key)
  a.lifetime.abort()
  const b = account(a.native, a.saved)
  expect(await b.provider.connection()).toBe('connected'); expect(await b.provider.accountKey(signal())).toBe(key)
  expect(await b.provider.disconnect()).toBe(true); expect(await b.provider.accountKey(signal())).toBeNull()
  expect(await b.provider.read(channel, 1, signal(), key ?? '')).toBeUndefined()
  b.provider.dispose()
})
it('rejects a channel absent from native following before any article request and rejects a concurrent unfollow', async () => {
  const a = account(); await a.provider.connect(signal()); const key = await a.provider.accountKey(signal())
  vi.mocked(a.native.read).mockResolvedValueOnce([])
  await expect(a.provider.read(channel, 1, signal(), key ?? '')).rejects.toBeInstanceOf(AppleNewsNotFollowedError)
  expect(a.fetcher).not.toHaveBeenCalled()
  vi.mocked(a.native.read).mockResolvedValueOnce([channel]).mockResolvedValueOnce([])
  await expect(a.provider.read(channel, 1, signal(), key ?? '')).rejects.toBeInstanceOf(AppleNewsNotFollowedError)
  a.provider.dispose()
})
it('fences a completed article read while the final native membership snapshot is delayed past disconnect', async () => {
  const a = account(); await a.provider.connect(signal()); const key = await a.provider.accountKey(signal())
  let count = 0
  let entered: () => void = () => {}; let release: () => void = () => {}
  const waiting = new Promise<void>((resolve) => { entered = resolve })
  const barrier = new Promise<void>((resolve) => { release = resolve })
  vi.mocked(a.native.read).mockImplementation(async () => { if (++count === 2) { entered(); await barrier }; return [channel] })
  const read = a.provider.read(channel, 1, signal(), key ?? '')
  await waiting; expect(await a.provider.disconnect()).toBe(true); release()
  expect(await read).toBeUndefined(); expect(await a.provider.accountKey(signal())).toBeNull()
  a.provider.dispose()
})
it('preserves the prior consent on permission or failed credential replacement and does not report a failed clear as success', async () => {
  const a = account(); await a.provider.connect(signal()); const key = await a.provider.accountKey(signal())
  vi.mocked(a.native.read).mockRejectedValueOnce(new AppleNewsCacheError('permission-required'))
  expect(await a.provider.connect(signal())).toBe('permission-required'); expect(await a.provider.accountKey(signal())).toBe(key)
  a.saved.store.modifyRecord.mockRejectedValueOnce(new Error('storage failed'))
  await expect(a.provider.disconnect()).rejects.toThrow('storage'); expect(await a.provider.accountKey(signal())).toBe(key)
  vi.mocked(a.native.scope).mockResolvedValue('replaced-OS-store')
  expect(await a.provider.accountKey(signal())).toBeNull(); a.provider.dispose()
})

async function fixtureBytes(): Promise<Buffer> {
  const value: unknown = JSON.parse(await readFile(new URL('./fixtures/apple-news-native/subscriptions-native.json', import.meta.url), 'utf8'))
  if (!value || typeof value !== 'object' || !('data' in value) || typeof value.data !== 'string') throw new Error('Synthetic fixture missing')
  return Buffer.from(value.data, 'base64')
}
it.skipIf(process.platform !== 'darwin')('decodes current native-written following dictionaries and excludes muted sources', { timeout: 30_000 }, async () => {
  expect(await decodeAppleNewsFollowingStore(await fixtureBytes(), limits, signal())).toEqual([channel])
  await expect(decodeAppleNewsFollowingStore(Buffer.from([255]), limits, signal())).rejects.toThrow('invalid-store')
})
it.skipIf(process.platform !== 'darwin')('reads only a synthetic fixed store, retaining directory identity through native atomic file updates', { timeout: 30_000 }, async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'orsus-following-fixture-'))); temporary.push(base)
  const home = join(base, 'home')
  const directory = join(home, 'Library', 'Containers', 'com.apple.news', 'Data', 'Library', 'Application Support',
    'com.apple.news', 'com.apple.news.public-com.apple.news.private-production')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const file = join(directory, 'subscriptions'); const bytes = await fixtureBytes(); await writeFile(file, bytes, { mode: 0o600 })
  const uid = process.getuid?.(); if (uid === undefined) throw new Error('POSIX fixture required')
  vi.mocked(userInfo).mockReturnValue({ uid, gid: process.getgid?.() ?? uid, username: 'fixture', homedir: home, shell: '/bin/sh' })
  const system = createAppleNewsFollowingCacheSystem(limits); const scope = await system.scope(signal())
  expect(await system.read(signal())).toEqual([channel]); expect(await readFile(file)).toEqual(bytes)
  await writeFile(file + '.new', bytes, { mode: 0o600 }); await rename(file + '.new', file)
  expect(await system.scope(signal())).toBe(scope)
  await rename(file, file + '.old'); await symlink(file + '.old', file)
  await expect(system.read(signal())).rejects.toThrow()
  await rm(file); await rename(file + '.old', file); await chmod(file, 0o666)
  await expect(system.scope(signal())).rejects.toThrow('scope-changed')
})
