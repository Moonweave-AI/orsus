/** Fact history and explicit reconciliation honor owner and shared-scope access. */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { FactId, type MemoryScope } from '@moonweaveai/orsus-experimental-memory'
import { alice, bob, day, mount, tempHome, write } from './support.ts'

const shared: MemoryScope = { layer: 'project', id: 'shared-project' }
const config = { consolidationMode: 'external', autoBackfillOnStart: false, realtimeWorkspaceSync: false } as const

describe('fact owner and scope isolation', () => {
  it('returns no foreign private history or lifecycle statements', async () => {
    const { memory } = await mount(config)
    const fact = await memory.remember(write('Private release token', { resident: bob }))
    expect(await memory.getFactHistory(alice, fact)).toEqual({ factId: fact, versions: [], lifecycleEvents: [] })
    expect((await memory.getFactHistory(bob, fact)).versions.map(version => version.id)).toEqual([fact])
  })

  it.each(['update', 'retract', 'duplicate', 'protected'] as const)('rejects a foreign explicit %s before modifying facts or audit', async (operation) => {
    const { memory } = await mount(config)
    const statement = 'Private deployment region is Zurich'
    const target = await memory.remember(write(statement, { resident: bob, pinned: operation === 'protected' }))
    const history = await memory.getFactHistory(bob, target)
    await expect(memory.recordFact(write(operation === 'duplicate' ? statement : 'Deployment region is Oslo', {
      supersedes: target, retract: operation === 'retract', validFrom: day(5),
    }))).rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
    expect(await memory.getFactHistory(bob, target)).toEqual(history)
    expect((await memory.listFacts({ resident: alice, limit: 20 })).items).toEqual([])
    expect(await memory.listGovernanceProposals({ scopes: [{ layer: 'agent', id: bob }], limit: 20 })).toEqual([])
  })

  it('rejects cross-scope and missing explicit targets without silently adding a fact', async () => {
    const { memory } = await mount(config)
    const target = await memory.remember(write('Shared deployment region', { scope: shared }))
    for (const supersedes of [target, FactId('missing-target')]) {
      await expect(memory.recordFact(write('Private replacement', { supersedes })))
        .rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
    }
    expect((await memory.listFacts({ resident: alice, limit: 20 })).items).toEqual([])
  })

  it('allows same-scope updates by shared contributors while history requires explicit read scopes', async () => {
    const { memory } = await mount(config)
    const first = await memory.remember(write('Project uses Postgres', { resident: bob, scope: shared }))
    const next = await memory.recordFact(write('Project uses SQLite', { scope: shared, supersedes: first, validFrom: day(5) }))
    expect(next.operation).toBe('UPDATE')
    expect(next.factId).toBeDefined()
    expect((await memory.getFactHistory(alice, first)).versions).toEqual([])
    const history = await memory.getFactHistory(alice, first, [shared])
    expect(new Set(history.versions.map(version => version.id))).toEqual(new Set([first, next.factId]))
    expect(history.lifecycleEvents.some(event => event.previousStatement === 'Project uses Postgres')).toBe(true)
    expect((await memory.getFactHistory(alice, first, [])).versions).toEqual([])
  })

  it('does not treat explicitly supplied private scopes as another resident grant', async () => {
    const { memory } = await mount(config)
    for (const scope of [{ layer: 'agent', id: bob }, { layer: 'session', id: 'private-session' }] satisfies MemoryScope[]) {
      const fact = await memory.remember(write('Private scope fact', { resident: bob, scope }))
      expect((await memory.getFactHistory(alice, fact, [scope])).versions).toEqual([])
      await expect(memory.recordFact(write('Private replacement', { scope, supersedes: fact })))
        .rejects.toMatchObject({ code: 'MEMORY_FACT_NOT_FOUND' })
    }
  })

  it('rejects weaker explicit updates and retractions while leaving protected requests queued', async () => {
    const { memory } = await mount(config)
    const fact = await memory.remember(write('Verified safety rule', { trust: 'verified' }))
    for (const retract of [false, true]) {
      await expect(memory.recordFact(write('Untrusted change', { trust: 'untrusted', supersedes: fact, retract })))
        .rejects.toMatchObject({ code: 'MEMORY_FORBIDDEN' })
    }
    expect((await memory.listFacts({ resident: alice, limit: 20 })).items.map(item => item.id)).toEqual([fact])
    await memory.setFactPinned(alice, fact, true)
    const proposed = await memory.recordFact(write('Request protected removal', { supersedes: fact, retract: true, trust: 'untrusted' }))
    expect(proposed).toMatchObject({ operation: 'NOOP', reason: 'protected-deletion-queued' })
  })

  it.each(['PRIVATE PREDECESSOR CONTENT', 'Visible current fact'])('does not follow poisoned history links with predecessor text %s', async (predecessorText) => {
    const home = await tempHome()
    const path = join(home, 'memory.sqlite')
    const { memory } = await mount({ ...config, path })
    const privateFact = await memory.remember(write(predecessorText, { resident: bob }))
    const ownFact = await memory.remember(write('Visible current fact'))
    const privateChild = await memory.remember(write('PRIVATE DESCENDANT CONTENT', { resident: bob }))
    const legacyChild = await memory.remember(write('PRIVATE LEGACY CONTENT', { resident: bob }))
    const db = new DatabaseSync(path)
    try {
      db.prepare('UPDATE facts SET supersedes_fact_id = ?, invalid_reason = ? WHERE id = ?')
        .run(privateFact, `edited into ${legacyChild}`, ownFact)
      db.prepare('UPDATE facts SET supersedes_fact_id = ? WHERE id = ?').run(ownFact, privateChild)
      db.prepare('UPDATE memory_lifecycle_events SET previous_statement = ?, reason = ? WHERE fact_id = ?')
        .run(predecessorText, `Superseded fact ${privateFact}`, ownFact)
    } finally { db.close() }
    const history = await memory.getFactHistory(alice, ownFact)
    expect(history.versions.map(version => version.id)).toEqual([ownFact])
    expect(history.versions[0]?.supersedesFactId).toBeUndefined()
    expect(JSON.stringify(history)).not.toContain('PRIVATE')
    expect(JSON.stringify(history)).not.toContain(privateFact)
    expect(JSON.stringify(history)).not.toContain(privateChild)
    expect(JSON.stringify(history)).not.toContain(legacyChild)
    expect((await memory.getFactHistory(alice, privateChild)).versions).toEqual([])
    await memory.updateFact(alice, ownFact, { statement: 'Visible edit', at: day(6) })
  })
})
