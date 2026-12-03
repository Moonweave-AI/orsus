import { Context } from '@moonweaveai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import {
  activeAccountReader,
  extractActiveUserId,
  observeActiveAccountUserId,
  resolveVerifiedSpaceMemberId,
} from '../src/member-identity.ts'

const hosts: Context[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(ctx => ctx.fiber.dispose())) })

function host(): Context {
  const ctx = new Context()
  hosts.push(ctx)
  return ctx
}

/** Provide an untyped optional service the Host may or may not mount. */
function provide(ctx: Context, name: string, value: unknown): void {
  ctx.provide(name as never, value as never)
}

const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

describe('activeAccountReader', () => {
  it('is undefined without an account service or a reader function', () => {
    const ctx = host()
    expect(activeAccountReader(ctx)).toBeUndefined()
    provide(ctx, 'cantiluneAccount', {})
    expect(activeAccountReader(ctx)).toBeUndefined()
  })

  it('returns the mounted account service', () => {
    const ctx = host()
    const account = { getActiveIdentity: () => Promise.resolve(null) }
    provide(ctx, 'cantiluneAccount', account)
    expect(activeAccountReader(ctx)).toBe(account)
  })
})

describe('extractActiveUserId', () => {
  it('reads a non-empty string userId and rejects everything else', () => {
    expect(extractActiveUserId({ userId: 'u1' })).toBe('u1')
    expect(extractActiveUserId({ userId: '' })).toBeNull()
    expect(extractActiveUserId({ userId: 7 })).toBeNull()
    expect(extractActiveUserId({})).toBeNull()
    expect(extractActiveUserId(null)).toBeNull()
    expect(extractActiveUserId('u1')).toBeNull()
  })
})

describe('observeActiveAccountUserId', () => {
  it('reports nothing until an account is mounted, then resolves its identity', async () => {
    const ctx = host()
    const seen: Array<string | null> = []
    observeActiveAccountUserId(ctx, (userId) => { seen.push(userId) })
    await settle()
    expect(seen).toEqual([])
    provide(ctx, 'cantiluneAccount', { getActiveIdentity: () => Promise.resolve({ userId: 'late' }) })
    await settle()
    expect(seen).toEqual(['late'])
  })

  it('resolves the identity of an account mounted before observation', async () => {
    const ctx = host()
    provide(ctx, 'cantiluneAccount', { getActiveIdentity: () => Promise.resolve({ userId: 'early' }) })
    const seen: Array<string | null> = []
    observeActiveAccountUserId(ctx, (userId) => { seen.push(userId) })
    await settle()
    // The injection callback also refreshes immediately, so the same id may arrive twice.
    expect([...new Set(seen)]).toEqual(['early'])
  })

  it('leaves the user id unset when the identity read rejects', async () => {
    const ctx = host()
    provide(ctx, 'cantiluneAccount', { getActiveIdentity: () => Promise.reject(new Error('offline')) })
    const seen: Array<string | null> = []
    observeActiveAccountUserId(ctx, (userId) => { seen.push(userId) })
    await settle()
    expect(seen).toEqual([])
  })

  it('follows identity-changed events', () => {
    const ctx = host()
    const seen: Array<string | null> = []
    observeActiveAccountUserId(ctx, (userId) => { seen.push(userId) })
    const emit = (identity: { userId: string } | null): void => {
      ;(ctx as { emit: (event: string, data: { userId: string } | null) => void }).emit('cantilune-account/identity-changed', identity)
    }
    emit({ userId: 'next' })
    emit(null)
    expect(seen).toEqual(['next', null])
  })
})

describe('resolveVerifiedSpaceMemberId', () => {
  it('is undefined without a lookup function', () => {
    const ctx = host()
    expect(resolveVerifiedSpaceMemberId(ctx, {})).toBeUndefined()
    provide(ctx, 'verifiedSpaceMember', 'not a function')
    expect(resolveVerifiedSpaceMemberId(ctx, {})).toBeUndefined()
  })

  it('returns the principal id the lookup verifies for a peer', () => {
    const ctx = host()
    const peers: unknown[] = []
    provide(ctx, 'verifiedSpaceMember', (peer: unknown) => {
      peers.push(peer)
      return peer === 'known' ? { principalId: 'p1' } : { principalId: 5 }
    })
    expect(resolveVerifiedSpaceMemberId(ctx, 'known')).toBe('p1')
    expect(resolveVerifiedSpaceMemberId(ctx, 'other')).toBeUndefined()
    expect(peers).toEqual(['known', 'other'])
  })

  it('is undefined when the lookup returns no object', () => {
    const ctx = host()
    provide(ctx, 'verifiedSpaceMember', () => null)
    expect(resolveVerifiedSpaceMemberId(ctx, {})).toBeUndefined()
  })
})
