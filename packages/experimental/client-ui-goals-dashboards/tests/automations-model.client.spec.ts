/** Failure keys, labels, and which form a list load keeps. */
import { describe, expect, it } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { blankDraft } from '../src/automations/edit.ts'
import { dropRule, failureKey, formatTime, outcomeKey, replaceRule, selectionAfterLoad, statusKey } from '../src/automations/model.ts'
import type { AutomationCard, AutomationList } from '../src/automations/types.ts'

const limits = { maxActions: 10, maxConditions: 20, maxFieldChars: 500 }

function card(id: string, patch: Partial<AutomationCard> = {}): AutomationCard {
  return {
    id, name: id, scopePage: 'page', scopeTitle: 'Page', authorizer: 'user', authorizerActive: true, enabled: false,
    revision: 1, origin: 'native', updatedAt: 1, externalApproved: false, draft: blankDraft('page'), ...patch,
  }
}

function list(rules: readonly AutomationCard[], pages: AutomationList['pages'] = [{ id: 'page', title: 'Page', canWrite: true }]): AutomationList {
  return { rules, pages, truncated: false, limits }
}

describe('automation editor model', () => {
  it('maps every controller failure and leaves unknown codes generic', () => {
    expect(failureKey(new RemoteError('automationsPage/unauthenticated', 'no', { reason: 'x' }))).toBe('error.unauthenticated')
    expect(failureKey(new RemoteError('automationsPage/forbidden', 'no', { reason: 'x' }))).toBe('error.forbidden')
    expect(failureKey(new RemoteError('automationsPage/not-found', 'no', { reason: 'x' }))).toBe('error.notFound')
    expect(failureKey(new RemoteError('automationsPage/conflict', 'no', { reason: 'x' }))).toBe('error.conflict')
    expect(failureKey(new RemoteError('automationsPage/invalid', 'no', { reason: 'x' }))).toBe('error.invalid')
    expect(failureKey(new RemoteError('automationsPage/refused', 'no', { reason: 'x' }))).toBe('error.refused')
    expect(failureKey(new RemoteError('gateway/bad-request', 'no', {}))).toBe('error.invalid')
    expect(failureKey(new RemoteError('gateway/internal', 'no', {}))).toBe('error.generic')
  })

  it('labels known outcomes and statuses and leaves the rest unknown', () => {
    for (const outcome of ['running', 'succeeded', 'partial', 'failed', 'skipped', 'denied', 'pending-approval']) {
      expect(outcomeKey(outcome)).toBe(`outcome.${outcome}`)
    }
    expect(outcomeKey('other')).toBe('outcome.unknown')
    for (const status of ['done', 'failed', 'skipped', 'denied', 'pending-approval', 'delivered', 'deferred', 'dropped']) {
      expect(statusKey(status)).toBe(`status.${status}`)
    }
    expect(statusKey('other')).toBe('status.unknown')
    expect(formatTime(Number.NaN)).toBe('')
    expect(formatTime(0)).toBe(new Date(0).toLocaleString())
  })

  it('keeps an in-progress draft and otherwise falls back to a readable rule', () => {
    const first = card('a', { draft: blankDraft('kept') })
    const second = card('b')
    const view = list([first, second])
    const typed = blankDraft('typed')
    expect(selectionAfterLoad(view, 'a', undefined).draft).toBe(first.draft)
    expect(selectionAfterLoad(view, 'a', typed).draft).toBe(typed)
    expect(selectionAfterLoad(view, 'new', undefined).draft.scopePage).toBe('page')
    expect(selectionAfterLoad(view, 'new', typed).draft).toBe(typed)
    expect(selectionAfterLoad(view, 'missing', undefined)).toMatchObject({ selected: 'a' })
    expect(selectionAfterLoad(list([], []), 'missing', undefined)).toMatchObject({ selected: 'new', draft: { scopePage: '' } })
    expect(selectionAfterLoad(list([], [{ id: 'ro', title: 'Read', canWrite: false }]), 'new', undefined).draft.scopePage).toBe('')
    expect(replaceRule(view, card('a', { name: 'next' })).rules[0]?.name).toBe('next')
    expect(replaceRule(view, card('c')).rules.map(rule => rule.id)).toEqual(['c', 'a', 'b'])
    expect(dropRule(view, 'a').rules.map(rule => rule.id)).toEqual(['b'])
  })
})
