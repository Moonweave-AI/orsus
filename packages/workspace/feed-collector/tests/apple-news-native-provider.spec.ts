/** Public upstream Saved Stories fixtures exercise native decoding and revocable local OS grants. */
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { userInfo, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppleNewsNativeSavedProvider, createAppleNewsNativeSystem, parseAppleNewsSavedPlist,
  type AppleNewsNativeSystem } from '../src/apple-news-native-provider.ts'

vi.mock('node:os', async () => ({ ...await vi.importActual<typeof import('node:os')>('node:os'), userInfo: vi.fn() }))

const fixture = new URL('./fixtures/apple-news-native/reading-list.bin', import.meta.url)
const bytes = await readFile(fixture)
const xml = await readFile(new URL('./fixtures/apple-news-native/saved.xml', import.meta.url), 'utf8')
const limits = { maxBytes: 16_384, maxItems: 10, timeoutMs: 5000 }
const ids = ['AdFMWrpVxQk2Qp0AP_Is3OA', 'AfQfio2vcSIifL0FrjGynZA']
const signal = () => new AbortController().signal
const temporary: string[] = []

beforeEach(() => {
  vi.mocked(userInfo).mockImplementation(() => { throw new Error('Real OS account lookup is forbidden in these fixtures') })
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true })
})

function persistence() {
  const records = new Map<string, CredentialRecord>()
  const store = {
    readRecord: vi.fn(async (key: string) => records.get(key)),
    modifyRecord: vi.fn(async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key))
      if (next !== undefined) records.set(key, next)
      return records.get(key)
    }),
  }
  return { records, store }
}

function providerOf(system: AppleNewsNativeSystem, fetcher: typeof fetch, saved = persistence(), lifetime = new AbortController()) {
  return new AppleNewsNativeSavedProvider(saved.store, lifetime.signal, limits, system, fetcher)
}

function carrier(): AppleNewsNativeSystem {
  return { available: () => true, scope: vi.fn(async () => 'fixture-uid-home-store'), read: vi.fn(async () => bytes),
    decodePlist: vi.fn(async (value) => {
      expect(Buffer.from(value)).toEqual(bytes.subarray(616))
      return xml
    }) }
}

function metadata(id: string): Response {
  return new Response(`<meta property="og:type" content="article"><meta property="og:title" content="Story ${id}">
    <meta property="og:description" content="Publisher synopsis">
    <meta name="apple-itunes-app" content="app-id=1066498020, app-argument=https://apple.news/${id}">`)
}

it('decodes the actual upstream dictionary and rejects duplicate IDs, mismatched keys and other schemas', () => {
  expect(parseAppleNewsSavedPlist(xml)).toEqual([
    { id: ids[0], savedAt: '2023-03-12T00:21:39Z' }, { id: ids[1], savedAt: '2023-03-12T00:19:29Z' },
  ])
  expect(() => parseAppleNewsSavedPlist(xml.replace(`rl-${ids[1]}`, `rl-${ids[0]}`))).toThrow('invalid-store')
  expect(() => parseAppleNewsSavedPlist(xml.replace(`rl-${ids[0]}`, `history-${ids[0]}`))).toThrow('invalid-store')
  expect(() => parseAppleNewsSavedPlist(xml.replace('2023-03-12T00:21:39Z', '2023-02-30T00:21:39Z'))).toThrow('invalid-store')
  expect(() => parseAppleNewsSavedPlist(xml + '<unrelated/>')).toThrow('invalid-store')
  expect(() => parseAppleNewsSavedPlist('<!DOCTYPE plist [<!ENTITY secret SYSTEM "file:///etc/passwd">]><plist><dict/></plist>'))
    .toThrow('invalid-store')
})

it('does not read any store before explicit connection and returns only bounded metadata from saved identities', async () => {
  const system = carrier()
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === 'string' ? new URL(input) : input instanceof URL ? input : new URL(input.url)
    expect(url.origin).toBe('https://apple.news')
    expect(init?.redirect).toBe('error')
    expect(init?.headers).toBeInstanceOf(Headers)
    return metadata(url.pathname.slice(1))
  })
  const provider = providerOf(system, fetcher)
  expect(await provider.accountKey(signal())).toBeNull()
  expect(await provider.read(2, signal(), 'no-grant')).toBeUndefined()
  expect(system.scope).not.toHaveBeenCalled()
  expect(system.read).not.toHaveBeenCalled()
  expect(await provider.connect(signal())).toBe('connected')
  const key = await provider.accountKey(signal())
  expect(key).toMatch(/^[a-f0-9]{64}$/)
  const rows = await provider.read(2, signal(), key ?? '')
  expect(rows?.map(row => row.id)).toEqual(ids)
  expect(rows?.[0]).toMatchObject({ url: `https://apple.news/${ids[0]}`, summary: 'Apple News saved · 2023-03-12T00:21:39Z\nPublisher synopsis' })
  expect(rows?.[0]?.publishedAt).toBeUndefined()
  expect(rows?.[0]?.content).toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(2)
  await expect(provider.read(11, signal(), key ?? '')).rejects.toThrow('limit')
  await provider.disconnect()
  expect(await provider.accountKey(signal())).toBeNull()
  expect(await provider.connect(signal())).toBe('connected')
  expect(await provider.accountKey(signal())).not.toBe(key)
})

it('refuses a changed OS/store scope before sending saved IDs over the network', async () => {
  const system = carrier()
  const fetcher = vi.fn<typeof fetch>()
  const provider = providerOf(system, fetcher)
  await provider.connect(signal())
  const key = await provider.accountKey(signal())
  vi.mocked(system.read).mockImplementation(async () => {
    vi.mocked(system.scope).mockResolvedValue('another-uid-or-store')
    return bytes
  })
  expect(await provider.read(2, signal(), key ?? '')).toBeUndefined()
  expect(await provider.accountKey(signal())).toBeNull()
  expect(fetcher).not.toHaveBeenCalled()
})

it('revokes an in-flight metadata read and never publishes its partial rows', async () => {
  let complete: (value: Response) => void = () => {}
  let started: () => void = () => {}
  const begun = new Promise<void>((resolve) => { started = resolve })
  const fetcher = vi.fn<typeof fetch>(async () => new Promise((resolve) => { complete = resolve; started() }))
  const provider = providerOf(carrier(), fetcher)
  await provider.connect(signal())
  const key = await provider.accountKey(signal())
  const pending = provider.read(2, signal(), key ?? '')
  await begun
  await provider.disconnect()
  complete(metadata(ids[0] ?? ''))
  expect(await pending).toBeUndefined()
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('does not reconnect after a pending connection was cancelled', async () => {
  const system = carrier()
  let release: (value: Uint8Array) => void = () => {}
  let started: () => void = () => {}
  const begun = new Promise<void>((resolve) => { started = resolve })
  vi.mocked(system.read).mockImplementation(async () => new Promise((resolve) => { release = resolve; started() }))
  const provider = providerOf(system, vi.fn())
  const connecting = provider.connect(signal())
  await begun
  await provider.disconnect()
  release(bytes)
  expect(await connecting).toBe('disconnected')
  expect(await provider.accountKey(signal())).toBeNull()
})

it('separates permission, missing-store, invalid-format and empty-saved outcomes from a successful feed', async () => {
  for (const [code, state] of [['EPERM', 'permission-required'], ['ENOENT', 'missing']] as const) {
    const system = carrier()
    vi.mocked(system.scope).mockRejectedValue(Object.assign(new Error('fixture access failure'), { code }))
    const provider = providerOf(system, vi.fn())
    expect(await provider.connect(signal())).toBe(state)
    expect(await provider.accountKey(signal())).toBeNull()
  }
  const malformed = carrier()
  vi.mocked(malformed.read).mockResolvedValue(Buffer.from('bplist00 no second embedded plist'))
  expect(await providerOf(malformed, vi.fn()).connect(signal())).toBe('invalid-store')
  const empty = carrier()
  vi.mocked(empty.decodePlist).mockResolvedValue('<plist><dict/></plist>')
  const provider = providerOf(empty, vi.fn())
  await provider.connect(signal())
  await expect(provider.read(2, signal(), await provider.accountKey(signal()) ?? '')).rejects.toMatchObject({ code: 'empty' })
})

it('rejects generic launch pages and metadata belonging to a different Apple News ID', async () => {
  for (const response of [new Response('<meta property="og:title" content="Apple News">'), metadata(ids[1] ?? '')]) {
    const provider = providerOf(carrier(), async () => response)
    await provider.connect(signal())
    await expect(provider.read(1, signal(), await provider.accountKey(signal()) ?? '')).rejects.toMatchObject({ code: 'failed' })
  }
})

it('restores the same durable scope and revision after shutdown and same-store reconnect', async () => {
  const saved = persistence()
  const lifetime = new AbortController()
  const fetcher = vi.fn<typeof fetch>(async () => metadata(ids[0] ?? ''))
  const first = providerOf(carrier(), fetcher, saved, lifetime)
  expect(await first.connect(signal())).toBe('connected')
  const key = await first.accountKey(signal())
  const stored = structuredClone([...saved.records])
  lifetime.abort()
  expect(await first.accountKey(signal())).toBeNull()
  expect([...saved.records]).toEqual(stored)
  const restarted = providerOf(carrier(), fetcher, saved)
  expect(await restarted.connection()).toBe('connected')
  expect(await restarted.accountKey(signal())).toBe(key)
  expect(await restarted.connect(signal())).toBe('connected')
  expect(await restarted.accountKey(signal())).toBe(key)
  expect([...saved.records]).toEqual(stored)
  expect((await restarted.read(1, signal(), key ?? ''))?.[0]?.id).toBe(ids[0])
})

it('preserves the old grant when native validation or replacement persistence fails', async () => {
  const saved = persistence()
  const system = carrier()
  const provider = providerOf(system, vi.fn(), saved)
  await provider.connect(signal())
  const key = await provider.accountKey(signal())
  const before = structuredClone([...saved.records])
  vi.mocked(system.decodePlist).mockResolvedValueOnce('<plist><array/></plist>')
  expect(await provider.connect(signal())).toBe('invalid-store')
  expect([...saved.records]).toEqual(before)
  vi.mocked(system.scope).mockResolvedValue('different-local-OS-store')
  saved.store.modifyRecord.mockRejectedValueOnce(new Error('fixture atomic save failed'))
  await expect(provider.connect(signal())).rejects.toMatchObject({ code: 'storage' })
  expect([...saved.records]).toEqual(before)
  vi.mocked(system.scope).mockResolvedValue('fixture-uid-home-store')
  expect(await provider.accountKey(signal())).toBe(key)
})

it('rereads the authoritative grant after an uncertain commit result instead of claiming rollback', async () => {
  const saved = persistence()
  const system = carrier()
  const provider = providerOf(system, vi.fn(), saved)
  await provider.connect(signal())
  const previous = await provider.accountKey(signal())
  vi.mocked(system.scope).mockResolvedValue('replacement-local-store')
  const modify = saved.store.modifyRecord.getMockImplementation()
  if (!modify) throw new Error('Missing fixture persistence')
  saved.store.modifyRecord.mockImplementationOnce(async (...args) => {
    await modify(...args)
    throw new Error('fixture write committed but response failed')
  })
  await expect(provider.connect(signal())).rejects.toMatchObject({ code: 'storage' })
  const actual = await provider.accountKey(signal())
  expect(actual).toMatch(/^[a-f0-9]{64}$/)
  expect(actual).not.toBe(previous)
  const restarted = providerOf(system, vi.fn(), saved)
  expect(await restarted.accountKey(signal())).toBe(actual)
})

it('does not erase the old grant or claim disconnection after a failed explicit clear', async () => {
  const saved = persistence()
  const provider = providerOf(carrier(), vi.fn(), saved)
  await provider.connect(signal())
  const previous = await provider.accountKey(signal())
  saved.store.modifyRecord.mockRejectedValueOnce(new Error('fixture clear failed'))
  await expect(provider.disconnect()).rejects.toMatchObject({ code: 'storage' })
  expect(await provider.accountKey(signal())).toBe(previous)
  expect(await provider.connection()).toBe('connected')
  await expect(provider.disconnect()).resolves.toBe(true)
  const restarted = providerOf(carrier(), vi.fn(), saved)
  expect(await restarted.accountKey(signal())).toBeNull()
  expect(await restarted.connection()).toBe('disconnected')
})

it('reports a committed grant as connected when the connection request is cancelled after the write', async () => {
  const saved = persistence()
  const request = new AbortController()
  const modify = saved.store.modifyRecord.getMockImplementation()
  if (!modify) throw new Error('Missing fixture persistence')
  saved.store.modifyRecord.mockImplementationOnce(async (...args) => {
    const result = await modify(...args)
    request.abort()
    return result
  })
  const provider = providerOf(carrier(), vi.fn(), saved)
  expect(await provider.connect(request.signal)).toBe('connected')
  expect(await provider.accountKey(signal())).toMatch(/^[a-f0-9]{64}$/)
})

it('lets a completed disconnect override a delayed connect reply containing its older committed snapshot', async () => {
  const saved = persistence()
  let committed: () => void = () => {}
  let release: () => void = () => {}
  const written = new Promise<void>((resolve) => { committed = resolve })
  const reply = new Promise<void>((resolve) => { release = resolve })
  const modify = saved.store.modifyRecord.getMockImplementation()
  if (!modify) throw new Error('Missing fixture persistence')
  saved.store.modifyRecord.mockImplementationOnce(async (...args) => {
    const snapshot = structuredClone(await modify(...args))
    committed()
    await reply
    return snapshot
  })
  const provider = providerOf(carrier(), vi.fn(), saved)
  const connecting = provider.connect(signal())
  await written
  expect(await provider.disconnect()).toBe(true)
  release()
  expect(await connecting).toBe('disconnected')
  expect(await provider.accountKey(signal())).toBeNull()
  expect(await provider.connection()).toBe('disconnected')
})

it.skipIf(process.platform !== 'darwin')('uses only native plutil to decode the public binary fixture without opening any News store', async () => {
  const system = createAppleNewsNativeSystem(limits)
  expect(parseAppleNewsSavedPlist(await system.decodePlist(bytes.subarray(616), signal()))).toHaveLength(2)
})

async function syntheticHome() {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'cantilune-apple-news-fixture-'))
  temporary.push(temporaryRoot)
  const home = await realpath(temporaryRoot)
  vi.mocked(userInfo).mockReturnValue({ uid: process.getuid?.() ?? -1, gid: process.getgid?.() ?? -1,
    homedir: home, username: 'synthetic-news-owner', shell: '/bin/sh' })
  const store = join(home, 'Library/Containers/com.apple.news/Data/Library/Application Support/com.apple.news/com.apple.news.public-com.apple.news.private-production')
  await mkdir(store, { recursive: true, mode: 0o700 })
  const file = join(store, 'reading-list')
  await copyFile(fixture, file)
  await chmod(file, 0o600)
  return { home, store, file }
}

it.skipIf(process.platform !== 'darwin')('reads only an owned fixture file and refuses symlinks or writable saved files', async () => {
  const { file, store } = await syntheticHome()
  const system = createAppleNewsNativeSystem(limits)
  expect(Buffer.from(await system.read(signal()))).toEqual(bytes)
  await chmod(file, 0o666)
  await expect(system.read(signal())).rejects.toMatchObject({ code: 'invalid-store' })
  await rm(file)
  await symlink(join(store, 'unrelated-fixture'), file)
  await expect(system.read(signal())).rejects.toMatchObject({ code: 'ELOOP' })
})

it.skipIf(process.platform !== 'darwin')('refuses another OS UID and a symlinked ancestor within the synthetic home', async () => {
  const { home } = await syntheticHome()
  const system = createAppleNewsNativeSystem(limits)
  const identity = userInfo({ encoding: 'utf8' })
  vi.mocked(userInfo).mockReturnValue({ ...identity, uid: identity.uid + 1 })
  await expect(system.scope(signal())).rejects.toMatchObject({ code: 'scope-changed' })
  vi.mocked(userInfo).mockReturnValue(identity)
  const data = join(home, 'Library/Containers/com.apple.news/Data')
  await rm(data, { recursive: true, force: true })
  await symlink(home, data)
  await expect(system.scope(signal())).rejects.toMatchObject({ code: 'scope-changed' })
})

it.each(['authorization', 'collection'] as const)('fences a final %s result whose saved grant snapshot resolves after disconnect', async (mode) => {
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
  const provider = providerOf(carrier(), vi.fn<typeof fetch>(async () => { armed = true; return metadata(ids[0] ?? '') }), saved)
  await provider.connect(signal())
  const key = await provider.accountKey(signal())
  armed = mode === 'authorization'
  const pending = mode === 'authorization' ? provider.accountKey(signal()) : provider.read(1, signal(), key ?? '')
  await waiting
  expect(await provider.disconnect()).toBe(true)
  release()
  expect(await pending).toBe(mode === 'authorization' ? null : undefined)
  expect(await provider.accountKey(signal())).toBeNull()
  provider.dispose()
})
