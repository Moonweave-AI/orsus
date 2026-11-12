import { describe, expect, it } from 'vitest'
import { InboxItemId, type HumanInboxItem, type HumanInboxService, type NewInboxItem } from '@moonweaveai/dsh-experimental-human-inbox'
import { AutonomyNoRecipient, createHumanInboxPort, type AutonomyActionRecord } from '../src/index.ts'
import { DutyId, ResidentId } from './harness.ts'

const record: AutonomyActionRecord = {
  residentId: ResidentId('ada'), session: 's1' as AutonomyActionRecord['session'], dutyId: DutyId('d'),
  toolName: 'mail', actionClass: 'external-send', level: 1, arguments: { to: 'x' }, untrusted: true,
}

function fake(): { readonly posted: NewInboxItem[]; readonly inbox: Pick<HumanInboxService, 'post'> } {
  const posted: NewInboxItem[] = []
  const inbox: Pick<HumanInboxService, 'post'> = {
    post: (item) => {
      posted.push(item)
      const stored: HumanInboxItem = {
        id: InboxItemId(`item-${posted.length}`), kind: item.kind, to: item.to, from: item.from, title: item.title, body: item.body,
        basis: item.basis ?? {}, section: item.section ?? item.kind, state: 'open', createdAt: 1,
      }
      return Promise.resolve(stored)
    },
  }
  return { posted, inbox }
}

describe('human inbox port', () => {
  it('posts a draft to the charter humans and returns the item id', async () => {
    const { posted, inbox } = fake()
    const port = createHumanInboxPort(inbox, () => ['alice'], ['fallback'])
    expect(await port.postDraft(record)).toBe('item-1')
    expect(posted[0]).toMatchObject({ kind: 'draft', to: ['alice'], section: 'drafts', from: { kind: 'agent', resident: 'ada' } })
    expect(posted[0]!.body).toContain('untrusted input')
    expect(posted[0]!.body).toContain('{"to":"x"}')
  })

  it('posts a report to the fallback when the charter names no human', async () => {
    const { posted, inbox } = fake()
    const port = createHumanInboxPort(inbox, () => [], ['fallback'])
    await port.postReport({ ...record, untrusted: false })
    expect(posted[0]).toMatchObject({ kind: 'brief', to: ['fallback'], section: 'reports' })
    expect(posted[0]!.body).not.toContain('untrusted')
  })

  it('refuses without a recipient', async () => {
    const { posted, inbox } = fake()
    const port = createHumanInboxPort(inbox, () => [], [])
    await expect(port.postDraft(record)).rejects.toThrow(AutonomyNoRecipient)
    await expect(port.postReport(record)).rejects.toMatchObject({ code: 'no-recipient', resident: 'ada' })
    expect(posted).toEqual([])
  })
})
