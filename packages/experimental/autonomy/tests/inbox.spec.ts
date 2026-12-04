import { describe, expect, it } from 'vitest'
import { InboxItemId, type HumanInboxItem, type HumanInboxService, type NewInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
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
})
