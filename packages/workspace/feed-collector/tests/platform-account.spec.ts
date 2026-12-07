/** Legacy saved credentials never become platform authentication. */
import { describe, expect, it } from 'vitest'
import { credentialKey, type CredentialRecord } from '@moonweaveai/cantilune-credentials'
import { PlatformAccounts } from '../src/platform-account.ts'
import type { FeedSourceId } from '../src/types.ts'

const source = 'feed-d26c6a08a591011a' as FeedSourceId
const key = credentialKey('feed-collector', 'platform-account')

function memoryStore() {
  const records = new Map<string, CredentialRecord>([[key, { kind: 'grant', payload: { version: 1, grants: {
    [source]: { account: 'legacy-owner', password: 'unverified-password', revision: 'a'.repeat(64) },
  } } }]])
  return {
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key))
      if (next) records.set(key, next)
      return records.get(key)
    },
  }
}

describe('legacy platform accounts', () => {
  it('preserves saved names for cleanup but never supplies credentials or authentication keys', async () => {
    const store = memoryStore()
    const accounts = new PlatformAccounts(store, new AbortController().signal)
    const original = await store.readRecord(key)
    expect(await accounts.connections()).toEqual([{ source, account: 'legacy-owner' }])
    expect(await accounts.connection(source)).toEqual({ source, account: 'legacy-owner' })
    expect(await accounts.accountKey(source)).toBeNull()
    expect(await accounts.credentials(source)).toBeNull()
    expect(await accounts.connectResult(source, 'new-owner', 'new-password')).toEqual({ ok: false, code: 'unavailable' })
    expect(await store.readRecord(key)).toBe(original)
    expect(await accounts.disconnect(source)).toBe(true)
    expect(await accounts.connections()).toEqual([])
    expect(await accounts.connection(source)).toBeNull()
  })

  it('rejects invalid fields without changing the legacy records', async () => {
    const store = memoryStore()
    const accounts = new PlatformAccounts(store, new AbortController().signal)
    const original = await store.readRecord(key)
    expect(await accounts.connectResult(source, '', 'pass')).toEqual({ ok: false, code: 'invalid-input' })
    expect(await accounts.connectResult(source, '   ', 'pass')).toEqual({ ok: false, code: 'invalid-input' })
    expect(await accounts.connectResult(source, 'user', '')).toEqual({ ok: false, code: 'invalid-input' })
    expect(await store.readRecord(key)).toBe(original)
  })
})
