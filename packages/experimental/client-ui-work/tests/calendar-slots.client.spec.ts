/** Start of a new calendar entry and grouping of suggested times. */
import { describe, expect, it } from 'vitest'
import { groupProposals, nextFreeStart, type SlotProposal } from '../src/client/calendar/slots.ts'

const proposal = (taskId: string, from: number, to: number): SlotProposal =>
  ({ taskId: taskId, day: 0, from, to, kind: 'focus', who: null })

describe('nextFreeStart', () => {
  it('takes the next half hour, never the present one', () => {
    expect(nextFreeStart(9)).toEqual({ day: 0, from: 9.5, to: 10.5 })
    expect(nextFreeStart(9.4)).toEqual({ day: 0, from: 9.5, to: 10.5 })
    expect(nextFreeStart(9.5)).toEqual({ day: 0, from: 10, to: 11 })
  })

  it('moves to the next morning when less than an hour of the day is left', () => {
    expect(nextFreeStart(22.4)).toEqual({ day: 0, from: 22.5, to: 23.5 })
    expect(nextFreeStart(22.6)).toEqual({ day: 0, from: 23, to: 24 })
    expect(nextFreeStart(23.2)).toEqual({ day: 1, from: 9, to: 10 })
  })
})

describe('groupProposals', () => {
  it('draws one or two times side by side and three or more overlapping ones as one group', () => {
    const groups = groupProposals([
      proposal('late', 15, 16), proposal('a', 9, 10), proposal('b', 9.5, 11), proposal('c', 10.5, 12), proposal('d', 13, 14), proposal('e', 13, 15),
    ])
    expect(groups.map(group => [group.id, group.from, group.to, group.items.length])).toEqual([
      ['group:9', 9, 12, 3], ['prop:e', 13, 15, 1], ['prop:d', 13, 14, 1], ['prop:late', 15, 16, 1],
    ])
  })
})
