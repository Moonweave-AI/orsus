/** Synthetic current News SQLite and OS-bundled codec fixtures never open a user's actual News container. */
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { brandString } from '@moonweaveai/orsus-brand'
import { credentialKey, type CredentialRecord } from '@moonweaveai/orsus-credentials'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { appleNewsChannelId, AppleNewsCachedChannelAccount, AppleNewsCacheError, createAppleNewsCacheSystem,
  decodeAppleNewsCacheBlobs, parseAppleNewsCachedItems, type AppleNewsCacheSystem, type AppleNewsChannelId } from '../src/apple-news-cache-provider.ts'
import { DECODER_LIMIT_MS, startOsascriptOnce } from './apple-news-osascript.ts'

vi.mock('node:os', async () => ({ ...await vi.importActual<typeof import('node:os')>('node:os'), userInfo: vi.fn() }))
startOsascriptOnce()
const limits = { maxBytes: 1_048_576, maxItems: 10, timeoutMs: DECODER_LIMIT_MS }
const channel = 'Tabcdefghijklmnopqrstuv'
const article = 'Aabcdefghijklmnopqrstuv'
// Produced by the installed News 12.1 NTPBFeedItem writer from these four synthetic fields.
const encoded = Buffer.from('AhdUYWJjZGVmZ2hpamtsbW5vcHFyc3R1dgoXQWFiY2RlZmdoaWprbG1ub3BxcnN0dXYQZDoXVGFiY2RlZmdoaWprbG1ub3BxcnN0dXY=', 'base64')
const dictionary = { feed_ID: channel, source_channel_ID: channel, article_ID: article, order: 100 }
const item = { feedID: brandString<AppleNewsChannelId>(channel), sourceChannelID: brandString<AppleNewsChannelId>(channel),
  articleID: brandString<import('../src/apple-news-native-provider.ts').AppleNewsArticleId>(article), order: '100' }
const signal = () => new AbortController().signal
const temporary: string[] = []

beforeEach(() => { vi.mocked(userInfo).mockImplementation(() => { throw new Error('Real OS account lookup forbidden in fixture tests') }) })
afterEach(async () => { vi.restoreAllMocks(); for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true }) })

function persistence() {
  const records = new Map<string, CredentialRecord>()
  const store = {
    readRecord: vi.fn(async (key: string) => records.get(key)),
    modifyRecord: vi.fn(async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key)); if (next !== undefined) records.set(key, next)
      return records.get(key)
    }),
  }
  return { records, store }
}
function carrier(): AppleNewsCacheSystem {
  return { available: () => true, scope: vi.fn(async () => 'fixture-uid-container-db'), validate: vi.fn(async () => {}), read: vi.fn(async () => [item]) }
}
function publicMetadata(id = article): Response {
  return new Response(`<meta property="og:type" content="article"><meta property="og:title" content="Publisher story">
    <meta property="og:description" content="Publisher synopsis"><meta name="apple-itunes-app" content="app-id=1066498020, app-argument=https://apple.news/${id}">`)
}
function account(system = carrier(), saved = persistence(), fetcher = vi.fn<typeof fetch>(async () => publicMetadata()),
  lifetime = new AbortController()) {
  return { provider: new AppleNewsCachedChannelAccount(saved.store, lifetime.signal, limits, system, fetcher),
    system, saved, fetcher, lifetime }
}

it('accepts only native channel IDs and exact first-party channel share links', () => {
  expect(appleNewsChannelId(channel)).toBe(channel)
  expect(appleNewsChannelId(`https://apple.news/${channel}`)).toBe(channel)
  for (const value of [article, 'Reuters', `https://example.org/${channel}`, `https://apple.news/${channel}?x=1`, `https://name@apple.news/${channel}`]) {
    expect(appleNewsChannelId(value)).toBeUndefined()
  }
})
it('rejects mixed channel, native order, duplicate and blocked-storefront rows instead of publishing a partial stream', () => {
  const id = appleNewsChannelId(channel)
  if (!id) throw new Error('Synthetic channel missing')
  expect(parseAppleNewsCachedItems([dictionary], id, ['100'])).toEqual([item])
  for (const value of [{ ...dictionary, source_channel_ID: 'T1111111111111111111111' }, { ...dictionary, feed_ID: article },
    { ...dictionary, order: 99 }, { ...dictionary, is_from_blocked_storefront: true }, {}]) {
    expect(() => parseAppleNewsCachedItems([value], id, ['100'])).toThrow('invalid-store')
  }
  expect(() => parseAppleNewsCachedItems([dictionary, dictionary], id, ['100', '100'])).toThrow('invalid-store')
  expect(() => parseAppleNewsCachedItems([dictionary], id, [])).toThrow('invalid-store')
})
it('does not touch native files until the separate cache grant, and preserves native ID and summary scope', async () => {
  const a = account()
  a.saved.records.set(credentialKey('feed-collector', 'apple-news-native-saved'), { kind: 'grant', payload: { version: 1, revision: 'a'.repeat(64), scope: 'b'.repeat(64) } })
  expect(await a.provider.connection()).toBe('disconnected')
  expect(await a.provider.read(channel, 1, signal(), 'no-cache-grant')).toBeUndefined()
  expect(a.system.scope).not.toHaveBeenCalled()
  expect(await a.provider.connect(signal())).toBe('connected')
  const key = await a.provider.accountKey(signal())
  const rows = await a.provider.read(`https://apple.news/${channel}`, 1, signal(), key ?? '')
  expect(rows).toEqual([{ id: article, title: 'Publisher story', url: `https://apple.news/${article}`, summary: `Apple News cached channel · ${channel}\nPublisher synopsis` }])
  expect(a.system.read).toHaveBeenCalledWith(channel, 1, expect.any(AbortSignal))
  expect(a.saved.records.size).toBe(2)
  expect(a.fetcher.mock.calls[0]?.[1]?.redirect).toBe('error')
  a.provider.dispose()
})
it('recovers the same cache revision after reconnect and restart, and revokes only cache consent', async () => {
  const a = account(); expect(await a.provider.connect(signal())).toBe('connected')
  const key = await a.provider.accountKey(signal())
  expect(await a.provider.connect(signal())).toBe('connected')
  expect(await a.provider.accountKey(signal())).toBe(key)
  a.lifetime.abort()
  expect(await a.provider.accountKey(signal())).toBeNull()
  const b = account(a.system, a.saved)
  expect(await b.provider.connection()).toBe('connected')
  expect(await b.provider.accountKey(signal())).toBe(key)
  expect(await b.provider.read(channel, 1, signal(), key ?? '')).toHaveLength(1)
  expect(await b.provider.disconnect()).toBe(true)
  expect(await b.provider.accountKey(signal())).toBeNull()
  expect(await b.provider.read(channel, 1, signal(), key ?? '')).toBeUndefined()
  b.provider.dispose()
})
it('preserves the old cache grant after failed replace or clear and exposes system permission requirements', async () => {
  const a = account(); await a.provider.connect(signal()); const key = await a.provider.accountKey(signal())
  vi.mocked(a.system.validate).mockRejectedValueOnce(new AppleNewsCacheError('permission-required'))
  expect(await a.provider.connect(signal())).toBe('permission-required')
  expect(await a.provider.accountKey(signal())).toBe(key)
  a.saved.store.modifyRecord.mockRejectedValueOnce(new Error('private store failed'))
  await expect(a.provider.disconnect()).rejects.toThrow('storage')
  expect(await a.provider.accountKey(signal())).toBe(key)
  vi.mocked(a.system.scope).mockResolvedValue('replaced-db')
  expect(await a.provider.accountKey(signal())).toBeNull()
  a.provider.dispose()
})
it('retains a committed grant when only the caller cancels after the atomic write', async () => {
  const saved = persistence(); const caller = new AbortController(); const original = saved.store.modifyRecord
  saved.store.modifyRecord = vi.fn(async (key, update) => { const snapshot = await original(key, update); caller.abort(); return snapshot })
  const a = account(carrier(), saved)
  expect(await a.provider.connect(caller.signal)).toBe('connected')
  expect(await a.provider.connection()).toBe('connected')
  a.provider.dispose()
})
it('fences pending metadata when disconnect completes and rejects mismatched public article identity', async () => {
  let release: (value: Response) => void = () => { throw new Error('Metadata not requested') }
  let started: () => void = () => {}
  const ready = new Promise<void>((resolve) => { started = resolve })
  const fetcher = vi.fn<typeof fetch>(async () => { started(); return new Promise((resolve) => { release = resolve }) })
  const a = account(carrier(), persistence(), fetcher)
  await a.provider.connect(signal()); const key = await a.provider.accountKey(signal())
  const read = a.provider.read(channel, 1, signal(), key ?? '')
  await ready; await a.provider.disconnect(); release(publicMetadata())
  expect(await read).toBeUndefined()
  a.provider.dispose()
  const b = account(carrier(), persistence(), vi.fn<typeof fetch>(async () => publicMetadata('A1111111111111111111111')))
  await b.provider.connect(signal())
  await expect(b.provider.read(channel, 1, signal(), await b.provider.accountKey(signal()) ?? '')).rejects.toThrow('failed')
  b.provider.dispose()
})
it('returns authoritative disconnected after a late committed connect reply races with revocation', async () => {
  const saved = persistence()
  let committed: () => void = () => {}
  const written = new Promise<void>((resolve) => { committed = resolve })
  let release: () => void = () => {}
  const barrier = new Promise<void>((resolve) => { release = resolve })
  const original = saved.store.modifyRecord
  saved.store.modifyRecord = vi.fn(async (key, update) => {
    const snapshot = await original(key, update)
    if (snapshot?.kind === 'grant' && typeof snapshot.payload === 'object' && snapshot.payload && 'scope' in snapshot.payload) {
      committed(); await barrier
    }
    return snapshot
  })
  const a = account(carrier(), saved)
  const connect = a.provider.connect(signal())
  await written; expect(await a.provider.disconnect()).toBe(true); release()
  expect(await connect).toBe('disconnected')
  expect(await a.provider.connection()).toBe('disconnected')
  a.provider.dispose()
})

async function fixtureDatabase() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'orsus-news-cache-fixture-'))); temporary.push(base)
  const home = join(base, 'home')
  const directory = join(home, 'Library', 'Containers', 'com.apple.news', 'Data', 'Library', 'Caches', 'fixture-production')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, 'feeddatabase')
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE metadata (last_feed_lookup_id INTEGER, last_feed_item_id INTEGER);
    CREATE TABLE feed (feed_id STRING PRIMARY KEY, lookup_id INTEGER, refreshed_from_order INTEGER, refreshed_to_order INTEGER, fetched_ranges BLOB);
    CREATE TABLE feed_item_lookup (feed_lookup_id INTEGER, feed_item_order INTEGER, feature INTEGER);
    CREATE TABLE feed_item (id INTEGER PRIMARY KEY, encoded BLOB);
    CREATE UNIQUE INDEX index_feed_item_lookup ON feed_item_lookup (feed_lookup_id, feed_item_order, feature);
    INSERT INTO feed VALUES ('${channel}', 1, 101, 0, NULL);
    INSERT INTO feed_item_lookup VALUES (1,100,0);`)
  db.prepare('INSERT INTO feed_item VALUES (?,?)').run((100n << 20n) | 1n, encoded)
  db.close(); await chmod(path, 0o600)
  const uid = process.getuid?.()
  if (uid === undefined) throw new Error('POSIX fixture required')
  vi.mocked(userInfo).mockReturnValue({ uid, gid: process.getgid?.() ?? uid, username: 'fixture', homedir: home, shell: '/bin/sh' })
  return { home, directory, path }
}
it.skipIf(process.platform !== 'darwin')('uses the installed data-only codec on synthetic native rows and rejects malformed data', { timeout: 30_000 }, async () => {
  expect(await decodeAppleNewsCacheBlobs([encoded], limits, signal())).toEqual([{ ...dictionary, order: '100' }])
  const large = Buffer.from('AhdUYWJjZGVmZ2hpamtsbW5vcHFyc3R1dgoXQWFiY2RlZmdoaWprbG1ub3BxcnN0dXYQgYCAgICAgBA6F1RhYmNkZWZnaGlqa2xtbm9wcXJzdHV2', 'base64')
  expect(await decodeAppleNewsCacheBlobs([large], limits, signal())).toEqual([{ ...dictionary, order: '9007199254740993' }])
  await expect(decodeAppleNewsCacheBlobs([Buffer.from([255])], limits, signal())).rejects.toThrow('invalid-store')
})
it.skipIf(process.platform !== 'darwin')('discovers only the synthetic News container and reads the evidenced native row-ID join without mutating the source', { timeout: 30_000 }, async () => {
  const fixture = await fixtureDatabase()
  const original = await readFile(fixture.path)
  const system = createAppleNewsCacheSystem(limits)
  const scope = await system.scope(signal())
  await system.validate(signal())
  const id = appleNewsChannelId(channel)
  if (!id) throw new Error('Synthetic channel missing')
  expect(await system.read(id, 1, signal())).toEqual([item])
  expect(await readFile(fixture.path)).toEqual(original)
  expect(await system.scope(signal())).toBe(scope)
  await rename(fixture.path, fixture.path + '.previous')
  await writeFile(fixture.path, original, { mode: 0o600 })
  expect(await system.scope(signal())).not.toBe(scope)
})
it.skipIf(process.platform !== 'darwin')('copies stable WAL updates before opening SQLite and rejects a missing native join row', { timeout: 30_000 }, async () => {
  const fixture = await fixtureDatabase(); const system = createAppleNewsCacheSystem(limits)
  const writer = new DatabaseSync(fixture.path)
  try {
    writer.exec('PRAGMA journal_mode=WAL; UPDATE feed SET refreshed_from_order=102;')
    const before = await readFile(fixture.path + '-wal')
    const id = appleNewsChannelId(channel)
    if (!id) throw new Error('Synthetic channel missing')
    expect(await system.read(id, 1, signal())).toEqual([item])
    expect(await readFile(fixture.path + '-wal')).toEqual(before)
    writer.exec('DELETE FROM feed_item;')
    await expect(system.read(id, 1, signal())).rejects.toThrow('invalid-store')
  } finally { writer.close() }
})
it.skipIf(process.platform !== 'darwin')('rejects unsafe database links, changed schemas and inaccessible paths', { timeout: 30_000 }, async () => {
  const fixture = await fixtureDatabase(); const system = createAppleNewsCacheSystem(limits)
  await rename(fixture.path, fixture.path + '.outside')
  await symlink(fixture.path + '.outside', fixture.path)
  await expect(system.scope(signal())).rejects.toThrow('scope-changed')
  await rm(fixture.path); await rename(fixture.path + '.outside', fixture.path)
  const db = new DatabaseSync(fixture.path); db.exec('ALTER TABLE feed_item ADD COLUMN guessed_body TEXT'); db.close()
  await expect(system.validate(signal())).rejects.toThrow('invalid-store')
  await chmod(fixture.path, 0o666)
  await expect(system.scope(signal())).rejects.toThrow('scope-changed')
})
it('reports unsupported without native access and rejects empty collections distinctly', async () => {
  const system = carrier(); system.available = () => false
  const a = account(system)
  expect(await a.provider.connect(signal())).toBe('unsupported')
  expect(system.scope).not.toHaveBeenCalled(); a.provider.dispose()
  const b = account(); await b.provider.connect(signal()); vi.mocked(b.system.read).mockResolvedValue([])
  await expect(b.provider.read(channel, 1, signal(), await b.provider.accountKey(signal()) ?? '')).rejects.toThrow('empty')
  b.provider.dispose()
})

it.each(['authorization', 'collection'] as const)('fences a final %s result whose credential snapshot resolves after disconnect', async (mode) => {
  const saved = persistence()
  let armed = false
  let phaseReads = 0
  let entered: () => void = () => {}
  let release: () => void = () => {}
  const waiting = new Promise<void>((resolve) => { entered = resolve })
  const barrier = new Promise<void>((resolve) => { release = resolve })
  saved.store.readRecord = vi.fn(async (key) => {
    const snapshot = saved.records.get(key)
    if (armed && ++phaseReads === 2) { entered(); await barrier }
    return snapshot
  })
  const a = account(carrier(), saved, vi.fn<typeof fetch>(async () => { armed = true; return publicMetadata() }))
  await a.provider.connect(signal())
  const key = await a.provider.accountKey(signal())
  armed = mode === 'authorization'
  const pending = mode === 'authorization' ? a.provider.accountKey(signal()) : a.provider.read(channel, 1, signal(), key ?? '')
  await waiting
  expect(await a.provider.disconnect()).toBe(true)
  release()
  expect(await pending).toBe(mode === 'authorization' ? null : undefined)
  expect(await a.provider.accountKey(signal())).toBeNull()
  a.provider.dispose()
})
