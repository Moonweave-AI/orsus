// @vitest-environment jsdom
/** Automation editor page: load, edit, dry run, history, and stale requests. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Automations } from '../src/automations/Automations.tsx'
import { en } from '../src/automations/locales.ts'
import { confirmDeletion, card, draft, fail, history, list, matched, ok, page, port } from './automations.support.client.ts'
import type { AutomationsPort } from '../src/automations/port.ts'
import type { AutomationCard } from '../src/automations/types.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(en)

function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed })
  return { promise, resolve, reject }
}

function control(name: string): HTMLInputElement | HTMLSelectElement {
  const node = screen.getAllByLabelText(name).find(item => item.tagName === 'INPUT' || item.tagName === 'SELECT')
  if (node === undefined) throw new Error(name)
  return node as HTMLInputElement | HTMLSelectElement
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole('button', { name }) as HTMLButtonElement
}

async function open(scripted = port()) {
  render(<Automations port={scripted} t={t} />)
  expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
  await screen.findByRole('heading', { level: 1, name: en.panel })
  return scripted
}

function saved(patch: Partial<AutomationCard> = {}): AutomationCard {
  return card(patch)
}

describe('loading', () => {
  it('uses the first writable page after the spinner and renders a hostile name as text', async () => {
    const hostile = saved({ id: 'rule-1', name: '<img src=x onerror=alert(1)>', draft: draft({ name: '<img src=x onerror=alert(1)>' }) })
    const { container } = render(<Automations port={port(() => Promise.resolve(ok(list({ rules: [hostile] }))))} t={t} />)
    await screen.findByRole('option', { name: '<img src=x onerror=alert(1)>' })
    expect(container.querySelector('img')).toBeNull()
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    // A stored rule's scope is shown, not chosen.
    expect(control(en.chooseScope)).toHaveProperty('value', hostile.scopeTitle)
    expect(control(en.chooseScope)).toHaveProperty('readOnly', true)
    expect(screen.getByText(en.pluginSummary)).toBeTruthy()
  })

  it('starts a new rule on the first writable page and keeps a typed draft across refresh', async () => {
    const scripted = await open(port(() => Promise.resolve(ok(list({ pages: [page({ id: 'ro', title: 'Read', canWrite: false }), page()] })))))
    expect(control(en.name)).toHaveProperty('value', '')
    expect(control(en.chooseScope)).toHaveProperty('value', 'page-1')
    fireEvent.change(control(en.chooseScope), { target: { value: 'ro' } })
    expect(control(en.chooseScope)).toHaveProperty('value', 'ro')
    fireEvent.change(control(en.name), { target: { value: 'Typed' } })
    fireEvent.click(button(en.refresh))
    await screen.findByDisplayValue('Typed')
    expect(scripted.list).toHaveBeenCalledTimes(2)
  })

  it('shows an empty, truncated editor when no page can be written', async () => {
    await open(port(() => Promise.resolve(ok(list({ pages: [], truncated: true })))))
    expect(screen.getByText(en.empty)).toBeTruthy()
    expect(screen.getByText(en.truncated)).toBeTruthy()
    expect(screen.getAllByRole('option', { name: en.noPages }).length).toBeGreaterThan(0)
    expect(control(en.chooseScope)).toHaveProperty('value', '')
  })

  it('shows a retry when the first load fails and keeps the form when a later load fails', async () => {
    const scripted = port(() => Promise.resolve(fail('automationsPage/forbidden')))
    render(<Automations port={scripted} t={t} />)
    await screen.findByRole('alert')
    expect(screen.getByText(en['error.forbidden'])).toBeTruthy()
    scripted.list.mockImplementationOnce(() => Promise.reject(new Error('down')))
    fireEvent.click(button(en.retry))
    await screen.findByText(en['error.generic'])
    scripted.list.mockImplementation(() => Promise.resolve(ok(list())))
    fireEvent.click(button(en.retry))
    await screen.findByRole('heading', { level: 1, name: en.panel })
    scripted.list.mockImplementationOnce(() => Promise.resolve(fail('automationsPage/not-found')))
    fireEvent.click(button(en.refresh))
    await screen.findByRole('alert')
    expect(screen.getByLabelText(en.name)).toBeTruthy()
    expect(screen.getByText(en['error.notFound'])).toBeTruthy()
    scripted.list.mockImplementationOnce(() => Promise.reject(new Error('later')))
    fireEvent.click(button(en.refresh))
    await screen.findByText(en['error.generic'])
    expect(screen.getByLabelText(en.name)).toBeTruthy()
  })

  it('ignores a list that finishes after the page is gone', async () => {
    const resolved = pending<Awaited<ReturnType<AutomationsPort['list']>>>()
    const first = render(<Automations port={port(() => resolved.promise)} t={t} />)
    first.unmount()
    resolved.resolve(ok(list()))
    await resolved.promise
    const rejected = pending<Awaited<ReturnType<AutomationsPort['list']>>>()
    const second = render(<Automations port={port(() => rejected.promise)} t={t} />)
    second.unmount()
    rejected.reject(new Error('late'))
    await rejected.promise.catch(() => undefined)
  })
})

describe('editing', () => {
  it('saves a new rule, rejects a blank name, and reports a missing selection', async () => {
    const scripted = await open()
    fireEvent.click(button(en.save))
    expect(screen.getByText(en['error.invalid'])).toBeTruthy()
    fireEvent.change(control(en.name), { target: { value: 'Name' } })
    fireEvent.change(control(en['field.propertyId']), { target: { value: 'status' } })
    fireEvent.change(control(en['field.value']), { target: { value: 'done' } })
    fireEvent.click(control(en.enabled))
    fireEvent.click(control(en.approveExternal))
    scripted.save.mockImplementation(request => Promise.resolve(ok(saved({
      id: 'rule-new', name: request.draft.name, draft: { ...request.draft, name: request.draft.name },
    }))))
    fireEvent.click(button(en.save))
    await screen.findByText(en.saved)
    expect(control(en.chooseRule)).toHaveProperty('value', 'rule-new')
    fireEvent.change(control(en.chooseRule), { target: { value: 'missing' } })
    fireEvent.click(button(en.save))
    expect(screen.getByText(en['error.notFound'])).toBeTruthy()
  })

  it('keeps the revision an edited draft started from across refresh', async () => {
    const first = saved({ id: 'rule-1', revision: 2 })
    const scripted = await open(port(() => Promise.resolve(ok(list({ rules: [first] })))))
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    fireEvent.change(control(en.name), { target: { value: 'Mine' } })
    scripted.list.mockImplementation(() => Promise.resolve(ok(list({ rules: [saved({ id: 'rule-1', revision: 3, name: 'Theirs' })] }))))
    fireEvent.click(button(en.refresh))
    await waitFor(() => { expect(scripted.list).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(button(en.refresh).disabled).toBe(false) })
    expect(control(en.name)).toHaveProperty('value', 'Mine')
    scripted.save.mockImplementationOnce(() => Promise.resolve(fail('automationsPage/invalid')))
    fireEvent.click(button(en.save))
    await waitFor(() => { expect(scripted.save).toHaveBeenCalled() })
    expect(scripted.save.mock.calls[0]?.[0]).toMatchObject({ id: 'rule-1', expectedRevision: 2 })
    fireEvent.change(control(en.chooseRule), { target: { value: 'new' } })
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    fireEvent.click(button(en.save))
    await waitFor(() => { expect(scripted.save).toHaveBeenCalledTimes(2) })
    expect(scripted.save.mock.calls[1]?.[0]).toMatchObject({ expectedRevision: 3 })
  })

  it('discards the stale draft and its base revision on request', async () => {
    const scripted = await open(port(() => Promise.resolve(ok(list({ rules: [saved({ id: 'rule-1', revision: 2 })] })))))
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    fireEvent.change(control(en.name), { target: { value: 'Mine' } })
    scripted.list.mockImplementation(() => Promise.resolve(ok(list({ rules: [saved({ id: 'rule-1', revision: 3, draft: draft({ name: 'Theirs' }) })] }))))
    fireEvent.click(button(en.discard))
    await waitFor(() => { expect(control(en.name)).toHaveProperty('value', 'Theirs') })
    fireEvent.click(button(en.save))
    await waitFor(() => { expect(scripted.save).toHaveBeenCalled() })
    expect(scripted.save.mock.calls[0]?.[0]).toMatchObject({ expectedRevision: 3 })
    expect(en['error.conflict']).toContain(en.discard.split(' ')[0]!)
  })

  it('tells the user to refresh after a new rule fails without a verdict', async () => {
    const scripted = await open()
    fireEvent.change(control(en.name), { target: { value: 'Name' } })
    fireEvent.change(control(en['field.propertyId']), { target: { value: 'status' } })
    scripted.save.mockImplementationOnce(() => Promise.reject(new Error('down')))
    fireEvent.click(button(en.save))
    await screen.findByText(en['error.createUnknown'])
    scripted.save.mockImplementationOnce(() => Promise.resolve(fail('automationsPage/invalid')))
    fireEvent.click(button(en.save))
    await screen.findByText(en['error.invalid'])
  })

  it('edits the trigger, a condition, and an action, then stops at the configured caps', async () => {
    await open()
    fireEvent.change(control(en.trigger), { target: { value: 'record.status.changed' } })
    expect(control(en['field.from'])).toHaveProperty('value', '')
    fireEvent.change(control(en['field.from']), { target: { value: 'open' } })
    fireEvent.change(control(en.combiner), { target: { value: 'any' } })
    expect(button(en.addCondition).disabled).toBe(false)
    fireEvent.click(button(en.addCondition))
    expect(button(en.addCondition).disabled).toBe(true)
    fireEvent.change(screen.getAllByLabelText(en['field.propertyId']).at(-1)!, { target: { value: 'priority' } })
    fireEvent.change(screen.getAllByLabelText(en.conditions).find(node => node.tagName === 'SELECT')!, { target: { value: 'member' } })
    fireEvent.click(button(en.removeCondition))
    expect(button(en.addAction).disabled).toBe(false)
    fireEvent.click(button(en.addAction))
    expect(button(en.addAction).disabled).toBe(true)
    const action = screen.getAllByLabelText(en.actions).filter(node => node.tagName === 'SELECT')
    fireEvent.change(action[0]!, { target: { value: 'http' } })
    fireEvent.change(control(en['field.method']), { target: { value: 'POST' } })
    fireEvent.click(screen.getAllByRole('button', { name: en.removeAction }).at(-1)!)
  })

  it('keeps a locked tree until the authorizer unlocks it and falls back when the selection disappears', async () => {
    const locked = saved({
      id: 'locked', draft: draft({ conditionsLocked: true, triggerKind: 'custom.kind' }), externalApproved: true,
    })
    const other = saved({ id: 'other', name: 'Other', draft: draft({ name: 'Other' }) })
    const scripted = await open(port(() => Promise.resolve(ok(list({ rules: [locked, other] })))))
    fireEvent.change(control(en.chooseRule), { target: { value: 'locked' } })
    expect(screen.getByText(en.conditionsLocked)).toBeTruthy()
    expect(screen.getByText(en.externalApproved)).toBeTruthy()
    expect(screen.getByRole('option', { name: 'custom.kind' })).toBeTruthy()
    fireEvent.click(button(en.unlockConditions))
    expect(screen.queryByText(en.conditionsLocked)).toBeNull()
    scripted.list.mockImplementation(() => Promise.resolve(ok(list({ rules: [other] }))))
    fireEvent.click(button(en.refresh))
    await waitFor(() => { expect(control(en.name)).toHaveProperty('value', 'Other') })
  })

  it('leaves a legacy rule and a lapsed authorizer read-only', async () => {
    const legacy = saved({ id: 'old', origin: 'space-button', draft: draft({ name: 'Old' }) })
    const lapsed = saved({ id: 'lapsed', authorizerActive: false, draft: draft({ name: 'Lapsed', conditionsLocked: true }) })
    await open(port(() => Promise.resolve(ok(list({ rules: [legacy, lapsed] })))))
    fireEvent.change(control(en.chooseRule), { target: { value: 'old' } })
    expect(screen.getByText(en.legacyNotice)).toBeTruthy()
    expect(screen.getByText(en.readOnly)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.remove })).toBeNull()
    expect(control(en.name)).toHaveProperty('disabled', true)
    fireEvent.change(control(en.chooseRule), { target: { value: 'lapsed' } })
    expect(screen.getByText(en.authorizerInactive)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.unlockConditions })).toBeNull()
    fireEvent.click(button(en.test))
    expect(screen.getByText(en.testEmpty)).toBeTruthy()
  })

  it('shows a stored signal trigger as retired and cannot save it again', async () => {
    const stored = saved({
      id: 'retired', editable: true,
      draft: draft({ name: 'Watch', triggerKind: 'signal', triggerFields: { entity: 'acme' } }),
    })
    const scripted = await open(port(() => Promise.resolve(ok(list({ rules: [stored] })))))
    expect(screen.queryByRole('option', { name: en['trigger.signal'] })).toBeNull()
    fireEvent.change(control(en.chooseRule), { target: { value: 'retired' } })
    expect(screen.getByText(en.triggerRetired)).toBeTruthy()
    expect(screen.getByRole('option', { name: en['trigger.signal'] })).toBeTruthy()
    expect(control(en['field.entity'])).toHaveProperty('value', 'acme')
    expect(control(en['field.entity'])).toHaveProperty('disabled', true)
    fireEvent.click(button(en.save))
    await screen.findByText(en['error.invalid'])
    expect(scripted.save).not.toHaveBeenCalled()
  })

  it('reports a failed, thrown, or abandoned save and delete', async () => {
    const current = saved()
    const scripted = await open(port(() => Promise.resolve(ok(list({ rules: [current] })))))
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    scripted.save.mockImplementationOnce(() => Promise.resolve(fail('automationsPage/invalid')))
    fireEvent.click(button(en.save))
    await screen.findByText(en['error.invalid'])
    scripted.save.mockImplementationOnce(() => Promise.reject(new Error('down')))
    fireEvent.click(button(en.save))
    await screen.findByText(en['error.generic'])
    scripted.deleteRule.mockImplementationOnce(() => Promise.resolve(fail('automationsPage/forbidden')))
    await confirmDeletion(button(en.remove))
    await screen.findByText(en['error.forbidden'])
    scripted.deleteRule.mockImplementationOnce(() => Promise.reject(new Error('down')))
    await confirmDeletion(button(en.remove))
    await screen.findByText(en['error.generic'])
    scripted.deleteRule.mockImplementationOnce(() => Promise.resolve(ok({ removed: true })))
    await confirmDeletion(button(en.remove))
    await screen.findByText(en.removed)
    expect(control(en.chooseRule)).toHaveProperty('value', 'new')
  })

  it('aborts an in-flight save or delete when the page unmounts', async () => {
    const scripted = await open()
    fireEvent.change(control(en.name), { target: { value: 'Name' } })
    fireEvent.change(control(en['field.propertyId']), { target: { value: 'status' } })
    const savedGate = pending<Awaited<ReturnType<AutomationsPort['save']>>>()
    scripted.save.mockImplementation(() => savedGate.promise)
    fireEvent.click(button(en.save))
    cleanup()
    savedGate.reject(new Error('late'))
    await savedGate.promise.catch(() => undefined)
    const current = saved()
    const again = port(() => Promise.resolve(ok(list({ rules: [current] }))))
    render(<Automations port={again} t={t} />)
    await screen.findByRole('heading', { level: 1, name: en.panel })
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    const removed = pending<Awaited<ReturnType<AutomationsPort['deleteRule']>>>()
    again.deleteRule.mockImplementation(() => removed.promise)
    await confirmDeletion(button(en.remove))
    cleanup()
    removed.resolve(ok({ removed: true }))
    await removed.promise
  })

  it('ignores a finished save, delete, or dry run after the page is gone', async () => {
    const scripted = await open()
    fireEvent.change(control(en.name), { target: { value: 'Name' } })
    fireEvent.change(control(en['field.propertyId']), { target: { value: 'status' } })
    const savedGate = pending<Awaited<ReturnType<AutomationsPort['save']>>>()
    scripted.save.mockImplementation(() => savedGate.promise)
    fireEvent.click(button(en.save))
    cleanup()
    savedGate.resolve(ok(saved()))
    await savedGate.promise
    const current = saved()
    const deleting = port(() => Promise.resolve(ok(list({ rules: [current] }))))
    render(<Automations port={deleting} t={t} />)
    await screen.findByRole('heading', { level: 1, name: en.panel })
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    const removed = pending<Awaited<ReturnType<AutomationsPort['deleteRule']>>>()
    deleting.deleteRule.mockImplementation(() => removed.promise)
    await confirmDeletion(button(en.remove))
    cleanup()
    removed.reject(new Error('late'))
    await removed.promise.catch(() => undefined)
    const testing = port(() => Promise.resolve(ok(list({ rules: [current] }))))
    render(<Automations port={testing} t={t} />)
    await screen.findByRole('heading', { level: 1, name: en.panel })
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    const passed = pending<Awaited<ReturnType<AutomationsPort['test']>>>()
    testing.test.mockImplementation(() => passed.promise)
    fireEvent.click(button(en.test))
    cleanup()
    passed.resolve(ok(matched()))
    await passed.promise
    const failing = port(() => Promise.resolve(ok(list({ rules: [current] }))))
    render(<Automations port={failing} t={t} />)
    await screen.findByRole('heading', { level: 1, name: en.panel })
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    const rejected = pending<Awaited<ReturnType<AutomationsPort['test']>>>()
    failing.test.mockImplementation(() => rejected.promise)
    fireEvent.click(button(en.test))
    cleanup()
    rejected.reject(new Error('late'))
    await rejected.promise.catch(() => undefined)
  })

  it('renders a blank comparison and clears the scope when no page can be written', async () => {
    const bare = saved({ draft: draft({ conditions: [{ kind: 'property', fields: {} }] }) })
    const scripted = await open(port(() => Promise.resolve(ok(list({ rules: [bare], pages: [] })))))
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    fireEvent.change(control(en['field.op']), { target: { value: 'neq' } })
    scripted.deleteRule.mockImplementationOnce(() => Promise.resolve(ok({ removed: true })))
    await confirmDeletion(button(en.remove))
    await screen.findByText(en.removed)
    expect(control(en.chooseScope)).toHaveProperty('value', '')
  })
})

describe('dry run and history', () => {
  it('refuses a new rule or an empty sample and shows both dry-run answers', async () => {
    const scripted = await open()
    expect(screen.getByText(en.testEmpty)).toBeTruthy()
    fireEvent.click(button(en.test))
    expect(screen.getAllByText(en.testEmpty).length).toBeGreaterThan(0)
    const current = saved()
    scripted.list.mockImplementation(() => Promise.resolve(ok(list({ rules: [current] }))))
    fireEvent.click(button(en.refresh))
    await screen.findByRole('option', { name: 'Stored' })
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    fireEvent.change(control(en.sample), { target: { value: '' } })
    fireEvent.click(button(en.test))
    expect(screen.getByText(en.testEmpty)).toBeTruthy()
    fireEvent.change(control(en.sample), { target: { value: 'page-1' } })
    fireEvent.click(button(en.test))
    await screen.findByText(en.dryRun)
    expect(screen.getByText(en.testMatched)).toBeTruthy()
    expect(screen.getByText(en.testConditionsPassed)).toBeTruthy()
    expect(screen.getByText(`${en.testWouldRun} ${en['action.set-property']}`)).toBeTruthy()
    expect(screen.getByText(en.testNoApproval)).toBeTruthy()
    scripted.test.mockImplementationOnce(() => Promise.resolve(ok(matched({
      matched: false, conditionsPassed: false, wouldRun: [], needsApproval: true,
    }))))
    fireEvent.click(button(en.test))
    await screen.findByText(en.testUnmatched)
    expect(screen.getByText(en.testConditionsFailed)).toBeTruthy()
    expect(screen.getByText(en.testNone)).toBeTruthy()
    expect(screen.getByText(en.testNeedsApproval)).toBeTruthy()
    scripted.test.mockImplementationOnce(() => Promise.resolve(fail()))
    fireEvent.click(button(en.test))
    await screen.findByText(en['error.forbidden'])
    scripted.test.mockImplementationOnce(() => Promise.reject(new Error('down')))
    fireEvent.click(button(en.test))
    await screen.findByText(en['error.generic'])
  })

  it('shows history, including a run without a finish, and a history failure', async () => {
    const runs = history({
      runs: [{
        id: 'run-1', outcome: 'succeeded', startedAt: 0, finishedAt: 5, reason: '<b>because</b>',
        receipts: [{ index: 0, kind: 'notify', status: 'done', detail: 'sent' }, { index: 1, kind: 'notify', status: 'mystery' }],
      }, { id: 'run-2', outcome: 'mystery', startedAt: Number.NaN, receipts: [] }],
    })
    const scripted = port(() => Promise.resolve(ok(list({ rules: [saved()] }))))
    const gate = pending<Awaited<ReturnType<AutomationsPort['history']>>>()
    scripted.history.mockImplementation(() => gate.promise)
    render(<Automations port={scripted} t={t} />)
    await screen.findByRole('heading', { level: 1, name: en.panel })
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    expect(screen.getByRole('heading', { level: 2, name: en.history })).toBeTruthy()
    await screen.findByRole('status', { name: en.loading })
    gate.resolve(ok(runs))
    await screen.findByText(/Succeeded/)
    expect(screen.getByText('<b>because</b>')).toBeTruthy()
    expect(screen.getByText(en['outcome.unknown'])).toBeTruthy()
    expect(screen.getByText(/sent/)).toBeTruthy()
    scripted.history.mockImplementationOnce(() => Promise.resolve(ok(history())))
    fireEvent.click(button(en.refresh))
    await screen.findByText(en.historyEmpty)
    scripted.history.mockImplementationOnce(() => Promise.resolve(fail('automationsPage/forbidden')))
    fireEvent.click(button(en.refresh))
    await screen.findByRole('alert')
    scripted.history.mockImplementationOnce(() => Promise.reject(new Error('down')))
    fireEvent.click(button(en.refresh))
    await screen.findByText(en['error.generic'])
  })

  it('drops a history response that belongs to a rule the reader left', async () => {
    const scripted = port(() => Promise.resolve(ok(list({ rules: [saved(), saved({ id: 'rule-2', name: 'Two', draft: draft({ name: 'Two' }) })] }))))
    const gate = pending<Awaited<ReturnType<AutomationsPort['history']>>>()
    scripted.history.mockImplementationOnce(() => gate.promise)
    render(<Automations port={scripted} t={t} />)
    await screen.findByRole('heading', { level: 1 })
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    fireEvent.change(control(en.chooseRule), { target: { value: 'new' } })
    gate.resolve(ok(history({ runs: [{ id: 'run-1', outcome: 'succeeded', startedAt: 1, receipts: [] }] })))
    await gate.promise
    expect(screen.queryByText(en['outcome.succeeded'])).toBeNull()
    const late = pending<Awaited<ReturnType<AutomationsPort['history']>>>()
    scripted.history.mockImplementation(() => late.promise)
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    cleanup()
    late.reject(new Error('late'))
    await late.promise.catch(() => undefined)
  })
})

describe('layout', () => {
  it('wraps at a narrow width and clears the desktop frame', () => {
    const css = readFileSync(resolve(import.meta.dirname, '../src/automations/Automations.module.css'), 'utf8')
    expect(css).toContain('calc(28px + var(--dsh-frame-top-clearance, 0px))')
    expect(css).toContain('overflow-wrap: anywhere')
    expect(css).toContain('@media (hover: hover)')
    expect(css).toContain('390px')
    expect(css).toContain('min(720px, 100%)')
  })
})
