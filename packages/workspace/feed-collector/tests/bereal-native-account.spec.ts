/** Native BeReal authorization and credential generation lifecycle, without sending provider SMS. */
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { credentialKey } from '@moonweaveai/cantilune-credentials'
import { z } from 'zod'
import { afterEach, expect, it, vi } from 'vitest'
import { BeRealNativeAccount } from '../src/bereal-native-account.ts'
import { nativeHome, nativeIdentity, nativeLogin, nativeState, nativeToken } from './wave7/bereal-native-fixture.ts'
import { beRealNativeGrantSchema } from '../src/platform-batches/wave7/bereal-native-protocol.ts'

const actor = { id: 'fixture-owner-uid', username: 'fixture_owner' }
const post = { id: 'native-post-0001' }

function fixture() {
  const rpcReplies: (Uint8Array | (() => Uint8Array | Promise<Uint8Array>))[] = []
  const records = new Map<string, CredentialRecord>()
  const replies: (() => Response | Promise<Response>)[] = []
  const requests: { url: URL; init: RequestInit | undefined }[] = []
  const hooks: { afterWrite?: () => void | Promise<void>; afterRead?: () => Promise<void> } = {}
  const store = {
    readRecord: async (key: string) => {
      const snapshot = records.get(key)
      await hooks.afterRead?.()
      return snapshot
    },
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const value = await update(records.get(key))
      if (value) records.set(key, value)
      await hooks.afterWrite?.()
      return records.get(key)
    },
  }
  const fetcher: typeof fetch = async (input, init) => {
    requests.push({ url: new URL(input instanceof Request ? input.url : input), init })
    const reply = replies.shift()
    if (!reply) throw new Error('Missing native provider fixture')
    return reply()
  }
  const lifetime = new AbortController()
  const account = new BeRealNativeAccount(store, lifetime.signal, 1000, 60_000, 1_048_576, fetcher, async () => {
    const reply = rpcReplies.shift()
    if (!reply) throw new Error('Missing native RPC fixture')
    return typeof reply === 'function' ? reply() : reply
  })
  const json = (value: unknown) => replies.push(() => Response.json(value))
  const sent = () => json({ status: '0', vonageRequestId: 'provider-sms-request' })
  const granted = () => {
    json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture', uid: 'distinct-legacy-firebase-uid' })
    rpcReplies.push(nativeIdentity(), nativeLogin())
    json(actor)
  }
  const login = async () => {
    const attempt = await account.begin('+33123456789')
    sent(); await account.completeChallenge(attempt.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')
    granted(); await account.finish(attempt.state, '123456')
    return attempt
  }
  return { rpcReplies, records, replies, requests, hooks, store, lifetime, account, json, sent, granted, login }
}

afterEach(() => vi.restoreAllMocks())

it('prepares a challenge before SMS and commits only after the exact existing provider actor is verified', async () => {
  const f = fixture()
  const attempt = await f.account.begin('+33123456789')
  expect(attempt.status).toBe('challenge')
  expect(f.requests.map(request => request.url.pathname)).toEqual([])
  expect(JSON.stringify(attempt)).not.toContain('33123456789')
  expect(await f.account.connection()).toBeUndefined()
  expect(await f.account.accountKey()).toBeNull()
  f.sent()
  expect(await f.account.completeChallenge(attempt.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')).toMatchObject({ status: 'otp-sent' })
  await expect(f.account.completeChallenge(attempt.state, 'duplicate')).rejects.toMatchObject({ code: 'invalid-input' })
  f.granted()
  expect(await f.account.finish(attempt.state, '123456')).toEqual({ kind: 'connected', connection: { account: actor.username } })
  const generation = await f.account.accountKey()
  expect(generation).toMatch(/^[A-Za-z0-9_-]{43}$/u)
  expect(await f.account.connection()).toEqual({ account: actor.username })
  const restarted = new BeRealNativeAccount(f.store, f.lifetime.signal, 1000, 60_000, 1_048_576, async () => { throw new Error('No login on restart') })
  expect(await restarted.accountKey()).toBe(generation)
  expect(await restarted.connection()).toEqual({ account: actor.username })
})

it('keeps the application installation ID across cancelled attempts and restart without storing the phone or a grant', async () => {
  const f = fixture()
  const first = await f.account.begin('+33123456789')
  f.sent(); await f.account.completeChallenge(first.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')
  expect(f.account.cancelAttempt(first.state)).toBe(true)
  const resumed = new BeRealNativeAccount(f.store, f.lifetime.signal, 1000, 60_000, 1_048_576, async (input, init) => {
    f.requests.push({ url: new URL(input instanceof Request ? input.url : input), init })
    return Response.json({ status: '0', vonageRequestId: 'second-sms-request' })
  })
  const next = await resumed.begin('+33123456789')
  await resumed.completeChallenge(next.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')
  const firstId = new Headers(f.requests[0]?.init?.headers).get('bereal-device-id')
  expect(firstId).toMatch(/^[0-9a-f-]{36}$/u)
  expect(new Headers(f.requests[1]?.init?.headers).get('bereal-device-id')).toBe(firstId)
  expect(await resumed.connection()).toBeUndefined()
  expect(await resumed.accountKey()).toBeNull()
  expect(JSON.stringify([...f.records.values()])).not.toContain('33123456789')
  resumed.cancelAttempt(next.state)
})

it('reads earlier v1 grant records without a root installation ID and initializes grantless v1 records without replacing their revision', async () => {
  const f = fixture()
  await f.login()
  const key = credentialKey('feed-collector', 'bereal-native')
  const record = f.records.get(key)
  if (!record || record.kind !== 'grant') throw new Error('Missing fixture grant')
  const saved = z.object({ version: z.literal(1), revision: z.string(), grant: beRealNativeGrantSchema }).parse(record.payload)
  const oldRecord: CredentialRecord = { kind: 'grant', payload: saved }
  f.records.set(key, oldRecord)
  const restarted = new BeRealNativeAccount(f.store, f.lifetime.signal, 1000, 60_000, 1_048_576,
    async () => { throw new Error('Restart must not authenticate') })
  expect(await restarted.connection()).toEqual({ account: actor.username })
  expect(await restarted.accountKey()).toBe(saved.revision)
  const attempt = await restarted.begin('+33123456789', true)
  restarted.cancelAttempt(attempt.state)
  expect(f.records.get(key)).toEqual(oldRecord)
  const empty = fixture()
  const previous = 'b'.repeat(43)
  empty.records.set(key, { kind: 'grant', payload: { version: 1, revision: previous } })
  const prepared = await empty.account.begin('+33123456789')
  expect(empty.records.get(key)).toMatchObject({ kind: 'grant', payload: { version: 1, revision: previous } })
  expect(await empty.account.accountKey()).toBeNull()
  empty.account.cancelAttempt(prepared.state)
})

it('retains the connected generation after a rejected reconnect and never repeats an uncertain SMS automatically', async () => {
  const f = fixture()
  await f.login()
  const previous = await f.account.accountKey()
  const reconnect = await f.account.begin('+33123456789', true)
  expect(f.account.cancelAttempt(reconnect.state)).toBe(true)
  expect(await f.account.accountKey()).toBe(previous)
  const next = await f.account.begin('+33123456789', true)
  f.replies.push(async () => { throw new Error('Delivery outcome unknown') })
  await expect(f.account.completeChallenge(next.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')).rejects.toThrow('Delivery outcome unknown')
  await expect(f.account.completeChallenge(next.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')).rejects.toMatchObject({ code: 'expired' })
  expect(await f.account.accountKey()).toBe(previous)
  expect(f.requests.filter(request => request.url.pathname === '/api/vonage/request-code')).toHaveLength(2)
})

it('preserves a connected grant when the current provider requires pending identity verification on reconnect', async () => {
  const f = fixture()
  await f.login()
  const previous = await f.account.accountKey()
  const attempt = await f.account.begin('+33123456789', true)
  f.sent(); await f.account.completeChallenge(attempt.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')
  f.json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture' })
  f.rpcReplies.push(nativeIdentity(true))
  await expect(f.account.finish(attempt.state, '123456')).resolves.toEqual({ kind: 'verification-required' })
  expect(await f.account.accountKey()).toBe(previous)
  expect(await f.account.connection()).toEqual({ account: actor.username })
})

it('keeps the previous grant and generation when replacement storage fails before committing', async () => {
  const f = fixture()
  await f.login()
  const previous = await f.account.accountKey()
  const records = [...f.records.entries()]
  const attempt = await f.account.begin('+33123456789', true)
  f.sent(); await f.account.completeChallenge(attempt.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')
  f.granted()
  vi.spyOn(f.store, 'modifyRecord').mockRejectedValueOnce(new Error('Write unavailable'))
  await expect(f.account.finish(attempt.state, '123456')).rejects.toMatchObject({ code: 'storage' })
  expect([...f.records.entries()]).toEqual(records)
  expect(await f.account.accountKey()).toBe(previous)
  expect(await f.account.connection()).toEqual({ account: actor.username })
  expect(f.account.cancelAttempt(attempt.state)).toBe(true)
})

it('fences same-item collection against an account replacement and disconnect during the provider response', async () => {
  const f = fixture()
  await f.login()
  const generation = await f.account.accountKey()
  if (!generation) throw new Error('Missing connected generation')
  f.json(actor); f.rpcReplies.push(nativeHome({ posts: [{ id: post.id, userId: 'friend-uid-0001', username: 'friend', caption: 'Native friend update' }] }), nativeState()); f.json(actor)
  expect(await f.account.collect('F2', undefined, AbortSignal.timeout(1000), generation, 20)).toMatchObject([{ id: post.id }])
  expect(await f.account.collect('F2', undefined, AbortSignal.timeout(1000), 'stale-generation', 20)).toBeNull()
  let deliver: ((response: Uint8Array) => void) | undefined
  f.json(actor)
  f.rpcReplies.push(() => new Promise<Uint8Array>((resolve) => { deliver = resolve }), nativeState())
  const pending = f.account.collect('F2', undefined, AbortSignal.timeout(1000), generation, 20)
  await vi.waitFor(() => { expect(deliver).toBeDefined() })
  expect(await f.account.disconnect()).toBe(true)
  deliver?.(nativeHome())
  await expect(pending).resolves.toBeNull()
  expect(await f.account.accountKey()).toBeNull()
})

it('settles a completed credential commit despite cancellation after the write', async () => {
  const f = fixture()
  const attempt = await f.account.begin('+33123456789')
  f.sent(); await f.account.completeChallenge(attempt.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')
  f.granted()
  f.hooks.afterWrite = () => {
    expect(f.account.cancelAttempt(attempt.state)).toBe(false)
    f.lifetime.abort()
  }
  await expect(f.account.finish(attempt.state, '123456')).resolves.toEqual({ kind: 'connected', connection: { account: actor.username } })
  expect(await f.account.connection()).toEqual({ account: actor.username })
})

it('rejects a stale grant snapshot when disconnect completes during the final authorization read', async () => {
  const f = fixture()
  await f.login()
  const generation = await f.account.accountKey()
  if (!generation) throw new Error('Missing connected generation')
  const captured = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  f.json(actor); f.rpcReplies.push(nativeHome(), nativeState())
  f.replies.push(() => {
    f.hooks.afterRead = async () => {
      delete f.hooks.afterRead
      captured.resolve(undefined)
      await release.promise
    }
    return Response.json(actor)
  })
  const pending = f.account.collect('F2', undefined, AbortSignal.timeout(1000), generation, 20)
  await captured.promise
  expect(await f.account.disconnect()).toBe(true)
  release.resolve(undefined)
  await expect(pending).resolves.toBeNull()
  expect(await f.account.accountKey()).toBeNull()
})

it('blocks old private results and public account authority while a replacement grant is durable but its acknowledgement is held', async () => {
  const f = fixture()
  await f.login()
  const previous = await f.account.accountKey()
  if (!previous) throw new Error('Missing original grant')
  const captured = Promise.withResolvers<undefined>(), releaseOldRead = Promise.withResolvers<undefined>()
  f.json(actor); f.rpcReplies.push(nativeHome(), nativeState())
  f.replies.push(() => {
    f.hooks.afterRead = async () => { delete f.hooks.afterRead; captured.resolve(undefined); await releaseOldRead.promise }
    return Response.json(actor)
  })
  const oldRead = f.account.collect('F2', undefined, AbortSignal.timeout(5000), previous, 20)
  await captured.promise
  const attempt = await f.account.begin('+33123456789', true)
  f.sent(); await f.account.completeChallenge(attempt.state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')
  const replacement = { id: 'replacement-actor', username: 'replacement' }
  f.json({ status: '0', phoneVerifiedToken: 'provider-current-phone-proof-fixture' })
  f.rpcReplies.push(nativeIdentity(), nativeLogin(replacement.id)); f.json(replacement)
  const written = Promise.withResolvers<undefined>(), releaseAcknowledgement = Promise.withResolvers<undefined>()
  f.hooks.afterWrite = async () => { delete f.hooks.afterWrite; written.resolve(undefined); await releaseAcknowledgement.promise }
  const finish = f.account.finish(attempt.state, '123456')
  await written.promise
  expect(await f.account.accountKey()).toBeNull()
  expect(await f.account.connection()).toBeUndefined()
  vi.spyOn(f.store, 'modifyRecord').mockRejectedValueOnce(new Error('Disconnect storage unavailable'))
  await expect(f.account.disconnect()).rejects.toMatchObject({ code: 'storage' })
  expect(await f.account.accountKey()).toBeNull()
  releaseOldRead.resolve(undefined)
  await expect(oldRead).resolves.toBeNull()
  releaseAcknowledgement.resolve(undefined)
  await expect(finish).resolves.toEqual({ kind: 'connected', connection: { account: replacement.username } })
  expect(await f.account.accountKey()).not.toBe(previous)
  expect(await f.account.connection()).toEqual({ account: replacement.username })
})

it('does not publish collected private items when disposal occurs during the final authorization read', async () => {
  const f = fixture()
  await f.login()
  const generation = await f.account.accountKey()
  if (!generation) throw new Error('Missing connected generation')
  const captured = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  f.json(actor); f.rpcReplies.push(nativeHome(), nativeState())
  f.replies.push(() => {
    f.hooks.afterRead = async () => { delete f.hooks.afterRead; captured.resolve(undefined); await release.promise }
    return Response.json(actor)
  })
  const pending = f.account.collect('F2', undefined, AbortSignal.timeout(1000), generation, 20)
  await captured.promise
  f.lifetime.abort()
  release.resolve(undefined)
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
})

it('renews within the native one-minute token window without changing account or snapshot visibility', async () => {
  const f = fixture()
  await f.login()
  const generation = await f.account.accountKey()
  if (!generation) throw new Error('Missing connected generation')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_560_000)
  f.rpcReplies.push(nativeToken('renewed-access-token-fixture-000001', 'renewed-refresh-token-fixture-000001'))
  f.json(actor)
  f.json(actor); f.rpcReplies.push(nativeHome({ posts: [{ id: post.id, userId: 'friend-uid-0001', username: 'friend', caption: 'Native friend update' }] }), nativeState()); f.json(actor)
  await expect(f.account.collect('F5', '@friend', AbortSignal.timeout(1000), generation, 20)).resolves.toMatchObject([{ id: post.id }])
  expect(await f.account.accountKey()).toBe(generation)
  const last = f.requests.at(-1)
  expect(new Headers(last?.init?.headers).get('authorization')).toBe('Bearer renewed-access-token-fixture-000001')
})

it('erases nothing but still reports disconnection when no grant record was ever stored', async () => {
  const f = fixture()
  expect(await f.account.disconnect()).toBe(true)
  expect(await f.account.connection()).toBeUndefined()
})

it('reports a storage error when the credential store cannot be read', async () => {
  const f = fixture()
  f.hooks.afterRead = async () => { throw new Error('store offline') }
  await expect(f.account.connection()).rejects.toMatchObject({ code: 'storage' })
})
