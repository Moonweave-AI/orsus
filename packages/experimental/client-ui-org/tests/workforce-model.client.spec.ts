/** Pure Workforce model: failure keys, dates, and the form parsers. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { en, zh } from '../src/workforce/locales.ts'
import { failureKey, formatDate, parseScopes, splitList } from '../src/workforce/model.ts'

describe('failureKey', () => {
  it.each([
    [new RemoteError('workforce/unauthenticated', 'x', { reason: 'r' }), 'error.unauthenticated'],
    [new RemoteError('workforce/forbidden', 'x', { reason: 'r' }), 'error.forbidden'],
    [new RemoteError('gateway/bad-request', 'x', {}), 'error.invalid'],
    [new RemoteError('workforce/refused', 'x', { reason: 'stale-approval' }), 'error.stale'],
    [new RemoteError('workforce/refused', 'x', { reason: 'self-approval' }), 'error.selfApproval'],
    [new RemoteError('workforce/refused', 'x', { reason: 'not-authorized' }), 'error.notAuthorized'],
    [new RemoteError('workforce/refused', 'x', { reason: 'hire-limit-reached' }), 'error.hireLimit'],
    [new RemoteError('workforce/refused', 'x', { reason: 'requisition-invalid' }), 'error.invalidRequisition'],
    [new RemoteError('workforce/refused', 'x', { reason: 'authority-widened' }), 'error.authorityWidened'],
    [new RemoteError('workforce/refused', 'x', { reason: 'offboarding-incomplete' }), 'error.offboardingIncomplete'],
    [new RemoteError('workforce/refused', 'x', { reason: 'reviewer-protected' }), 'error.reviewerProtected'],
    [new RemoteError('workforce/refused', 'x', { reason: 'offboarding-not-due' }), 'error.notDue'],
    [new RemoteError('workforce/refused', 'x', { reason: 'inbox-item-not-open' }), 'error.refused'],
    [new RemoteError('gateway/internal', 'x', {}), 'error.generic'],
  ] as const)('maps %#', (error, key) => {
    expect(failureKey(error)).toBe(key)
  })

  it('has a dictionary entry for every key in both languages', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})

describe('parsers', () => {
  it('formats a date in the browser locale', () => {
    expect(formatDate(Date.UTC(2026, 10, 12, 12))).toBe(new Date(Date.UTC(2026, 10, 12, 12)).toLocaleDateString())
  })

  it('splits comma and line separated items and drops blanks', () => {
    expect(splitList(' a, b\n\n c ,, ')).toEqual(['a', 'b', 'c'])
    expect(splitList('  ')).toEqual([])
  })

  it('parses kind:id:access lines, allowing colons inside the id', () => {
    expect(parseScopes('space-page:p1:read\n\n project-object:a:b:write ')).toEqual([
      { kind: 'space-page', id: 'p1', access: 'read' },
      { kind: 'project-object', id: 'a:b', access: 'write' },
    ])
    expect(parseScopes('')).toEqual([])
  })

  it.each(['nonsense', 'space-page:read', 'space-page::read', 'folder:p1:read', 'space-page:p1:admin'])('rejects %s', (line) => {
    expect(parseScopes(line)).toBeUndefined()
  })
})
