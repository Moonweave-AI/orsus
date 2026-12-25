import { describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import type { CredentialRecord } from '@moonweaveai/orsus-credentials'
import { openIntegrationStore } from '../src/store.ts'
import { createVault } from '../src/vault.ts'
import type { ConnectionId } from '../src/types.ts'
import { connection } from './events-doubles.ts'

const open = async (media: MemoryStorageMedia) => {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media })
  return { ctx, store: await openIntegrationStore(ctx.storageDomain) }
}

describe('store', () => {
  it('claims a row once, also when two claim at the same time, and keeps rows over a restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await open(media)
    const row = connection({ scope: ['a'] })
    expect((await Promise.all([first.store.connections.claim(row), first.store.connections.claim(row)])).toSorted()).toEqual([false, true])
    await first.store.selections.put({ id: 'session/a', connections: [row.id], by: 'ada', at: 1 })
    await first.store.overrides.set({ pollSeconds: 60 })
    await first.store.close()
    await first.ctx.fiber.dispose()
    const second = await open(media)
    expect(second.store.connections.all()).toEqual([row])
    expect(second.store.selections.get('session/a')?.connections).toEqual([row.id])
    expect(second.store.overrides.get()).toEqual({ pollSeconds: 60 })
    await second.store.connections.drop([row.id])
    expect(second.store.connections.all()).toEqual([])
    await second.store.close()
    await second.ctx.fiber.dispose()
  })
})

describe('vault', () => {
  it('stores one grant record and refuses a record it cannot read', async () => {
    const records = new Map<string, CredentialRecord>()
    const vault = createVault({
      readRecord: async key => records.get(key),
      modifyRecord: async (key, mutate) => {
        const next = await mutate(records.get(key))
        if (next !== undefined) records.set(key, next)
        return next
      },
      deleteRecord: async (key) => { records.delete(key) },
    })
    const id = 'c-1' as ConnectionId
    await vault.modify(id, () => ({ values: { token: 't' } }))
    expect(records.get('integrations/c-1')).toEqual({ kind: 'grant', payload: { values: { token: 't' } } })
    expect(await vault.read(id)).toEqual({ values: { token: 't' } })
    records.set('integrations/c-1', { kind: 'grant', payload: { values: 1 } })
    await expect(vault.read(id)).rejects.toMatchObject({ problem: 'signed-out' })
    await vault.remove(id)
    expect(await vault.read(id)).toBeUndefined()
  })
})
