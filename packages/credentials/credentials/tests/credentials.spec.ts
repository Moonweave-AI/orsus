import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { CredentialAccessDenied, credentialKey, credentialRef, isCredentialKeySegment } from '../src/index.ts'
import type { CredentialKey, CredentialRecord, CredentialRef, ResolvedCredential } from '../src/index.ts'
import { MemoryCredentials } from './memory.ts'

const REF = credentialRef('CANTILUNE_API_KEY')

async function boot(seed: Record<string, string> = {}): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(MemoryCredentials, seed)
  return ctx
}

describe('credentialRef', () => {
  it('brands POSIX shell identifiers', () => {
    expect(credentialRef('CANTILUNE_API_KEY')).toBe('CANTILUNE_API_KEY')
    expect(credentialRef('_private')).toBe('_private')
    expect(credentialRef('lower_case9')).toBe('lower_case9')
  })

  it('rejects every other shape', () => {
    for (const invalid of ['', '9LEADING', 'WITH-DASH', 'WITH SPACE', 'ns:key']) {
      expect(() => credentialRef(invalid)).toThrow(TypeError)
    }
  })
})

describe('isCredentialKeySegment', () => {
  it('answers whether credentialKey would accept the segment', () => {
    for (const valid of ['llm-pi-ai', 'openai-codex', 'a', 'z9']) {
      expect(isCredentialKeySegment(valid)).toBe(true)
    }
    // The shapes an arbitrary settings dict key can take that a record id
    // cannot: a consumer asks here instead of learning it from a throw.
    for (const invalid of ['', 'My_Proxy', 'z.ai', 'UPPER', '9leading', 'a/b']) {
      expect(isCredentialKeySegment(invalid)).toBe(false)
    }
  })
})

describe('the credentials seam through the memory provider', () => {
  it('names no secret files for a provider that keeps none', async () => {
    const ctx = await boot()
    expect(ctx.credentials.secretPaths()).toEqual([])
    expect(ctx.credentials.replacedSecretPaths()).toEqual([])
  })

  it('mounts as ctx.credentials and resolves a seeded reference with its source', async () => {
    const ctx = await boot({ CANTILUNE_API_KEY: 'sk-seeded' })
    expect(await ctx.credentials.resolve(REF)).toEqual({ value: 'sk-seeded', source: 'memory' })
    expect(await ctx.credentials.describe(REF)).toEqual({ configured: true, source: 'memory', writable: true })
  })

  it('treats an empty stored value as absent everywhere', async () => {
    const ctx = await boot({ CANTILUNE_API_KEY: '' })
    expect(await ctx.credentials.resolve(REF)).toBeUndefined()
    expect(await ctx.credentials.describe(REF)).toEqual({ configured: false, writable: true })
  })

  it('stores through set, removes through unset, and emits the committed change', async () => {
    const ctx = await boot()
    const events: CredentialRef[] = []
    ctx.on('credentials/reference-updated', ref => void events.push(ref))

    await ctx.credentials.set(REF, 'sk-live')
    expect(await ctx.credentials.resolve(REF)).toEqual({ value: 'sk-live', source: 'memory' })
    await ctx.credentials.unset(REF)
    expect(await ctx.credentials.resolve(REF)).toBeUndefined()
    expect(events).toEqual([REF, REF])
  })

  it('rejects an empty set and keeps an absent unset silent', async () => {
    const ctx = await boot()
    const events: CredentialRef[] = []
    ctx.on('credentials/reference-updated', ref => void events.push(ref))

    await expect(ctx.credentials.set(REF, '')).rejects.toThrow(/empty value/)
    await ctx.credentials.unset(REF)
    expect(events).toEqual([])
  })

  it('removes the service with its fiber', async () => {
    const ctx = new Context()
    const fiber = await ctx.plugin(MemoryCredentials)
    expect(ctx.get('credentials')).toBeDefined()
    await fiber.dispose()
    expect(ctx.get('credentials')).toBeUndefined()
  })

  it('refuses resolve, read, and replacement before the store when an access grant denies the caller', async () => {
    const ctx = new Context()
    const provider = new CountingCredentials(ctx, { CANTILUNE_API_KEY: 'sk-live' })
    const key = credentialKey('llm-pi-ai', 'openai')
    await provider.modifyRecord(key, async () => ({ kind: 'api-key', key: 'stored' }))
    expect(provider.modifyCalls).toBe(1)
    const remove = provider.registerAccessGrant({ allows: () => false })
    expect(await provider.resolve(REF)).toBeUndefined()
    expect(await provider.readRecord(key)).toBeUndefined()
    expect(provider.resolveCalls).toBe(0)
    expect(provider.readCalls).toBe(0)
    let mutated = false
    await expect(provider.modifyRecord(key, async () => {
      mutated = true
      return undefined
    })).rejects.toBeInstanceOf(CredentialAccessDenied)
    expect(mutated).toBe(false)
    expect(provider.modifyCalls).toBe(1)
    expect(await provider.describe(REF)).toEqual({ configured: true, source: 'memory', writable: true })
    remove()
    remove()
    expect(await provider.resolve(REF)).toEqual({ value: 'sk-live', source: 'memory' })
    expect(provider.resolveCalls).toBe(1)
    let second = 0
    provider.registerAccessGrant({ allows: () => true })
    provider.registerAccessGrant({ allows: () => { second += 1; return false } })
    expect(await provider.resolve(REF)).toBeUndefined()
    expect(second).toBe(1)
    const failing = new CountingCredentials(new Context(), {})
    failing.registerAccessGrant({ allows: () => { throw new Error('checker failed') } })
    expect(() => failing.readRecord(key)).toThrow('checker failed')
    expect(failing.readCalls).toBe(0)
  })
})

class CountingCredentials extends MemoryCredentials {
  resolveCalls = 0
  readCalls = 0
  modifyCalls = 0

  protected override resolveCredential(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    this.resolveCalls += 1
    return super.resolveCredential(ref)
  }

  protected override readCredentialRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    this.readCalls += 1
    return super.readCredentialRecord(key)
  }

  protected override modifyCredentialRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    this.modifyCalls += 1
    return super.modifyCredentialRecord(key, mutate)
  }
}
