/** The workspace sync reader shares only eligible Space text and keeps conversations private. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type { VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import Space, { type SessionBinding } from '@moonweaveai/orsus-space'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/orsus-storage-json'
import { expect, it, onTestFinished, vi } from 'vitest'
import { workspaceSources } from '../src/workspace-sources.ts'

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'orsus-sync-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await ctx.plugin(Storage)
  const backend = new JsonStorageBackend(root)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  ctx.effect(() => () => backend.close(), 'workspace-sync:test-backend')
  await ctx.plugin(Space)
  const space = ctx.spaceRegistry
  const { id } = await space.createSpace('Atlas')
  await space.setMember(id, 'owner', 'owner')
  const caller: VerifiedSpaceMember = {
    kind: 'space-member',
    spaceId: brandString<VerifiedSpaceMember['spaceId']>(id),
    principalId: brandString<VerifiedSpaceMember['principalId']>('owner'),
  }
  const sharedRevision = vi.fn((page: string, revision: string) => space.resolveReadableRevision(page, 'owner', revision) !== undefined)
  const sources = async () => {
    const result = []
    for await (const row of workspaceSources(ctx, {
      caller, sharedRevision, signal: new AbortController().signal, authorize() {},
    })) result.push(row)
    return result
  }
  return { ctx, space, spaceId: id, sources }
}

it('excludes private ancestors, other Spaces and credentials, and rechecks sharing before commit', async () => {
  const { space, spaceId, sources } = await setup()
  const make = (text: string, parentId?: string, owner = spaceId) => space.createPage({
    spaceId: owner, title: 'Document', bodyKind: 'prose', mediaType: 'text/plain', kind: 'content', text,
    ...(parentId === undefined ? {} : { parentId }),
  })
  const visible = await make('Shared release plan')
  const hidden = await make('Only for the owner')
  await make('Private child', hidden.page.id)
  await space.setAudience(hidden.page.id, 'private', 'owner')
  await make('Bearer mock-credential-placeholder')
  await make('Another Space', undefined, (await space.createSpace('Other')).id)
  const rows = await sources()
  expect(rows.map(row => row.text)).toEqual(['Document\nShared release plan'])
  expect(rows[0]?.readable()).toBe(true)
  await space.setAudience(visible.page.id, 'private', 'owner')
  expect(rows[0]?.readable()).toBe(false)
})

it('reads only bound conversations, skips inherited Sessions and releases each cut', async () => {
  const { ctx, space, spaceId, sources } = await setup()
  const binding = (sessionId: string, owner = spaceId): SessionBinding => ({
    sessionId, agentId: 'agent', pageId: 'page', spaceId: owner, purpose: 'conversation',
    name: 'Assistant', avatar: { kind: 'monogram' },
    location: { spaceTitle: 'Atlas', pages: [], project: null, incomplete: false },
  })
  const allowed = vi.spyOn(space, 'sessionBindings').mockReturnValue([
    binding('thread'), binding('inherited'), binding('elsewhere', 'other'), binding('resident'),
    { ...binding('task'), purpose: 'task' },
  ])
  const dispose = vi.fn()
  const observeSession = vi.fn((id: string) => Promise.resolve({
    header: { id, ...(id === 'inherited' ? { parentSession: 'parent' } : {}) },
    inheritedEventCount: 0, [Symbol.dispose]: dispose,
    events: [
      { type: 'user/message', seq: 0, surfaceOp: 'append', time: '2026-01-01T00:00:00.000Z',
        data: { source: { kind: 'user', ownerEntry: true, rpcId: 'human' }, content: [{ type: 'text', text: 'My notes' }] } },
      { type: 'user/message', seq: 1, surfaceOp: 'append', time: '2026-01-01T00:00:00.000Z',
        data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'Runtime prefix' }] } },
    ],
  }))
  ctx.provide('sessionQuery', { observeSession })
  ctx.provide('residentBindings', { boundResidentId: (id: string) => id === 'resident' ? 'owner' : undefined })
  const rows = await sources()
  expect(rows).toMatchObject([{ kind: 'session', sessionId: 'thread', text: 'My notes', role: 'user' }])
  expect(observeSession.mock.calls.map(([id]) => id)).toEqual(['thread', 'inherited'])
  expect(dispose).toHaveBeenCalledTimes(2)
  allowed.mockReturnValue([])
  expect(rows[0]?.readable()).toBe(false)
})

it('reads active work and only Space-wide group messages, excluding DMs and groups without a Space owner', async () => {
  const { ctx, spaceId, sources } = await setup()
  const messages = vi.fn()
  const task = { id: 'task', rev: 1, title: 'Equipment', desc: 'Calibrate' }
  const group = { id: 'local', kind: 'group', members: ['owner', 'resident'] }
  const message = { id: 'message', text: 'Shared calibration update', conv: group.id, at: 1_760_000_000_000 }
  const rows: Record<string, readonly object[]> = {
    project: [{ id: 'project', name: 'Atlas' }, { id: 'archive', name: 'Archived', status: 'archived' }],
    task: [task, { id: 'deleted', title: 'Deleted', trashed: true }],
    goal: [{ id: 'goal', title: 'Release' }],
    group: [
      group, { ...group, id: 'dm', kind: 'dm' }, { ...group, id: 'unknown', members: ['owner'] },
      { ...group, id: 'foreign', members: ['owner', 'foreign'] }, { ...group, id: 'private', members: ['resident'] },
    ],
    message: [message, { ...message, deleted: true }, { ...message, conv: 'foreign' }],
  }
  ctx.provide('residents', {
    get: (id: string) => ({ charter: { personaPage: { spaceId: id === 'resident' ? spaceId : 'other' } } }),
  })
  ctx.provide('workspaceDomain', {
    listKinds: () => Object.keys(rows),
    query(kind: string, filter: object, actor: object) {
      expect(actor).toEqual({ kind: 'human', id: 'owner', spaceId })
      if (kind === 'message') messages(filter)
      return { items: rows[kind], nextCursor: null }
    },
    get: (kind: string) => rows[kind]?.[0],
  })
  const accepted = await sources()
  expect(accepted.map(row => row.text)).toEqual(['Atlas', 'Equipment\nCalibrate', 'Release', message.text])
  expect(messages).toHaveBeenCalledExactlyOnceWith({ where: { conv: group.id } })
  expect(accepted.every(row => row.readable())).toBe(true)
  rows['task'] = [{ ...task, rev: 2 }]
  expect(accepted.find(row => row.kind === 'task')?.readable()).toBe(false)
})
