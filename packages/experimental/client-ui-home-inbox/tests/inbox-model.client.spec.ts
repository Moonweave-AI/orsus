/** Pure Inbox section placement, keyboard mapping, and labels. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { avatarLetter, failureMessage, inboxCsv, isLapsed, kindKey, settledLabel, sortRows, sortTabRows } from '../src/inbox/model.ts'
import {
  accepts, actionsFor, applicableIds, INBOX_TABS, isDecisionKind, moveFocus, readingKey, sectionOf, tabOf,
} from '../src/inbox/sections.ts'
import { inboxRisk, plainCall } from '../src/inbox/risk.ts'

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
    expect(readingKey('u')).toBe('toggle-read')
    expect(readingKey('1')).toBe('choice-1')
    expect(readingKey('3')).toBe('choice-3')
    expect(readingKey('4')).toBeUndefined()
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

describe('tabs', () => {
  it('gives each section its own tab', () => {
    expect(INBOX_TABS).toEqual(['important', 'other', 'later', 'cleared'])
    for (const section of INBOX_TABS) expect(tabOf(section)).toBe(section)
  })
})

describe('risk and plain-language preview', () => {
  it.each([
    ['bash', 'high'], ['terminal_open', 'high'], ['edit', 'medium'], ['apply_patch', 'medium'], ['web_fetch', 'medium'], ['read_file', 'low'],
  ])('classifies the tool %s as %s', (toolName, risk) => {
    expect(inboxRisk({ kind: 'approval', toolCall: { toolName } })).toBe(risk)
  })

  it('classifies an item without a tool by its kind', () => {
    expect(inboxRisk({ kind: 'approval' })).toBe('medium')
    expect(inboxRisk({ kind: 'requisition' })).toBe('medium')
    expect(inboxRisk({ kind: 'draft' })).toBe('low')
  })

  it.each([
    [{ toolName: 'bash', arguments: '{"command":" ls -la "}' }, { kind: 'command', target: 'ls -la' }],
    [{ toolName: 'web', arguments: '{"url":"https://example.com"}' }, { kind: 'fetch', target: 'https://example.com' }],
    [{ toolName: 'grep', arguments: '{"pattern":"todo"}' }, { kind: 'search', target: 'todo' }],
    [{ toolName: 'write_file', arguments: '{"file_path":"a.md"}' }, { kind: 'write', target: 'a.md' }],
    [{ toolName: 'delete_file', arguments: '{"path":"a.md"}' }, { kind: 'write', target: 'a.md' }],
    [{ toolName: 'read_file', arguments: '{"path":"a.md"}' }, { kind: 'read', target: 'a.md' }],
    [{ toolName: 'read_file', arguments: '{"path":"  "}' }, { kind: 'generic' }],
    [{ toolName: 'read_file', arguments: 'not json' }, { kind: 'generic' }],
    [{ toolName: 'read_file', arguments: '3' }, { kind: 'generic' }],
    [{ toolName: 'read_file' }, { kind: 'generic' }],
  ])('describes %j', (call, plain) => {
    expect(plainCall(call)).toEqual(plain)
  })
})

describe('queue order', () => {
  const rows = [{ id: 'a', createdAt: 3 }, { id: 'b', createdAt: 2, risk: 'high' as const }, { id: 'c', createdAt: 1, risk: 'low' as const }, { id: 'd', createdAt: 0 }]
  it('keeps the Host order, reverses by age, or ranks by risk with unrated rows as low', () => {
    const ids = (sort: 'newest' | 'oldest' | 'risk') => sortRows([...rows], sort).map(row => row.id)
    expect(ids('newest')).toEqual(['a', 'b', 'c', 'd'])
    expect(ids('oldest')).toEqual(['d', 'c', 'b', 'a'])
    expect(ids('risk')).toEqual(['b', 'a', 'c', 'd'])
  })
})

describe('tab order, lapse, and CSV', () => {
  const at = (id: string, patch: object = {}) => ({ id, createdAt: 10, ...patch }) as never

  it('orders Snoozed by wake time and Done by decision time, and leaves other tabs to the chosen sort', () => {
    const snoozed = [at('late', { snoozedUntil: 30 }), at('none'), at('soon', { snoozedUntil: 20 }), at('tie', { snoozedUntil: 20, createdAt: 99 })]
    expect(sortTabRows(snoozed, 'later', 'newest').map((row: { id: string }) => row.id)).toEqual(['tie', 'soon', 'late', 'none'])
    const done = [at('old', { decision: { by: 'A', at: 5 } }), at('plain', { createdAt: 20 }), at('fresh', { decision: { by: 'A', at: 50 } }), at('older', { createdAt: 1 })]
    expect(sortTabRows(done, 'cleared', 'newest').map((row: { id: string }) => row.id)).toEqual(['fresh', 'plain', 'old', 'older'])
    expect(sortTabRows([at('a', { createdAt: 2 }), at('b', { createdAt: 1 })], 'other', 'newest').map((row: { id: string }) => row.id)).toEqual(['a', 'b'])
    expect(sortTabRows([at('a', { createdAt: 2 }), at('b', { createdAt: 1 })], 'other', 'oldest').map((row: { id: string }) => row.id)).toEqual(['b', 'a'])
  })

  it('treats only an open row past its expiry as lapsed', () => {
    expect(isLapsed({ state: 'open', expiresAt: 5 }, 5)).toBe(true)
    expect(isLapsed({ state: 'open', expiresAt: 6 }, 5)).toBe(false)
    expect(isLapsed({ state: 'open' }, 5)).toBe(false)
    expect(isLapsed({ state: 'done', expiresAt: 1 }, 5)).toBe(false)
  })

  it('writes one quoted, formula-safe line per row', () => {
    const csv = inboxCsv([
      { id: 'a', kind: 'approval', title: '=SUM(A1)', from: 'Ana, "Boss"', state: 'open', createdAt: 0, expiresAt: 1000 },
      { id: 'b', kind: 'mention', title: 'line\nbreak', from: '+1', state: 'done', createdAt: 0, decision: { by: 'Chi', at: 2000 } },
    ] as never)
    expect(csv.split('\n')[0]).toBe('id,type,title,from,state,created,expires,decided_by,decided_at')
    expect(csv).toContain("a,approval,'=SUM(A1),\"Ana, \"\"Boss\"\"\",open,1970-01-01T00:00:00.000Z,1970-01-01T00:00:01.000Z,,")
    expect(csv).toContain('b,mention,"line\nbreak",\'+1,done,1970-01-01T00:00:00.000Z,,Chi,1970-01-01T00:00:02.000Z')
  })
})
