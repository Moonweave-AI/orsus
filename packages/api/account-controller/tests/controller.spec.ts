/** Account Remote delegation preserves provider results, failures, and stream lifetime. */
import { Context } from '@moonweaveai/cordis'
import type { CantiluneAccount } from '@moonweaveai/cantilune-cantilune-account'
import type { AccountBonusBatch, AccountBonusOrderId, AccountClientMetadata, AccountUserId } from '@moonweaveai/cantilune-cantilune-account/types'
import type { AccountView, SignInAttemptId } from '../src/types.ts'
import { afterEach, expect, it, vi } from 'vitest'
import AccountController from '../src/index.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })
const state: AccountView = { status: 'signed-out', links: { usageUrl: 'https://platform.example/usage', topUpUrl: 'https://platform.example/top_up' }, attempt: null }
const client: AccountClientMetadata = { version: '0.0.0-test', locale: 'zh-CN', timezoneOffsetSeconds: 28_800 }

function fixture() {
  const ctx = new Context()
  roots.push(ctx)
  const provider = {
    getState: vi.fn<CantiluneAccount['getState']>().mockResolvedValue(state),
    getProfile: vi.fn<CantiluneAccount['getProfile']>().mockResolvedValue({ status: 'failed' }),
    getBalance: vi.fn<CantiluneAccount['getBalance']>().mockResolvedValue(null),
    getUnnotifiedBonuses: vi.fn<CantiluneAccount['getUnnotifiedBonuses']>().mockResolvedValue(null),
    ackBonusNotified: vi.fn<CantiluneAccount['ackBonusNotified']>().mockResolvedValue(false),
    startSignIn: vi.fn<CantiluneAccount['startSignIn']>().mockResolvedValue(state),
    configureOAuthProvider: vi.fn<CantiluneAccount['configureOAuthProvider']>().mockResolvedValue(state),
    signInWithVerifiedToken: vi.fn<CantiluneAccount['signInWithVerifiedToken']>().mockResolvedValue(state),
    startDeviceFlow: vi.fn<CantiluneAccount['startDeviceFlow']>().mockResolvedValue(state),
    cancelSignIn: vi.fn<CantiluneAccount['cancelSignIn']>().mockResolvedValue(state),
    signOut: vi.fn<CantiluneAccount['signOut']>().mockResolvedValue(state),
    watch: vi.fn<CantiluneAccount['watch']>(),
  }
  ctx.provide('cantiluneAccount', provider as never)
  return { ctx, provider, controller: new AccountController(ctx) }
}

it('delegates account operations without coupling profile and balance queries', async () => {
  const { provider, controller } = fixture()
  expect(await controller.getState()).toBe(state)
  expect(await controller.getProfile(client)).toEqual({ status: 'failed' })
  expect(provider.getBalance).not.toHaveBeenCalled()
  expect(await controller.getBalance(client)).toBeNull()
  expect(await controller.startSignIn(client, 'http://127.0.0.1:8080', 'desktop')).toBe(state)
  expect(provider.startSignIn).toHaveBeenCalledExactlyOnceWith(client, 'http://127.0.0.1:8080', 'desktop')
  const id = 'attempt' as SignInAttemptId
  expect(await controller.cancelSignIn(id)).toBe(state)
  expect(provider.cancelSignIn).toHaveBeenCalledExactlyOnceWith(id)
  expect(await controller.signOut(client)).toBe(state)
  expect(provider.signOut).toHaveBeenCalledExactlyOnceWith(client)
  const failure = new Error('storage unavailable')
  provider.signOut.mockRejectedValueOnce(failure)
  await expect(controller.signOut(client)).rejects.toBe(failure)
})

it('delegates bonus reads and acknowledgements without altering their values', async () => {
  const { provider, controller } = fixture()
  const accountId = 'account' as AccountUserId
  const orderId = 'order' as AccountBonusOrderId
  const batch: AccountBonusBatch = { accountId, bonuses: [{ orderId, expiresAt: '2026-10-21T12:00:00Z', message: '已赠送您 5.00 元 DSH 体验赠金。' }] }
  provider.getUnnotifiedBonuses.mockResolvedValueOnce(batch)
  expect(await controller.getUnnotifiedBonuses(client)).toBe(batch)
  expect(provider.getUnnotifiedBonuses).toHaveBeenCalledExactlyOnceWith(client)
  provider.ackBonusNotified.mockResolvedValueOnce(true)
  expect(await controller.ackBonusNotified(accountId, orderId, client)).toBe(true)
  expect(provider.ackBonusNotified).toHaveBeenCalledExactlyOnceWith(accountId, orderId, client)
  const failure = new Error('unavailable')
  provider.getUnnotifiedBonuses.mockRejectedValueOnce(failure)
  await expect(controller.getUnnotifiedBonuses(client)).rejects.toBe(failure)
})

it('passes the subscriber lifetime to the provider and returns its state stream', async () => {
  const { provider, controller } = fixture()
  const lifetime = new AbortController()
  const stream: AsyncIterable<AccountView> = { async *[Symbol.asyncIterator]() { yield state } }
  provider.watch.mockReturnValue(stream)
  expect(controller.watch(lifetime.signal)).toBe(stream)
  expect(provider.watch).toHaveBeenCalledExactlyOnceWith(lifetime.signal)
  const received: AccountView[] = []
  for await (const value of stream) received.push(value)
  expect(received).toEqual([state])
})

it('delivers expiry only to current subscribers and stops on disconnect', async () => {
  const { ctx, controller } = fixture()
  ctx.emit('cantilune-account/session-expired')
  const lifetime = new AbortController()
  const iterator = controller.watchExpiry(lifetime.signal)[Symbol.asyncIterator]()
  const first = iterator.next()
  ctx.emit('cantilune-account/session-expired')
  expect(await first).toEqual({ done: false, value: 'session-expired' })
  const next = iterator.next()
  lifetime.abort()
  expect(await next).toEqual({ done: true, value: undefined })
  const reconnect = new AbortController()
  const reopened = controller.watchExpiry(reconnect.signal)[Symbol.asyncIterator]().next()
  reconnect.abort()
  expect(await reopened).toEqual({ done: true, value: undefined })
})

it('delegates OAuth setup, verified token sign-in, and GitHub Device Flow', async () => {
  const { provider, controller } = fixture()
  const input = { provider: 'google' as const, clientId: 'google-client-id' }
  expect(await controller.configureOAuthProvider(input)).toBe(state)
  expect(provider.configureOAuthProvider).toHaveBeenCalledExactlyOnceWith(input)
  expect(await controller.signInWithVerifiedToken('github', 'ghp_token')).toBe(state)
  expect(provider.signInWithVerifiedToken).toHaveBeenCalledExactlyOnceWith('github', 'ghp_token')
  expect(await controller.startDeviceFlow('github', 'gh-id')).toBe(state)
  expect(provider.startDeviceFlow).toHaveBeenCalledExactlyOnceWith('github', 'gh-id')
  await expect(controller.signInWithVerifiedToken('github', '   ')).rejects.toMatchObject({ code: 'gateway/bad-request' })
})
