// @vitest-environment jsdom
/** The shell's decision banner for each result, the missing-Space panel state, and the authority and text helpers. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { memberPanel } from '../src/client/member-panel.ts'
import { decisionAuthority } from '../src/inbox/authority.ts'
import { DecisionToasts } from '../src/inbox/DecisionToasts.tsx'
import { en } from '../src/inbox/locales.ts'
import { authorityKey, refusalKey } from '../src/inbox/model.ts'
import type { DecisionNotice, InboxDecisions, PendingApproval } from '../src/inbox/pending-decisions.ts'
import { revealHidden } from '../src/inbox/tool-call-text.ts'
import { memberAccess } from './support-inbox.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const fill = (key: keyof typeof en, values: Record<string, string | number>): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])

function owner(pending: readonly Partial<PendingApproval>[], notices: readonly Partial<DecisionNotice>[]) {
  const snapshot = { pending, notices } as InboxSnapshot
  const dismiss = vi.fn()
  const decisions = { subscribe: () => () => {}, getSnapshot: () => snapshot, dismiss, undo: vi.fn() }
  return { decisions: decisions as Partial<InboxDecisions> as InboxDecisions, dismiss }
}

type InboxSnapshot = ReturnType<InboxDecisions['getSnapshot']>

describe('decision banner', () => {
  const results: readonly [DecisionNotice['kind'], number | undefined, string][] = [
    ['approved', undefined, en['decision.approved']],
    ['cancelled', undefined, en['decision.approvalCancelled']],
    ['not-sent', undefined, en['approval.notSent']],
    ['identity-changed', undefined, en['approval.identityChanged']],
    ['unknown', undefined, en['approval.unknown']],
    ['change-unknown', undefined, en['change.unknown']],
    ['refused', 1, en['approval.refused.one'].replace('{count}', '1')],
    ['refused', 2, fill('approval.refused', { count: 2 })],
    ['refused-role', 1, en['approval.roleRequired.one'].replace('{count}', '1')],
    ['refused-role', 3, fill('approval.roleRequired', { count: 3 })],
    ['change-refused', 1, en['change.refused.one'].replace('{count}', '1')],
    ['change-refused', 4, fill('change.refused', { count: 4 })],
  ]

  it.each(results)('states a %s result for %s items', (kind, count, text) => {
    const { decisions } = owner([], [{ kind, key: 1, ...(count === undefined ? {} : { count }) }])
    render(createElement(DecisionToasts, { decisions, memberAccess: memberAccess(), t }))
    expect(screen.getByRole('alert').textContent).toContain(text)
  })

  it.each([
    ['window', 1, undefined, en['decision.approvalPending.one'].replace('{count}', '1')],
    ['window', 2, undefined, fill('decision.approvalPending', { count: 2 })],
    ['sending', 1, 'Named', en['approval.sending.one'].replace('{count}', '1')],
    ['sending', 2, 'Named', fill('approval.sending', { count: 2 })],
  ] as const)('describes a %s approval of %i items', (phase, count, title, text) => {
    const ids = Array.from({ length: count }, (_, index) => `a${String(index)}`)
    const { decisions } = owner([{ key: 1, phase, ids, title }], [])
    render(createElement(DecisionToasts, { decisions, memberAccess: memberAccess(), t }))
    expect(screen.getByRole('alert').textContent).toContain(text)
  })
})

describe('a panel without a Space', () => {
  const Panel = memberPanel(() => createElement('p', null, 'panel body'))
  const access = { signal: undefined, revision: 1 }
  const signedOut = { getSnapshot: () => access, subscribe: () => () => {} }

  it.each([
    ['offers Space setup', { spaceId: null, status: 'ready' }, true],
    ['waits while the directory loads', { spaceId: null, status: 'loading' }, false],
    ['asks to sign in when a Space is chosen', { spaceId: 'space-1', status: 'ready' }, false],
    ['asks to sign in before the directory is known', undefined, false],
  ])('%s', (_label, directory, offered) => {
    const setup = vi.fn()
    let changed: (() => void) | undefined
    const spaces = {
      getSnapshot: () => directory,
      subscribe: (listener: () => void) => { changed = listener; return () => { changed = undefined } },
      refresh: vi.fn(async () => {}),
    }
    render(createElement(Panel, {
      memberAccess: signedOut, signInMessage: 'Sign in',
      missingSpace: { spaces: spaces as never, title: 'No Space', body: 'Create one', action: 'Set up', setup },
    }))
    act(() => { changed?.() })
    if (offered) {
      fireEvent.click(screen.getByRole('button', { name: 'Set up' }))
      expect(setup).toHaveBeenCalledOnce()
    } else expect(screen.getByRole('status').textContent).toBe('Sign in')
    expect(spaces.refresh).toHaveBeenCalled()
  })
})

describe('automation rule authority', () => {
  const member = { kind: 'space-member', spaceId: 'space-1', principalId: 'me' } as never
  const item = { id: 'i', kind: 'approval', from: { kind: 'human', principal: 'bob' } } as never

  function context(pageSpace: string, assertPageAction: () => void) {
    const ctx = new Context()
    ctx.provide('spaceRegistry', {
      listMembers: () => [{ principalId: 'me', status: 'active', role: 'member' }],
      getPage: () => ({ spaceId: pageSpace }), assertPageAction,
    } as never)
    ctx.provide('automations', { approvalAuthority: () => ({ authorizer: 'me', scopePage: 'page-1' }) } as never)
    return ctx
  }

  it('refuses approval when the rule page belongs to another Space', async () => {
    const assertPageAction = vi.fn()
    const ctx = context('space-2', assertPageAction)
    expect(decisionAuthority(ctx, item, member)).toEqual({ canApprove: false, canReject: false, limit: 'authorizer' })
    expect(assertPageAction).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('treats a page the member may not write as outside their authority', async () => {
    const ctx = context('space-1', () => {
      throw Object.assign(new Error('denied'), { name: 'SpaceStateError' })
    })
    expect(decisionAuthority(ctx, item, member)).toEqual({ canApprove: false, canReject: false, limit: 'authorizer' })
    await ctx.fiber.dispose()
  })

  it('does not hide an unexpected registry failure as a refusal', async () => {
    const failure = new Error('registry offline')
    const ctx = context('space-1', () => { throw failure })
    expect(() => decisionAuthority(ctx, item, member)).toThrow(failure)
    await ctx.fiber.dispose()
  })
})

describe('refusal copy', () => {
  it('names a lost authority and the limit that applies', () => {
    expect(authorityKey({ canApprove: false, canReject: false, limit: 'authorizer' })).toBe('authority.authorizer')
    expect(refusalKey({ settled: [], failed: [{ id: 'a', code: 'role-required' }] })).toBe('error.roleRequired')
    expect(refusalKey({ settled: [], failed: [{ id: 'a', code: 'not-open' }] })).toBe('error.decide')
  })

  it('ends on the code point when hidden text closes the string', () => {
    expect(revealHidden('a​')).toEqual([{ kind: 'text', text: 'a' }, { kind: 'hidden', code: 'U+200B' }])
  })
})
