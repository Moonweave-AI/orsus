/** What an agent is told about its own open Inbox items, and that nobody else's items reach it. */
import { ResidentId, type MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import { describe, expect, it, vi } from 'vitest'
import { openQuestionsOf, type OwnInboxReader } from '../src/open-questions.ts'

type Item = ReturnType<OwnInboxReader['list']>['items'][number]

const scout = ResidentId('scout')
const people: readonly MemberRef[] = [
  { kind: 'human', principal: 'ana' }, { kind: 'agent', resident: ResidentId('lead') }, { kind: 'human', principal: 'bo' },
]
const item = (id: string, over: Partial<Item> = {}): Item => ({
  id, kind: 'question', title: 'Scout', body: `Question ${id}?`, from: { kind: 'agent', resident: 'scout' }, basis: {}, ...over,
})
const inboxOf = (items: Readonly<Record<string, readonly Item[]>>) => {
  const list = vi.fn<OwnInboxReader['list']>(principal => ({ items: items[principal] ?? [] }))
  return { list }
}

describe('open questions of an agent', () => {
  it('reads the open items of the people it reports to and names each question once', () => {
    const inbox = inboxOf({ ana: [item('1'), item('2', { kind: 'approval', title: 'Deploy the site', body: 'details' })], bo: [item('1')] })
    expect(openQuestionsOf(inbox, scout, people)).toEqual(['Question 1?', 'Deploy the site'])
    expect(inbox.list.mock.calls).toEqual([
      ['ana', undefined, { limit: 200, states: ['open'] }], ['bo', undefined, { limit: 200, states: ['open'] }],
    ])
  })

  it('leaves out items of other agents and people and items that ask for nothing', () => {
    const inbox = inboxOf({ ana: [
      item('1', { from: { kind: 'agent', resident: 'relay' } }), item('2', { from: { kind: 'human' } }), item('3', { kind: 'brief' }),
    ] })
    expect(openQuestionsOf(inbox, scout, people)).toEqual([])
  })

  it('stays short', () => {
    const many = Array.from({ length: 12 }, (_, index) => item(String(index), { body: 'x'.repeat(400) }))
    const asked = openQuestionsOf(inboxOf({ ana: many }), scout, people)
    expect(asked).toHaveLength(8)
    expect(asked[0]).toHaveLength(301)
    const emojiStraddle = `${'x'.repeat(299)}😀tail`
    const inbox = inboxOf({ ana: [item('emoji', { body: emojiStraddle }), item('blank', { body: '   ' })] })
    const clipped = openQuestionsOf(inbox, scout, [{ kind: 'human', principal: 'ana' }, { kind: 'human', principal: 'ana' }])
    expect(clipped).toEqual([`${'x'.repeat(299)}…`])
    expect(inbox.list).toHaveBeenCalledTimes(1)
  })
})
