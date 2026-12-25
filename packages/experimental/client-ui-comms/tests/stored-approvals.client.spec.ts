/** Tests for the Session status that open Inbox approvals publish. */
import { describe, expect, it, vi } from 'vitest'
import type { InboxEntity } from '../src/kinds.ts'
import { publishStoredApprovals, storedApprovalSession, type StoredApprovalInteraction } from '../src/session/stored-approvals.ts'

const approval = (id: string, sessionId: string | undefined, over: object = {}): InboxEntity => ({
  id, kind: 'approval', status: 'open', title: 'Run a command', body: '', at: 1, agent: 'atlas',
  toolCall: { toolName: 'bash', input: {}, ...(sessionId === undefined ? {} : { sessionId }) },
  ...over,
}) as never

describe('stored approval status', () => {
  it('names the Session of an open request, except in Messages', () => {
    expect(storedApprovalSession(approval('a', 's1'))).toBe('s1')
    expect(storedApprovalSession(approval('b', 's1', { status: 'approved' }))).toBeUndefined()
    expect(storedApprovalSession(approval('c', 's1', { channelId: 'general' }))).toBeUndefined()
    expect(storedApprovalSession(approval('d', undefined))).toBeUndefined()
  })

  it('publishes one value per waiting Session and withdraws it with the last request', async () => {
    let items = [approval('a', 's1'), approval('b', 's1'), approval('c', 's2')]
    let changed = (): void => {}
    const live = new Map<string, StoredApprovalInteraction>()
    const settle: (() => Promise<void>)[] = []
    const publish = vi.fn((interaction: StoredApprovalInteraction, delegate: () => Promise<void>) => {
      live.set(interaction.sessionId, interaction)
      settle.push(delegate)
      return () => { live.delete(interaction.sessionId) }
    })
    const stopped = vi.fn()
    const dispose = publishStoredApprovals(publish, () => items, (listener) => { changed = listener; return stopped })
    expect([...live.keys()]).toEqual(['s1', 's2'])
    expect(live.get('s1')).toMatchObject({ kind: 'stored-approval', key: 'stored-approval:s1' })

    items = [approval('b', 's1')]
    changed()
    expect([...live.keys()]).toEqual(['s1'])
    expect(publish).toHaveBeenCalledTimes(2)
    await Promise.all(settle.map(run => run()))

    dispose()
    expect(live.size).toBe(0)
    expect(stopped).toHaveBeenCalledOnce()
  })
})
