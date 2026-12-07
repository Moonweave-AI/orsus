/** Delayed credential snapshots cannot authorize native account or retained reads after disconnection. */
import { gunzipSync } from 'node:zlib'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialKey, type CredentialRecord } from '@moonweaveai/cantilune-credentials'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import FeedController from '../src/index.ts'
import { MaimaiNativeAccount } from '../src/maimai-native-account.ts'
import { resolveMaimaiNativeClient } from '../src/maimai-native-protocol.ts'
import { YangshipinNativeAccount } from '../src/yangshipin-native-account.ts'
import { decodeYangshipinJce, encodeYangshipinJce, yangshipinJceStruct } from '../src/yangshipin-native-jce.ts'
import { encodeYangshipinNativeEnvelope, resolveYangshipinNativeClient } from '../src/yangshipin-native-protocol.ts'

const providers = ['maimai', 'yangshipin'] as const
type Provider = typeof providers[number]
const revision = 'a'.repeat(43)
const deviceId = '10000000-0000-4000-8000-000000000001'

function barrier() {
  const started = Promise.withResolvers<undefined>()
  const stopped = Promise.withResolvers<undefined>()
  return { entered: started.promise, enter: () => { started.resolve(undefined) }, wait: stopped.promise,
    release: () => { stopped.resolve(undefined) } }
}

function seed(provider: Provider): CredentialRecord {
  return { kind: 'grant', payload: { version: 1, revision, deviceId,
    grant: { userId: provider === 'yangshipin' ? '42' : 'synthetic-owner', accessToken: 'synthetic-unit-token', account: 'Synthetic owner' } } }
}

function fixture(provider: Provider) {
  const key = credentialKey('feed-collector', `${provider}-native`)
  const records = new Map<string, CredentialRecord>([[key, seed(provider)]])
  let pausedRead: ReturnType<typeof barrier> | undefined
  let pausedModify: ReturnType<typeof barrier> | undefined
  const store = {
    readRecord: async (selected: string) => {
      const snapshot = records.get(selected)
      const gate = pausedRead
      pausedRead = undefined
      if (gate) { gate.enter(); await gate.wait }
      return snapshot
    },
    modifyRecord: async (selected: string, update: (value: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(selected))
      const gate = pausedModify
      pausedModify = undefined
      if (gate) { gate.enter(); await gate.wait }
      if (next) records.set(selected, next)
      return records.get(selected)
    },
  }
  const lifetime = new AbortController()
  const fetcher = vi.fn<typeof fetch>(async () => { throw new Error('No native request is authorized in this lifecycle test') })
  const account = provider === 'maimai'
    ? new MaimaiNativeAccount(store, lifetime.signal, resolveMaimaiNativeClient(undefined, 65536), 1000, 60_000, fetcher)
    : new YangshipinNativeAccount(store, lifetime.signal, resolveYangshipinNativeClient(undefined, 65536), 1000, 60_000, fetcher)
  return { account, store, key, lifetime, fetcher,
    pauseRead: () => { const gate = barrier(); pausedRead = gate; return gate },
    pauseModify: () => { const gate = barrier(); pausedModify = gate; return gate },
  }
}

for (const provider of providers) for (const operation of ['accountKey', 'connection'] as const) {
  it(`${provider} ${operation} rejects a grant snapshot released after completed disconnect`, async () => {
    const f = fixture(provider)
    const gate = f.pauseRead()
    const pending = f.account[operation]()
    await gate.entered
    try { expect(await f.account.disconnect()).toBe(true) }
    finally { gate.release() }
    expect(await pending).toBe(operation === 'accountKey' ? null : undefined)
    expect(await f.account.accountKey()).toBeNull()
    expect(f.fetcher).not.toHaveBeenCalled()
  })

  it(`${provider} ${operation} cannot start a stale snapshot while disconnect is committing`, async () => {
    const f = fixture(provider)
    const commit = f.pauseModify()
    const disconnect = f.account.disconnect()
    await commit.entered
    const read = f.pauseRead()
    const pending = f.account[operation]()
    commit.release()
    await disconnect
    read.release()
    expect(await pending).toBe(operation === 'accountKey' ? null : undefined)
    expect(await f.account.accountKey()).toBeNull()
  })
}

for (const provider of providers) for (const timing of ['before-disconnect', 'during-disconnect'] as const) {
  it(`${provider} collection credential snapshot ${timing} never reaches the native transport after disconnect`, async () => {
    const f = fixture(provider)
    const commit = timing === 'during-disconnect' ? f.pauseModify() : undefined
    const disconnect = commit ? f.account.disconnect() : undefined
    if (commit) await commit.entered
    const read = f.pauseRead()
    const signal = new AbortController().signal
    const pending = f.account instanceof MaimaiNativeAccount
      ? f.account.read('following', {}, signal, revision) : f.account.collect(signal, revision, 20)
    if (commit) {
      commit.release()
      await disconnect
    } else {
      await read.entered
      await f.account.disconnect()
    }
    read.release()
    expect(await pending).toBeNull()
    expect(f.fetcher).not.toHaveBeenCalled()
  })
}

function nativeResponse(provider: Provider, init: RequestInit | undefined): Response {
  if (provider === 'maimai') return Response.json({ result: 'ok', feeds: [{ id: 12345678, efid: 'synthetic_article_12345',
    style1: { title: 'Synthetic private article', copy_text: 'Synthetic retained private content', header: { name: 'Synthetic author' } } }] })
  if (!(init?.body instanceof Uint8Array)) throw new Error('Expected synthetic native binary request')
  const bytes = Buffer.from(init.body)
  const inner = gunzipSync(bytes.subarray(89, -1))
  const request = decodeYangshipinJce(inner.subarray(16, -1))
  const head = yangshipinJceStruct(request[0])
  const id = Number(head[0]), command = Number(head[1])
  const page = { 0: 0, 4: [{ 0: '', 3: 1, 4: encodeYangshipinJce({ 0: { 1: { 0: 'Synthetic private video' },
    2: { 0: 'Synthetic retained private content' }, 5: { 0: 'cctvvideo://cctv.com/VideoDetailActivity?vid=synthetic42' } } }) }] }
  return new Response(Uint8Array.from(encodeYangshipinNativeEnvelope(command, id, deviceId.replaceAll('-', ''),
    encodeYangshipinJce({ 0: { 0: id, 1: command, 2: 0, 3: '42' }, 1: encodeYangshipinJce(page) }))))
}

for (const provider of providers) for (const operation of ['search', 'read'] as const) {
  it(`${provider} normal Host retained ${operation} denies a credential snapshot that outlives disconnect`, async () => {
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => nativeResponse(provider, init))
    try {
      await ctx.plugin(MemoryCredentials)
      const credentials = ctx.credentials
      const key = credentialKey('feed-collector', `${provider}-native`)
      await credentials.modifyRecord(key, async () => seed(provider))
      const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
        service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
      const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({ timeoutMs: 1000 }))
      const source = feeds.catalog().find(row => row.name === (provider === 'maimai' ? '脉脉' : '央视频'))
      if (!source) throw new Error('Missing native source')
      const collected = await feeds.read(source.id, 'F2')
      if (collected.status !== 'ok' || !collected.items[0]?.ref) throw new Error('Missing synthetic retained item')
      const original = credentials.readRecord.bind(credentials)
      const gate = barrier()
      let armed = true
      const readRecord = vi.spyOn(credentials, 'readRecord').mockImplementation(async (selected) => {
        const snapshot = await original(selected)
        if (armed && selected === key) { armed = false; gate.enter(); await gate.wait }
        return snapshot
      })
      const pending = operation === 'read' ? feeds.readItem(collected.items[0].ref)
        : feeds.search({ mode: 'collected', source: source.id, flow: 'F2', query: 'Synthetic' })
      await gate.entered
      try {
        expect(provider === 'maimai' ? await feeds.disconnectMaimaiNative() : await feeds.disconnectYangshipinNative())
          .toEqual({ ok: true, value: true })
      } finally { gate.release() }
      const result = await pending
      readRecord.mockRestore()
      if (operation === 'read') expect(result).toEqual({ status: 'unavailable' })
      else expect(result).toMatchObject({ status: 'ok', items: [] })
      expect(transport).toHaveBeenCalledTimes(1)
      expect({ provider, operation, result }).toMatchSnapshot()
    } finally { transport.mockRestore(); await peer.dispose(); await ctx.fiber.dispose() }
  })
}
