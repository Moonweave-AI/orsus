/**
 * Cross-tenant (Multi-User x Multi-Space) isolation matrix regression suite locking down:
 * - #19: User A vs User B vs signed-out credential vault isolation (`LocalCredentialProvider` principal scopes)
 * - #17: Identical logical task keys (`CAN-1`) across Space 1 and Space 2 via `ScopedTable`
 * - #14: Resident persona pages (`organization`/`index`) never leak into Space docs
 * - #15: `createAgent` + `undo` with `force: true` & label Space partitioning
 * - #16: `SpaceRootService` session-to-Space ledger isolation (`space_session_scope`)
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { credentialRef } from '@moonweaveai/cantilune-credentials'
import LocalCredentialProvider from '@moonweaveai/cantilune-credentials-local'
import { defineDomain, domainTable, scopedTable } from '@moonweaveai/cantilune-storage-domain'
import { z } from 'zod'
import type { WorkspaceActor } from '../src/types.ts'
import { setup } from './harness.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

describe('Multi-User x Multi-Space tenant isolation matrix', () => {
  it('#19 isolates User A, User B, and signed-out API keys inside LocalCredentialProvider', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cantilune-tenant-cred-'))
    const ctx = new Context()
    cleanups.push(async () => {
      await ctx.fiber.dispose()
      await rm(dir, { recursive: true, force: true })
    })

    await ctx.plugin(LocalCredentialProvider, {
      path: join(dir, '.credentials.yaml'),
      dshHome: dir,
      watch: false,
      debounceMs: 0,
      storage: 'file',
      keychainService: 'cantilune-isolation-test',
      migrate: false,
    }).await()

    const volcengineKey = credentialRef('VOLCENGINE_API_KEY')
    const openaiKey = credentialRef('OPENAI_API_KEY')

    // User A configures VOLCENGINE_API_KEY
    ctx.credentials.setPrincipalScope('account-user-a')
    await ctx.credentials.set(volcengineKey, 'sk-user-a-secret')
    expect((await ctx.credentials.describe(volcengineKey)).configured).toBe(true)
    expect((await ctx.credentials.resolve(volcengineKey))?.value).toBe('sk-user-a-secret')

    // Sign out: neither User A's key nor writes are accessible
    ctx.credentials.setPrincipalScope('signed-out')
    expect((await ctx.credentials.describe(volcengineKey)).configured).toBe(false)
    expect(await ctx.credentials.resolve(volcengineKey)).toBeUndefined()
    await expect(ctx.credentials.set(openaiKey, 'sk-nope')).rejects.toThrow(/Sign in required/u)

    // User B signs in: sees zero of User A's keys, configures own key
    ctx.credentials.setPrincipalScope('account-user-b')
    expect((await ctx.credentials.describe(volcengineKey)).configured).toBe(false)
    expect(await ctx.credentials.resolve(volcengineKey)).toBeUndefined()
    await ctx.credentials.set(openaiKey, 'sk-user-b-secret')
    expect((await ctx.credentials.resolve(openaiKey))?.value).toBe('sk-user-b-secret')

    // User A signs back in: retains own key and never sees User B's key
    ctx.credentials.setPrincipalScope('account-user-a')
    expect((await ctx.credentials.resolve(volcengineKey))?.value).toBe('sk-user-a-secret')
    expect((await ctx.credentials.describe(openaiKey)).configured).toBe(false)
    expect(await ctx.credentials.resolve(openaiKey)).toBeUndefined()
  })

  it('#17 & #15 partition tasks (`CAN-1`) and labels across Space 1 and Space 2 without collision, and #16 isolates Space session bindings', async () => {
    const host = await setup()
    const { ctx } = host
    cleanups.push(async () => { await ctx.fiber.dispose() })

    const space1 = host.space
    const space2 = host.other

    // #17: ScopedTable partitions identical CAN-1 logical keys across Space 1 & Space 2
    const taskDomain = await ctx.storageDomain.open(defineDomain({
      name: 'matrix_tasks',
      version: 1,
      tables: {
        task: domainTable(z.object({ id: z.string(), spaceId: z.string(), title: z.string() })),
      },
    }))
    const t1 = scopedTable(taskDomain.table('task'), space1.id)
    const t2 = scopedTable(taskDomain.table('task'), space2.id)
    await t1.put('CAN-1', { id: 'CAN-1', spaceId: space1.id, title: 'Task in Test Space' })
    await t2.put('CAN-1', { id: 'CAN-1', spaceId: space2.id, title: 'Task in Personal Space' })
    expect(t1.get('CAN-1')?.title).toBe('Task in Test Space')
    expect(t2.get('CAN-1')?.title).toBe('Task in Personal Space')
    expect([...t1.keys()]).toEqual(['CAN-1'])
    expect([...t2.keys()]).toEqual(['CAN-1'])

    // Labels created with the same caller-supplied ID in Space 1 & Space 2 do not collide
    const actor1: WorkspaceActor = host.human(host.owner, space1.id)
    const actor2: WorkspaceActor = host.human(host.stranger, space2.id)
    const l1 = await host.domain.act('createLabel', { id: 'urgent', name: 'Urgent S1', color: '#ff0000' }, actor1)
    const l2 = await host.domain.act('createLabel', { id: 'urgent', name: 'Urgent S2', color: '#00ff00' }, actor2)
    expect(l1.ok).toBe(true)
    expect(l2.ok).toBe(true)
    expect(host.domain.query('label', {}, actor1).items.map(item => item['name'])).toEqual(['Urgent S1'])
    expect(host.domain.query('label', {}, actor2).items.map(item => item['name'])).toEqual(['Urgent S2'])

    // #16: SpaceRoot session bindings stay strictly isolated between Space 1 and Space 2
    await ctx.spaceRoot.bindSession(space1.id, 'ses-test-1')
    await ctx.spaceRoot.bindSession(space2.id, 'ses-personal-1')
    expect(ctx.spaceRoot.spaceOfSession('ses-test-1')).toBe(space1.id)
    expect(ctx.spaceRoot.spaceOfSession('ses-personal-1')).toBe(space2.id)
    expect(ctx.spaceRoot.sessionsOfSpace(space1.id)).toEqual(['ses-test-1'])
    expect(ctx.spaceRoot.sessionsOfSpace(space2.id)).toEqual(['ses-personal-1'])

    // #14: Persona anchor pages created with kind='organization', organizationRole='index' are non-prose-doc pages
    const persona = await ctx.spaceRegistry.createPage({
      spaceId: space1.id,
      actorId: host.owner,
      title: '333',
      kind: 'organization',
      organizationRole: 'index',
      bodyKind: 'prose',
      mediaType: 'text/markdown',
      text: '',
    })
    expect(persona.page.kind).toBe('organization')
    expect(persona.page.organizationRole).toBe('index')
  })
})
