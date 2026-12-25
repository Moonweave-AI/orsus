/** Tests for the shared announcements of the per-member aggregates. */
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { Context } from '@moonweaveai/cordis'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { describe, expect, it, vi } from 'vitest'
import { AggregateAnnouncer, AggregateRevisions } from '../src/member-aggregate.ts'

const members = [
  { principalId: 'ada', status: 'active' },
  { principalId: 'ben', status: 'active' },
  { principalId: 'cyd', status: 'removed' },
]

function host() {
  const announce = vi.fn()
  const error = vi.fn()
  const listMembers = vi.fn((_spaceId: string) => members)
  const ctx = { spaceRegistry: { listMembers }, workspaceDomain: { announce }, logger: { error } } as object as Context
  return { ctx, announce, error, listMembers }
}

describe('AggregateRevisions', () => {
  it('keeps the revision while the content is the same and raises it when the content changes', () => {
    const revisions = new AggregateRevisions()
    const actor: WorkspaceActor = { kind: 'human', id: 'ada', spaceId: 's1' }
    const first = revisions.stamp(actor, 'a')
    expect(revisions.stamp(actor, 'a')).toBe(first)
    expect(revisions.stamp(actor, 'b')).toBeGreaterThan(first)
  })
})

describe('AggregateAnnouncer', () => {
  it('builds once for several changes in one turn and announces only changed active members', async () => {
    const { ctx, announce } = host()
    const revisions: Record<string, number> = { ada: 1, ben: 1 }
    const revisionOf = vi.fn((actor: WorkspaceActor) => revisions[actor.id]!)
    const announcer = new AggregateAnnouncer(ctx, 'home', revisionOf)
    announcer.mark('s1')
    announcer.mark('s1')
    expect(revisionOf).not.toHaveBeenCalled()
    await nextTurn()
    expect(revisionOf).toHaveBeenCalledTimes(2)
    expect(announce.mock.calls).toEqual([['s1', [
      { kind: 'home', id: 'ada', rev: 1, op: 'put' }, { kind: 'home', id: 'ben', rev: 1, op: 'put' },
    ]]])

    announcer.mark('s1')
    await nextTurn()
    expect(announce).toHaveBeenCalledTimes(1)

    revisions['ben'] = 2
    announcer.mark('s1')
    await nextTurn()
    expect(announce).toHaveBeenLastCalledWith('s1', [{ kind: 'home', id: 'ben', rev: 2, op: 'put' }])
  })

  it('logs a failed build and still announces the other Spaces', async () => {
    const { ctx, announce, error, listMembers } = host()
    const failure = new Error('unreadable')
    listMembers.mockImplementation((spaceId) => {
      if (spaceId === 'broken') throw failure
      return members
    })
    const announcer = new AggregateAnnouncer(ctx, 'home', () => 1)
    announcer.mark('broken')
    announcer.mark('s1')
    await nextTurn()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('home'), failure)
    expect(announce).toHaveBeenCalledTimes(1)
  })

  it('drops announcements that have not run when disposed', async () => {
    const { ctx, announce } = host()
    const announcer = new AggregateAnnouncer(ctx, 'home', () => 1)
    announcer.mark('s1')
    announcer.dispose()
    await nextTurn()
    expect(announce).not.toHaveBeenCalled()
  })
})
