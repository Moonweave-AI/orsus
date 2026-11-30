/** Pure Inbox section placement, keyboard mapping, and labels. */
import { describe, expect, it } from 'vitest'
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
