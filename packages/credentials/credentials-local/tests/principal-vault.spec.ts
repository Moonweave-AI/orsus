/** Multi-user principal vault isolation for references and user-scoped OAuth records. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { credentialKey, credentialRef } from '@moonweaveai/orsus-credentials'
import { LocalCredentialProvider } from '../src/index.ts'

describe('LocalCredentialProvider principal vault isolation', () => {
  const dirs: string[] = []
  const contexts: Context[] = []
  const envBackup = new Map<string, string | undefined>()

  function setEnv(name: string, value: string | undefined): void {
    if (!envBackup.has(name)) envBackup.set(name, process.env[name])
    if (value === undefined) Reflect.deleteProperty(process.env, name)
    else process.env[name] = value
  }

  async function mount(filename: string): Promise<{ ctx: Context; credentials: LocalCredentialProvider }> {
    const ctx = new Context()
    contexts.push(ctx)
    const fiber = ctx.plugin(LocalCredentialProvider, { path: filename, watch: false })
    await fiber.await()
    return { ctx, credentials: ctx.credentials as LocalCredentialProvider }
  }

  afterEach(async () => {
    for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    for (const [name, value] of envBackup) {
      if (value === undefined) Reflect.deleteProperty(process.env, name)
      else process.env[name] = value
    }
    envBackup.clear()
  })

  it('keeps legacy local-owner mode unchanged when principalScope is null', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cred-principal-legacy-'))
    dirs.push(dir)
    const file = join(dir, '.credentials.yaml')
    setEnv('VOLCENGINE_API_KEY', 'env-volc')
    const { credentials } = await mount(file)

    expect(credentials.principalScope()).toBeNull()
    expect(await credentials.resolve(credentialRef('VOLCENGINE_API_KEY'))).toEqual({
      value: 'env-volc',
      source: 'env',
    })
    await credentials.set(credentialRef('VOLCENGINE_API_KEY'), 'legacy-file-volc')
    expect(await credentials.resolve(credentialRef('VOLCENGINE_API_KEY'))).toEqual({
      value: 'legacy-file-volc',
      source: 'file',
    })
  })

  it('isolates refs and llm-pi-ai OAuth records across User A, signed-out, and User B, surviving reload', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cred-principal-iso-'))
    dirs.push(dir)
    const file = join(dir, '.credentials.yaml')
    setEnv('VOLCENGINE_API_KEY', 'ambient-env-leak')
    setEnv('OPENAI_API_KEY', 'ambient-openai-leak')

    const { ctx, credentials } = await mount(file)
    const volcRef = credentialRef('VOLCENGINE_API_KEY')
    const openaiRef = credentialRef('OPENAI_API_KEY')
    const systemKey = credentialKey('orsus-account-platform', 'default')
    const anthropicOAuth = credentialKey('llm-pi-ai', 'anthropic')
    const openaiOAuth = credentialKey('llm-pi-ai', 'openai')

    // Pre-existing legacy file ref and system record.
    await credentials.set(volcRef, 'legacy-file-leak')
    await credentials.modifyRecord(systemKey, () => Promise.resolve({ kind: 'grant', payload: { token: 'sys' } }))

    const refEvents: string[] = []
    const recordEvents: string[] = []
    ctx.on('credentials/reference-updated', (ref) => { refEvents.push(String(ref)) })
    ctx.on('credentials/record-updated', (key) => { recordEvents.push(String(key)) })

    // User A signs in: never sees legacy file ref or ambient env!
    credentials.setPrincipalScope('account-550e8400-e29b-41d4-a716-446655440000')
    expect(refEvents).toContain('VOLCENGINE_API_KEY')
    expect(await credentials.resolve(volcRef)).toBeUndefined()
    expect(await credentials.resolve(openaiRef)).toBeUndefined()
    expect(await credentials.describe(volcRef)).toEqual({ configured: false, writable: true })

    await credentials.set(volcRef, 'user-a-volc-key')
    await credentials.modifyRecord(anthropicOAuth, () => Promise.resolve({ kind: 'grant', payload: { access: 'tok-a' } }))
    expect(await credentials.resolve(volcRef)).toEqual({ value: 'user-a-volc-key', source: 'file' })
    expect(await credentials.describe(volcRef)).toEqual({ configured: true, source: 'file', writable: true })
    expect(await credentials.readRecord(anthropicOAuth)).toEqual({ kind: 'grant', payload: { access: 'tok-a' } })
    expect(await credentials.describeRecord(anthropicOAuth)).toEqual({ configured: true, kind: 'grant', writable: true })
    expect((await credentials.listRecords()).map(entry => String(entry.key)).sort()).toEqual([
      'llm-pi-ai/anthropic',
      'orsus-account-platform/default',
    ])

    // Sign out: credentials become unreadable and non-writable, while system records stay intact.
    refEvents.length = 0
    recordEvents.length = 0
    credentials.setPrincipalScope('signed-out')
    expect(refEvents).toContain('VOLCENGINE_API_KEY')
    expect(recordEvents).toContain('llm-pi-ai/anthropic')
    expect(await credentials.resolve(volcRef)).toBeUndefined()
    expect(await credentials.describe(volcRef)).toEqual({ configured: false, writable: false })
    await expect(credentials.set(volcRef, 'blocked')).rejects.toThrow('Sign in required to modify credentials')
    await expect(credentials.unset(volcRef)).rejects.toThrow('Sign in required to modify credentials')
    expect(await credentials.readRecord(anthropicOAuth)).toBeUndefined()
    expect(await credentials.describeRecord(anthropicOAuth)).toEqual({ configured: false, writable: false })
    await expect(
      credentials.modifyRecord(anthropicOAuth, () => Promise.resolve({ kind: 'grant', payload: { access: 'no' } })),
    ).rejects.toThrow('Sign in required to modify credentials')
    await expect(credentials.deleteRecord(anthropicOAuth)).rejects.toThrow('Sign in required to modify credentials')
    expect(await credentials.readRecord(systemKey)).toEqual({ kind: 'grant', payload: { token: 'sys' } })
    expect((await credentials.listRecords()).map(entry => String(entry.key))).toEqual([
      'orsus-account-platform/default',
    ])

    // User B signs in: sees empty vault, writes own secrets without touching User A.
    credentials.setPrincipalScope('account-user_b')
    expect(await credentials.resolve(volcRef)).toBeUndefined()
    expect(await credentials.describe(volcRef)).toEqual({ configured: false, writable: true })
    expect(await credentials.readRecord(anthropicOAuth)).toBeUndefined()
    await credentials.set(volcRef, 'user-b-volc-key')
    await credentials.modifyRecord(openaiOAuth, () => Promise.resolve({ kind: 'grant', payload: { access: 'tok-b' } }))
    expect(await credentials.resolve(volcRef)).toEqual({ value: 'user-b-volc-key', source: 'file' })
    expect((await credentials.listRecords()).map(entry => String(entry.key)).sort()).toEqual([
      'llm-pi-ai/openai',
      'orsus-account-platform/default',
    ])

    // Switch back to User A: User A's vault is intact and isolated from User B.
    credentials.setPrincipalScope('account-550e8400-e29b-41d4-a716-446655440000')
    expect(await credentials.resolve(volcRef)).toEqual({ value: 'user-a-volc-key', source: 'file' })
    expect(await credentials.readRecord(anthropicOAuth)).toEqual({ kind: 'grant', payload: { access: 'tok-a' } })
    expect(await credentials.readRecord(openaiOAuth)).toBeUndefined()

    // Cold reload from disk verifies YAML round-trip validity of encoded keys.
    await ctx.fiber.dispose()
    const reloaded = await mount(file)
    reloaded.credentials.setPrincipalScope('account-550e8400-e29b-41d4-a716-446655440000')
    expect(await reloaded.credentials.resolve(volcRef)).toEqual({ value: 'user-a-volc-key', source: 'file' })
    expect(await reloaded.credentials.readRecord(anthropicOAuth)).toEqual({ kind: 'grant', payload: { access: 'tok-a' } })

    reloaded.credentials.setPrincipalScope('account-user_b')
    expect(await reloaded.credentials.resolve(volcRef)).toEqual({ value: 'user-b-volc-key', source: 'file' })
    expect(await reloaded.credentials.readRecord(openaiOAuth)).toEqual({ kind: 'grant', payload: { access: 'tok-b' } })

    // Unset removes only the active principal's key.
    await reloaded.credentials.unset(volcRef)
    expect(await reloaded.credentials.resolve(volcRef)).toBeUndefined()
    reloaded.credentials.setPrincipalScope('account-550e8400-e29b-41d4-a716-446655440000')
    expect(await reloaded.credentials.resolve(volcRef)).toEqual({ value: 'user-a-volc-key', source: 'file' })
  })

  it('allows only the designated legacyOwnerId to inherit pre-vault top-level refs and rescoped ORSUS_API_KEY aliases', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cred-principal-legacy-owner-'))
    dirs.push(dir)
    const file = join(dir, '.credentials.yaml')
    const ctx = await mount(file)
    const { credentials } = ctx
    const legacyOwnerId = '95ca8958-85fe-4613-9c3c-d66aaacc4306'
    const otherUserId = '11111111-2222-4333-8444-555555555555'
    const cantiluneRef = credentialRef('CANTILUNE_API_KEY')
    const orsusRef = credentialRef('ORSUS_API_KEY')
    const identityKey = credentialKey('orsus-account-platform', 'identity')

    await credentials.set(cantiluneRef, 'legacy-cantilune-key')
    await credentials.modifyRecord(identityKey, () => Promise.resolve({
      kind: 'grant',
      payload: { version: 1, activeUserId: legacyOwnerId, legacyOwnerId },
    }))

    // Legacy owner inherits pre-vault top-level refs (including CANTILUNE_API_KEY -> ORSUS_API_KEY).
    credentials.setPrincipalScope(`account-${legacyOwnerId}`)
    expect(await credentials.resolve(orsusRef)).toEqual({ value: 'legacy-cantilune-key', source: 'file' })
    expect(await credentials.describe(orsusRef)).toEqual({ configured: true, source: 'file', writable: true })

    // Secondary user never inherits legacyOwnerId's top-level refs.
    credentials.setPrincipalScope(`account-${otherUserId}`)
    expect(await credentials.resolve(orsusRef)).toBeUndefined()
    expect(await credentials.describe(orsusRef)).toEqual({ configured: false, writable: true })

    // Explicit unset by legacyOwnerId clears the legacy top-level fallback cleanly.
    credentials.setPrincipalScope(`account-${legacyOwnerId}`)
    await credentials.unset(orsusRef)
    expect(await credentials.resolve(orsusRef)).toBeUndefined()
    expect(await credentials.describe(orsusRef)).toEqual({ configured: false, writable: true })
  })

  it('allows only legacyOwnerId to inherit pre-sign-in user-scoped app and OAuth records, preserving secondary-user isolation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cred-principal-legacy-records-'))
    dirs.push(dir)
    const file = join(dir, '.credentials.yaml')
    const { credentials } = await mount(file)
    const legacyOwnerId = '95ca8958-85fe-4613-9c3c-d66aaacc4306'
    const otherUserId = '22222222-3333-4444-8555-666666666666'
    const appKey = credentialKey('integrations', 'c-wechat-1')
    const oauthKey = credentialKey('llm-pi-ai', 'anthropic')
    const identityKey = credentialKey('orsus-account-platform', 'identity')

    // Pre-sign-in local records stored before any account sign-in (principalScope === null).
    await credentials.modifyRecord(appKey, () => Promise.resolve({ kind: 'grant', payload: { values: { token: 'legacy-app-tok' } } }))
    await credentials.modifyRecord(oauthKey, () => Promise.resolve({ kind: 'grant', payload: { access: 'legacy-oauth-tok' } }))
    await credentials.modifyRecord(identityKey, () => Promise.resolve({
      kind: 'grant',
      payload: { version: 1, activeUserId: legacyOwnerId, legacyOwnerId },
    }))

    // Legacy owner signs in: inherits pre-sign-in app and OAuth records.
    credentials.setPrincipalScope(`account-${legacyOwnerId}`)
    expect(await credentials.readRecord(appKey)).toEqual({ kind: 'grant', payload: { values: { token: 'legacy-app-tok' } } })
    expect(await credentials.describeRecord(appKey)).toEqual({ configured: true, kind: 'grant', writable: true })
    expect(await credentials.readRecord(oauthKey)).toEqual({ kind: 'grant', payload: { access: 'legacy-oauth-tok' } })
    expect((await credentials.listRecords()).map(entry => String(entry.key)).sort()).toEqual([
      'integrations/c-wechat-1',
      'llm-pi-ai/anthropic',
      'orsus-account-platform/identity',
    ])

    // Mutating an inherited record passes the legacy record as `current` and writes to the scoped vault.
    await credentials.modifyRecord(appKey, async (current) => {
      expect(current).toEqual({ kind: 'grant', payload: { values: { token: 'legacy-app-tok' } } })
      return { kind: 'grant', payload: { values: { token: 'rotated-app-tok' } } }
    })
    expect(await credentials.readRecord(appKey)).toEqual({ kind: 'grant', payload: { values: { token: 'rotated-app-tok' } } })

    // Non-owner account remains strictly isolated from both legacy and legacyOwnerId scoped records.
    credentials.setPrincipalScope(`account-${otherUserId}`)
    expect(await credentials.readRecord(appKey)).toBeUndefined()
    expect(await credentials.describeRecord(appKey)).toEqual({ configured: false, writable: true })
    expect(await credentials.readRecord(oauthKey)).toBeUndefined()
    expect((await credentials.listRecords()).map(entry => String(entry.key))).toEqual([
      'orsus-account-platform/identity',
    ])

    // Signed-out scope hides everything user-scoped.
    credentials.setPrincipalScope('signed-out')
    expect(await credentials.readRecord(appKey)).toBeUndefined()
    expect(await credentials.describeRecord(appKey)).toEqual({ configured: false, writable: false })

    // Explicit deletion by legacyOwnerId removes both scoped and legacy fallback copies cleanly.
    credentials.setPrincipalScope(`account-${legacyOwnerId}`)
    await credentials.deleteRecord(appKey)
    expect(await credentials.readRecord(appKey)).toBeUndefined()
    expect(await credentials.describeRecord(appKey)).toEqual({ configured: false, writable: true })
  })
  it('keeps the sign-ins of connected apps apart for each account', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cred-principal-apps-'))
    dirs.push(dir)
    const file = join(dir, '.credentials.yaml')
    const key = credentialKey('integrations', 'c-1')
    const store = (credentials: LocalCredentialProvider, token: string) =>
      credentials.modifyRecord(key, () => Promise.resolve({ kind: 'grant', payload: { token } }))
    const { ctx, credentials } = await mount(file)
    const changed: string[] = []
    ctx.on('credentials/record-updated', (updated) => { changed.push(updated) })

    credentials.setPrincipalScope('account-ann')
    await store(credentials, 'ann-token')
    credentials.setPrincipalScope('account-bob')
    expect(await credentials.readRecord(key)).toBeUndefined()
    await store(credentials, 'bob-token')
    expect(await credentials.readRecord(key)).toEqual({ kind: 'grant', payload: { token: 'bob-token' } })
    expect((await credentials.listRecords()).map(entry => entry.key)).toEqual([key])

    changed.length = 0
    credentials.setPrincipalScope('signed-out')
    expect(changed).toEqual([key])
    expect(await credentials.readRecord(key)).toBeUndefined()
    expect(await credentials.describeRecord(key)).toEqual({ configured: false, writable: false })
    expect(await credentials.listRecords()).toEqual([])
    await expect(store(credentials, 'nobody')).rejects.toThrow('Sign in required')
    await expect(credentials.deleteRecord(key)).rejects.toThrow('Sign in required')

    credentials.setPrincipalScope('account-ann')
    expect(await credentials.readRecord(key)).toEqual({ kind: 'grant', payload: { token: 'ann-token' } })
    await credentials.deleteRecord(key)
    expect(await credentials.readRecord(key)).toBeUndefined()
    credentials.setPrincipalScope('account-bob')
    expect(await credentials.readRecord(key)).toEqual({ kind: 'grant', payload: { token: 'bob-token' } })
  })

})
