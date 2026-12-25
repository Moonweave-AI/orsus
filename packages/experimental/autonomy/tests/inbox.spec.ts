import { describe, expect, it } from 'vitest'
import { InboxItemId, type HumanInboxItem, type HumanInboxService, type NewInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import { AutonomyNoRecipient, createHumanInboxPort, type AutonomyActionRecord } from '../src/index.ts'
import { DutyId, ResidentId } from './harness.ts'

const ITEM_OPTIONS = { now: () => 0, ttlMs: 60_000 }

const record: AutonomyActionRecord = {
  residentId: ResidentId('ada'), session: 's1' as AutonomyActionRecord['session'], dutyId: DutyId('d'),
  toolName: 'mail', actionClass: 'external-send', level: 1, arguments: { to: 'x' }, untrusted: true,
}

function fake(): { readonly posted: NewInboxItem[]; readonly states: Map<string, HumanInboxItem['state']>; readonly inbox: Pick<HumanInboxService, 'post' | 'get' | 'describeToolApproval'> } {
  const posted: NewInboxItem[] = []
  const states = new Map<string, HumanInboxItem['state']>()
  const inbox: Pick<HumanInboxService, 'post' | 'get' | 'describeToolApproval'> = {
    post: (item) => {
      posted.push(item)
      const stored: HumanInboxItem = {
        id: InboxItemId(`item-${posted.length}`), kind: item.kind, to: item.to, from: item.from, title: item.title, body: item.body,
        basis: item.basis ?? {}, section: item.section ?? item.kind, state: 'open', createdAt: 1,
      }
      states.set(stored.id, 'open')
      return Promise.resolve(stored)
    },
    describeToolApproval: () => ({ approved: () => false, decision: () => undefined, release: () => {} }),
    get: id => ({ id, state: states.get(id) ?? 'done' }) as HumanInboxItem,
  }
  return { posted, states, inbox }
}

describe('human inbox port', () => {
  it('posts a draft to the charter humans and returns the item id', async () => {
    const { posted, inbox } = fake()
    const port = createHumanInboxPort(inbox, () => ['alice'], ['fallback'], 2000, ITEM_OPTIONS)
    expect(await port.postDraft(record)).toBe('item-1')
    expect(posted[0]).toMatchObject({ kind: 'draft', to: ['alice'], section: 'drafts', from: { kind: 'agent', resident: 'ada' } })
    expect(posted[0]!.body).toContain('untrusted input')
    expect(posted[0]!.body).toContain('{"to":"x"}')
    expect(posted[0]!.wording).toMatchObject({
      title: { key: 'autonomy.draft' }, body: { key: 'autonomy.action-untrusted', params: { input: '{"to":"x"}' } },
    })
  })

  it('posts a report to the fallback when the charter names no human', async () => {
    const { posted, inbox } = fake()
    const port = createHumanInboxPort(inbox, () => [], ['fallback'], 2000, ITEM_OPTIONS)
    await port.postReport({ ...record, untrusted: false })
    expect(posted[0]).toMatchObject({ kind: 'brief', to: ['fallback'], section: 'reports' })
    expect(posted[0]!.body).not.toContain('untrusted')
  })

  it('refuses without a recipient', async () => {
    const { posted, inbox } = fake()
    const port = createHumanInboxPort(inbox, () => [], [], 2000, ITEM_OPTIONS)
    await expect(port.postDraft(record)).rejects.toThrow(AutonomyNoRecipient)
    await expect(port.postReport(record)).rejects.toMatchObject({ code: 'no-recipient', resident: 'ada' })
    expect(posted).toEqual([])
  })

  it('truncates long arguments in the body', async () => {
    const { posted, inbox } = fake()
    const port = createHumanInboxPort(inbox, () => ['alice'], [], 20, ITEM_OPTIONS)
    await port.postDraft({ ...record, arguments: { text: 'x'.repeat(500) } })
    await port.postReport({ ...record, arguments: { text: 'x'.repeat(500) } })
    for (const item of posted) {
      expect(item.body).toContain('... (truncated, 511 characters)')
      expect(item.body.length).toBeLessThan(200)
    }
  })

  it('reuses an open draft for the same resident, tool and arguments', async () => {
    const { posted, states, inbox } = fake()
    const port = createHumanInboxPort(inbox, () => ['alice'], [], 2000, ITEM_OPTIONS)
    const first = await port.postDraft(record)
    expect(await port.postDraft(record)).toBe(first)
    const other = await port.postDraft({ ...record, arguments: { to: 'y' } })
    expect(other).not.toBe(first)
    expect(await port.postDraft({ ...record, residentId: ResidentId('bob') })).not.toBe(first)
    expect(posted).toHaveLength(3)
    states.set(first, 'rejected')
    expect(await port.postDraft(record)).not.toBe(first)
    expect(posted).toHaveLength(4)
  })

  it('tags drafts, reports, memory confirmations, and suspended continuations with resident spaceId', async () => {
    const { posted, inbox } = fake()
    const suspended: NewInboxItem[] = []
    const fullInbox = {
      ...inbox,
      suspendToolCall: (suspension: { readonly item: NewInboxItem }) => {
        suspended.push(suspension.item)
        return Promise.resolve({ id: InboxItemId('susp-1') } as HumanInboxItem)
      },
      consumeContinuation: () => Promise.resolve(undefined),
    }
    const port = createHumanInboxPort(fullInbox, () => ['alice'], [], 2000, ITEM_OPTIONS, () => 'spc-alpha')
    await port.postDraft(record)
    await port.postReport(record)
    await port.postMemoryConfirmation?.({
      residentId: record.residentId, session: record.session, fact: 'f-1' as never, statement: 'Uses pnpm',
    })
    await port.continuations?.suspend({
      residentId: record.residentId,
      session: record.session,
      activation: { id: 'act-1', session: record.session, turn: 1 } as never,
      callId: 'c-1' as never,
      toolName: 'dispatch_swarm_wave',
      actionClass: 'external-send',
      arguments: '{"wave":1}',
      reason: 'Needs approval',
      untrusted: false,
      askedBy: { actionClass: 'external-send', level: 2, mode: 'auto', by: 'rule', rule: 'static-ask:send' },
    })
    expect(suspended[0]?.askedBy).toEqual({ actionClass: 'external-send', level: 2, mode: 'auto', by: 'rule', rule: 'static-ask:send' })
    await port.continuations?.suspend({
      residentId: record.residentId, session: record.session, activation: { id: 'act-2', session: record.session, turn: 2 } as never,
      callId: 'c-2' as never, toolName: 'dispatch_swarm_wave', actionClass: 'external-send', arguments: '{}', reason: 'Needs approval', untrusted: false,
    })
    expect(suspended[1]).not.toHaveProperty('askedBy')
    expect(posted.map(entry => entry.spaceId)).toEqual(['spc-alpha', 'spc-alpha', 'spc-alpha'])
    expect(suspended.map(entry => entry.spaceId)).toEqual(['spc-alpha', 'spc-alpha'])
  })
})
