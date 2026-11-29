// @vitest-environment jsdom
/** Inbox v7 items: allowance menu on Allow, task-review labels, questions, alert actions, read flags, and settled records. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { en } from '../src/inbox/locales.ts'
import { failureMessage, kindKey, refusalKey } from '../src/inbox/model.ts'
import { accepts, actionsFor, sectionOf } from '../src/inbox/sections.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxDecisionReport, InboxRow } from '../src/inbox/types.ts'
import { GENERATED_AT, ok } from './support.client.ts'
import { InboxUnderTest, VIEWER, disposeInboxOwners } from './support-inbox.client.ts'

afterEach(() => {
  cleanup()
  disposeInboxOwners()
  vi.useRealTimers()
})

const t = makeTranslate(en)

function row(patch: Partial<InboxRow> & { readonly id: string }): InboxRow {
  return {
    kind: 'approval', title: `Title ${patch.id}`, body: `Body ${patch.id}`, section: 'important', storedSection: 'approval',
    read: false, state: 'open', from: 'Analyst', fromAgent: true, createdAt: GENERATED_AT - 1000, basis: {}, ...patch,
  }
}

const report = (settled: readonly string[], failed: InboxDecisionReport['failed'] = []) =>
  Promise.resolve(ok<InboxDecisionReport>({ settled, failed }))

function scripted(items: readonly InboxRow[]) {
  return {
    list: vi.fn<InboxPort['list']>(() => Promise.resolve(ok({ generatedAt: GENERATED_AT, viewer: VIEWER, items, truncated: false }))),
    decide: vi.fn<InboxPort['decide']>(request => report(request.ids)),
    answer: vi.fn<NonNullable<InboxPort['answer']>>(request => report([request.id])),
    act: vi.fn<NonNullable<InboxPort['act']>>(request => report([request.id])),
    setRead: vi.fn<NonNullable<InboxPort['setRead']>>(request => report(request.ids)),
    markAllRead: vi.fn<NonNullable<InboxPort['markAllRead']>>(() => Promise.resolve(ok({ marked: 2 }))),
  }
}

async function open(port: InboxPort, id: string) {
  render(<InboxUnderTest port={port} t={t} />)
  await screen.findByRole('tab', { name: new RegExp(en['section.priority']) })
  const queue = await screen.findByRole('group', { name: en['list.label'] })
  fireEvent.click(within(queue).getByRole('button', { name: new RegExp(`Title ${id}\\b`) }))
}

/** Waits out the approval undo window, then asserts the single decide call. */
async function decided(port: { decide: ReturnType<typeof vi.fn> }): Promise<void> {
  await waitFor(() => { expect(port.decide).toHaveBeenCalledOnce() }, { timeout: 15000 })
}

describe('allowance menu', () => {
  const call = { toolName: 'bash', arguments: '{"command":"ls"}' }

  it('approves this time with the main button, which sends no scope', async () => {
    const port = scripted([row({ id: 'a', toolCall: call })])
    await open(port, 'a')
    fireEvent.click(await screen.findByRole('button', { name: en['action.approve'] }))
    await decided(port)
    expect(port.decide.mock.calls[0]?.[0]).not.toHaveProperty('scope')
  }, 30000)

  it.each([['allow.session', 'session'], ['allow.hour', 'hour'], ['allow.always', 'always']] as const)(
    'sends the %s choice as the approval scope', async (label, scope) => {
      const port = scripted([row({ id: 'a', toolCall: call })])
      await open(port, 'a')
      fireEvent.click(await screen.findByRole('button', { name: en['allow.menu'] }))
      fireEvent.click(screen.getByRole('menuitem', { name: en[label] }))
      await decided(port)
      expect(port.decide.mock.calls[0]?.[0]).toMatchObject({ ids: ['a'], decision: 'approved', scope })
    }, 30000)

  it('offers only the lifetimes the Host lists for a sensitive call', async () => {
    const port = scripted([row({ id: 'a', toolCall: { ...call, allowanceScopes: ['once', 'always'] } })])
    await open(port, 'a')
    fireEvent.click(await screen.findByRole('button', { name: en['allow.menu'] }))
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([en['allow.once'], en['allow.always']])
    fireEvent.click(screen.getByRole('menuitem', { name: en['allow.always'] }))
    await decided(port)
    expect(port.decide.mock.calls[0]?.[0]).toMatchObject({ ids: ['a'], decision: 'approved', scope: 'always' })
  }, 30000)

  it('treats the this-time menu choice as the plain approval', async () => {
    const port = scripted([row({ id: 'a', toolCall: call })])
    await open(port, 'a')
    fireEvent.click(await screen.findByRole('button', { name: en['allow.menu'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['allow.once'] }))
    await decided(port)
    expect(port.decide.mock.calls[0]?.[0]).not.toHaveProperty('scope')
  }, 30000)

  it('offers no menu on an item without a tool call and disables it when the viewer may not approve', async () => {
    const plain = scripted([row({ id: 'p' })])
    await open(plain, 'p')
    await screen.findByRole('button', { name: en['action.approve'] })
    expect(screen.queryByRole('button', { name: en['allow.menu'] })).toBeNull()
    cleanup()
    disposeInboxOwners()
    const limited = scripted([row({ id: 'l', toolCall: call, authority: { canApprove: false, canReject: true, limit: 'owner' } })])
    await open(limited, 'l')
    expect((await screen.findByRole<HTMLButtonElement>('button', { name: en['allow.menu'] })).disabled).toBe(true)
  })
})

describe('settled approvals', () => {
  it('names who decided and how far the approval reaches', async () => {
    const scoped = scripted([row({ id: 'a', state: 'approved', section: 'cleared', decision: { by: 'Chika', at: 1, scope: 'hour' } })])
    render(<InboxUnderTest port={scoped} t={t} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(en['section.doneTab']) }))
    fireEvent.click(await screen.findByRole('button', { name: /Title a, from/ }))
    expect(await screen.findByText(en['decision.by'].replace('{name}', 'Chika').replace('{scope}', en['scope.hour']))).toBeTruthy()
    cleanup()
    disposeInboxOwners()
    const plain = scripted([row({ id: 'b', state: 'rejected', section: 'cleared', decision: { by: 'Chika', at: 1 }, riskNote: 'Runs with full access' })])
    render(<InboxUnderTest port={plain} t={t} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(en['section.doneTab']) }))
    fireEvent.click(await screen.findByRole('button', { name: /Title b, from/ }))
    expect(await screen.findByText(en['decision.byPlain'].replace('{name}', 'Chika'))).toBeTruthy()
    expect(screen.getByText('Runs with full access')).toBeTruthy()
  })

  it('shows a structured draft and explains a request that its own Session answers', async () => {
    const port = scripted([
      row({ id: 'd', kind: 'draft', draft: { to: ['ada@example.test'], subject: 'Hello', body: 'Draft text' } }),
      row({ id: 'm', mirrored: true, createdAt: GENERATED_AT - 2000 }),
    ])
    await open(port, 'd')
    expect(await screen.findByText('Draft text')).toBeTruthy()
    expect(screen.getByText('Hello')).toBeTruthy()
    const queue = screen.getByRole('group', { name: en['list.label'] })
    fireEvent.click(within(queue).getByRole('button', { name: /Title m, from/ }))
    expect(await screen.findByText(en['mirrored.note'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['action.approve'] })).toBeNull()
  })
})

describe('task review', () => {
  it('words the decisions as Accept and Request changes', async () => {
    const port = scripted([row({ id: 'r', kind: 'proposal', review: { spaceId: 's', taskId: 't1' }, fromAgent: false, from: '' })])
    await open(port, 'r')
    expect(await screen.findByRole('button', { name: en['review.accept'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['review.rework'] })).toBeTruthy()
  })
})

describe('questions', () => {
  const question = { questions: [
    { id: 'q1', question: 'Which region?', options: [{ label: 'EU', description: 'Frankfurt' }, { label: 'US' }] },
    { id: 'q2', question: 'Which tags?', multiSelect: true, header: 'Tags', detail: 'Any', options: [{ label: 'a' }, { label: 'b' }] },
  ] }

  it('sends one answer per question once each has a choice or text', async () => {
    const port = scripted([row({ id: 'q', kind: 'question', storedSection: 'question', question })])
    await open(port, 'q')
    const send = await screen.findByRole<HTMLButtonElement>('button', { name: en['question.send'] })
    expect(send.disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /EU/ }))
    fireEvent.click(screen.getByRole('radio', { name: /US/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'a' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'b' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'a' }))
    expect(send.disabled).toBe(false)
    fireEvent.change(screen.getByRole('textbox', { name: `${en['question.other']}: Which tags?` }), { target: { value: ' note ' } })
    fireEvent.click(send)
    await waitFor(() => { expect(port.answer).toHaveBeenCalledOnce() })
    expect(port.answer.mock.calls[0]?.[0]).toEqual({ id: 'q', answers: [
      { id: 'q1', selected: ['US'] }, { id: 'q2', selected: ['b'], custom: 'note' },
    ] })
  })

  it('does not send until every question is answered, and shows the answers once given', async () => {
    const port = scripted([row({ id: 'q', kind: 'question', storedSection: 'question', question })])
    await open(port, 'q')
    fireEvent.submit((await screen.findByRole('button', { name: en['question.send'] })).closest('form')!)
    expect(port.answer).not.toHaveBeenCalled()
    cleanup()
    disposeInboxOwners()
    const done = scripted([row({
      id: 'q', kind: 'question', storedSection: 'question', state: 'done', section: 'cleared',
      question: { ...question, answers: [{ id: 'q1', selected: ['EU'], custom: 'x' }, { id: 'q2', selected: [] }] },
    })])
    render(<InboxUnderTest port={done} t={t} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(en['section.doneTab']) }))
    fireEvent.click(await screen.findByRole('button', { name: /Title q, from/ }))
    expect(await screen.findByText(en['question.answered'])).toBeTruthy()
    expect(screen.getByText(/EU, x/)).toBeTruthy()
  })

  it('keeps a question out of the approve and reject decisions and in Priority', () => {
    expect(actionsFor({ kind: 'question', state: 'open' })).toEqual([])
    expect(actionsFor({ kind: 'approval', state: 'open', mirrored: true })).toEqual([])
    expect(accepts({ kind: 'approval', state: 'open', mirrored: true }, 'approved')).toBe(false)
    expect(sectionOf({ kind: 'question', state: 'open', storedSection: 'question' })).toBe('important')
    expect(kindKey('question')).toBe('kind.question')
  })

  it('reports a question the Session no longer waits for', () => {
    const closed = { settled: [], failed: [{ id: 'q', code: 'question-closed' as const }] }
    expect(refusalKey(closed)).toBe('error.questionClosed')
    expect(refusalKey({ settled: [], failed: [{ id: 'a', code: 'action-failed' }] })).toBe('error.action')
  })
})

describe('alert actions and read flags', () => {
  it('runs a listed retry', async () => {
    const port = scripted([row({ id: 'x', kind: 'alert', storedSection: 'alert', actions: [{ index: 1, kind: 'retry' }] })])
    await open(port, 'x')
    fireEvent.click(await screen.findByRole('button', { name: en['action.retry'] }))
    await waitFor(() => { expect(port.act).toHaveBeenCalledWith({ id: 'x', index: 1 }, expect.anything()) })
  })

  it('offers a sign-in prompt only where a sign-in surface exists, and sends nothing to the Host', async () => {
    const actions = [{ index: 0, kind: 'reauth' as const, provider: 'github' }]
    const without = scripted([row({ id: 'x', kind: 'alert', storedSection: 'alert', actions })])
    await open(without, 'x')
    await screen.findByRole('heading', { name: 'Title x' })
    expect(screen.queryByRole('button', { name: /Sign in to github again/ })).toBeNull()
    cleanup()
    disposeInboxOwners()
    const openReauth = vi.fn()
    const port = scripted([row({ id: 'x', kind: 'alert', storedSection: 'alert', actions: [...actions, { index: 1, kind: 'retry' }] })])
    render(<InboxUnderTest port={port} t={t} openReauth={openReauth} />)
    await screen.findByRole('tab', { name: new RegExp(en['section.priority']) })
    fireEvent.click(within(await screen.findByRole('group', { name: en['list.label'] })).getByRole('button', { name: /Title x\b/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to github again' }))
    expect(openReauth).toHaveBeenCalledOnce()
    expect(port.act).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: en['action.retry'] })).toBeTruthy()
  })

  it('marks one item read or unread, and every item read', async () => {
    const port = scripted([row({ id: 'u' }), row({ id: 'k', read: true, createdAt: GENERATED_AT - 5000 })])
    await open(port, 'u')
    fireEvent.click(await screen.findByRole('button', { name: en['read.mark'] }))
    await waitFor(() => { expect(port.setRead).toHaveBeenCalledWith({ ids: ['u'], read: true }, expect.anything()) })
    expect(screen.getAllByRole('img', { name: en.unread })).toHaveLength(1)
    const queue = screen.getByRole('group', { name: en['list.label'] })
    fireEvent.click(within(queue).getByRole('button', { name: /Title k, from/ }))
    fireEvent.click(await screen.findByRole('button', { name: en['read.unmark'] }))
    await waitFor(() => { expect(port.setRead).toHaveBeenCalledWith({ ids: ['k'], read: false }, expect.anything()) })
    fireEvent.click(screen.getByRole('button', { name: en['read.all'] }))
    await waitFor(() => { expect(port.markAllRead).toHaveBeenCalledOnce() })
  })

  it('offers neither read control for a notice or a review row, nor when everything is read', async () => {
    const port = scripted([
      row({ id: 'n', kind: 'mention', section: 'other', storedSection: 'mention', notice: { spaceId: 's', pageId: 'p', task: false }, from: '' }),
    ])
    render(<InboxUnderTest port={port} t={t} />)
    fireEvent.click(await screen.findByRole('tab', { name: new RegExp(en['section.otherTab']) }))
    fireEvent.click(await screen.findByRole('button', { name: /Title n/ }))
    await screen.findByRole('heading', { name: 'Title n' })
    expect(screen.queryByRole('button', { name: en['read.mark'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['read.all'] })).toBeNull()
  })

  it('reads the failure keys of the wire errors', () => {
    expect(failureMessage(new RemoteError('inbox/unauthenticated', 'x', { reason: 'r' }))).toEqual({ key: 'error.unauthenticated' })
  })
})

describe('filter and sort', () => {
  const rows = [
    row({ id: 'new', createdAt: GENERATED_AT - 1000, risk: 'medium' }),
    row({ id: 'hot', createdAt: GENERATED_AT - 5000, risk: 'high' }),
    row({ id: 'old', createdAt: GENERATED_AT - 9000, read: true, risk: 'low' }),
    row({ id: 'draft', kind: 'draft', storedSection: 'draft', createdAt: GENERATED_AT - 3000 }),
  ]
  const titles = () => within(screen.getByRole('group', { name: en['list.label'] })).getAllByRole('button', { name: /^Open|Title/ })
    .map(button => /Title (\w+)/.exec(button.getAttribute('aria-label') ?? '')?.[1])
  const pick = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: en['filter.label'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name }))
  }

  it('orders each group by age or risk and filters by type and unread', async () => {
    render(<InboxUnderTest port={scripted(rows)} t={t} />)
    await screen.findByRole('tab', { name: new RegExp(en['section.priority']) })
    expect(titles()).toEqual(['new', 'hot', 'old', 'draft'])
    await pick(en['filter.oldest'])
    expect(titles()).toEqual(['old', 'hot', 'new', 'draft'])
    await pick(en['filter.risk'])
    expect(titles()).toEqual(['hot', 'new', 'old', 'draft'])
    await pick(en['filter.newest'])
    await pick(en['filter.unread'])
    expect(titles()).toEqual(['new', 'hot', 'draft'])
    await pick(en['kind.draft'])
    expect(titles()).toEqual(['draft'])
    await pick(en['filter.all'])
    expect(titles()).toEqual(['new', 'hot', 'draft'])
  })

  it('closes the menu with Escape without changing the order', async () => {
    render(<InboxUnderTest port={scripted(rows)} t={t} />)
    await screen.findByRole('tab', { name: new RegExp(en['section.priority']) })
    fireEvent.click(screen.getByRole('button', { name: en['filter.label'] }))
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: en['filter.oldest'] }), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menuitem', { name: en['filter.oldest'] })).toBeNull() })
    expect(titles()).toEqual(['new', 'hot', 'old', 'draft'])
  })

  it('says nothing matches and clears the filters from the empty state', async () => {
    render(<InboxUnderTest port={scripted([row({ id: 'seen', read: true })])} t={t} />)
    await screen.findByRole('tab', { name: new RegExp(en['section.priority']) })
    await pick(en['filter.unread'])
    expect(screen.getByText(en['section.noResults'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['filter.clear'] }))
    expect(titles()).toEqual(['seen'])
  })
})
