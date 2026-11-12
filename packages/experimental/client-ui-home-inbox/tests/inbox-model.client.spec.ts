/** Pure Inbox section placement, keyboard mapping, and labels. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { avatarLetter, failureMessage, kindKey, settledLabel } from '../src/inbox/model.ts'
import {
  accepts, actionsFor, applicableIds, isDecisionKind, moveFocus, readingKey, sectionOf,
} from '../src/inbox/sections.ts'

describe('sections', () => {
  it('places each item once, with later and cleared ahead of kind', () => {
    expect(sectionOf({ kind: 'approval', state: 'open', storedSection: 'approval' })).toBe('important')
    expect(sectionOf({ kind: 'mention', state: 'open', storedSection: 'mention' })).toBe('other')
    expect(sectionOf({ kind: 'approval', state: 'open', storedSection: 'later' })).toBe('later')
    expect(sectionOf({ kind: 'brief', state: 'open', storedSection: 'later' })).toBe('later')
    expect(sectionOf({ kind: 'approval', state: 'approved', storedSection: 'later' })).toBe('cleared')
    expect(sectionOf({ kind: 'alert', state: 'expired', storedSection: 'alert' })).toBe('cleared')
  })

  it('offers approve and reject only for an open decision kind', () => {
    expect(isDecisionKind('proposal')).toBe(true)
    expect(isDecisionKind('brief')).toBe(false)
    expect(actionsFor({ kind: 'draft', state: 'open' })).toEqual(['approved', 'rejected'])
    expect(actionsFor({ kind: 'reminder', state: 'open' })).toEqual(['done'])
    expect(actionsFor({ kind: 'approval', state: 'rejected' })).toEqual([])
    expect(accepts({ kind: 'requisition', state: 'open' }, 'rejected')).toBe(true)
    expect(accepts({ kind: 'requisition', state: 'open' }, 'done')).toBe(false)
  })

  it('keeps only the selected ids that accept the decision, in list order', () => {
    const items = [
      { id: 'a', kind: 'approval', state: 'open' },
      { id: 'b', kind: 'mention', state: 'open' },
      { id: 'c', kind: 'draft', state: 'done' },
    ]
    expect(applicableIds(items, ['b', 'a', 'missing'], 'approved')).toEqual(['a'])
    expect(applicableIds(items, ['b'], 'done')).toEqual(['b'])
    expect(applicableIds(items, [], 'done')).toEqual([])
  })

  it('moves the cursor and lands on an end when nothing is current', () => {
    expect(moveFocus([], undefined, 1)).toBeUndefined()
    expect(moveFocus(['a', 'b', 'c'], undefined, 1)).toBe('a')
    expect(moveFocus(['a', 'b', 'c'], undefined, -1)).toBe('c')
    expect(moveFocus(['a', 'b', 'c'], 'b', 1)).toBe('c')
    expect(moveFocus(['a', 'b', 'c'], 'b', -1)).toBe('a')
    expect(moveFocus(['a', 'b', 'c'], 'c', 1)).toBe('c')
    expect(moveFocus(['a', 'b', 'c'], 'a', -1)).toBe('a')
    expect(moveFocus(['a', 'b'], 'missing', 1)).toBe('a')
    expect(moveFocus(['a', 'b'], 'missing', -1)).toBe('b')
  })

  it('maps the reading keys and ignores the rest', () => {
    expect(readingKey('j')).toBe('next')
    expect(readingKey('k')).toBe('prev')
    expect(readingKey('a')).toBe('approved')
    expect(readingKey('r')).toBe('rejected')
    expect(readingKey('e')).toBe('done')
    expect(readingKey('A')).toBeUndefined()
  })
})

describe('labels', () => {
  it('names the known kinds and falls back for the rest', () => {
    expect(kindKey('assignment')).toBe('kind.assignment')
    expect(kindKey('custom')).toBe('kind.unknown')
  })

  it('names a settled state and skips an open item', () => {
    expect(settledLabel('open')).toBeUndefined()
    expect(settledLabel('approved')).toBe('state.approved')
    expect(settledLabel('rejected')).toBe('state.rejected')
    expect(settledLabel('done')).toBe('state.done')
    expect(settledLabel('expired')).toBe('state.expired')
  })

  it('uses the first grapheme and nothing for a blank name', () => {
    expect(avatarLetter(' Analyst')).toBe('A')
    expect(avatarLetter('🙂 Scout')).toBe('🙂')
    expect(avatarLetter('   ')).toBe('')
  })
})

describe('failure messages', () => {
  it('asks an unsigned caller to sign in, rejects a bad request, and words every other failure generically', () => {
    expect(failureMessage(new RemoteError('inbox/unauthenticated', 'x', { reason: 'r' }))).toEqual({ key: 'error.unauthenticated' })
    expect(failureMessage(new RemoteError('inbox/invalid-request', 'x', { reason: 'ids' }))).toEqual({ key: 'error.invalid' })
    expect(failureMessage(new RemoteError('gateway/internal', 'x', {}))).toEqual({ key: 'error.generic' })
  })
})
