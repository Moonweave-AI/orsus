// @vitest-environment jsdom
/** Workforce page: loading, tabs, requisition form and decision view, lifecycle details, offboarding wizard, archive, and rehire. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { useAction } from '../src/workforce/actions.ts'
import { Workforce } from '../src/workforce/Workforce.tsx'
import { WorkforceAttention } from '../src/workforce/WorkforceAttention.tsx'
import { WorkforceCreator } from '../src/workforce/WorkforceCreator.tsx'
import { emptyCapabilityOptions } from '../src/workforce/capability-options.ts'
import { en, zh } from '../src/workforce/locales.ts'
import {
  archived, fail, ok, port, preview, proposal, refused, requisition, resident,
} from './workforce.support.client.ts'

afterEach(() => { cleanup() })

type Port = ReturnType<typeof port>

const t = makeTranslate(en)

it('opens the hiring Creator without submitting until the member completes the real form', async () => {
  const member = { signal: new AbortController().signal, revision: 1 }
  const access = { getSnapshot: () => member, subscribe: () => () => {} }
  const scripted = port()
  render(<WorkforceCreator port={scripted} memberAccess={access} membershipRevision={1} sessionId="hiring-session"
    knownReview={false} request={{ kind: 'hire', role: {
      name: 'Analyst', circleId: 'circle-1', circleName: 'Product', purpose: 'Review evidence', accountabilities: ['Analyze reports'],
    } }} t={t} loadCapabilities={() => Promise.resolve(emptyCapabilityOptions)} />)
  fireEvent.click(await screen.findByRole('button', { name: en['form.title'] }))
  expect(scripted.createRequisition).not.toHaveBeenCalled()
  const editor = within(screen.getByRole('dialog', { name: en['form.title'] }))
  expect(editor.getByRole('textbox', { name: en['field.role'] })).toHaveProperty('value', 'Analyst')
  expect(editor.getByRole('textbox', { name: en['field.purpose'] })).toHaveProperty('value', 'Review evidence')
  fireEvent.change(editor.getByRole('textbox', { name: en['field.justification'] }), { target: { value: 'Expand QA coverage' } })
  fireEvent.click(editor.getByRole('button', { name: en['form.submit'] }))
  await screen.findByText(en['creator.hireSubmitted'])
  expect(scripted.createRequisition).toHaveBeenCalledOnce()
})

it('counts only available Workforce decisions and withdraws the count when access ends', async () => {
  const authorization = new AbortController()
  let member: { readonly signal: AbortSignal | undefined; readonly revision: number } = { signal: authorization.signal, revision: 1 }
  let update = (): void => {}
  const access = {
    getSnapshot: () => member,
    subscribe: (listener: () => void) => { update = listener; return () => {} },
  }
  const scripted = port({
    requisitions: () => Promise.resolve(ok([requisition({ canDecide: true }), requisition({ canDecide: false })])),
    residents: () => Promise.resolve(ok([resident({ offboarding: proposal({ canDecide: true }) }), resident()])),
  })
  render(<WorkforceAttention port={scripted} access={access} subscribe={() => () => {}} getRevision={() => 0} />)
  await screen.findByText('2')
  expect(scripted.listRequisitions).toHaveBeenCalledWith({ state: 'requisition' }, expect.any(AbortSignal))
  act(() => {
    authorization.abort()
    member = { signal: undefined, revision: 2 }
    update()
  })
  expect(screen.queryByText('2')).toBeNull()
})

async function open(scripted: Port, tab?: string) {
  const rendered = render(<Workforce port={scripted} t={t} />)
  await screen.findByRole('heading', { level: 1 })
  if (tab !== undefined) showTab(tab)
  return rendered
}

const showTab = (name: string) => {
  const tabs = screen.getAllByRole('tab')
  const tab = tabs.find(item => item.textContent?.trim() === name || item.textContent?.startsWith(name + ' '))
  if (tab === undefined) throw new Error(`No tab named ${name}`)
  fireEvent.click(tab)
}
const click = (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })) }
const type = (name: string | RegExp, value: string) => { fireEvent.change(screen.getByLabelText(name), { target: { value } }) }
const pending = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('page', () => {
  it('shows a spinner, then the title, the tabs, and the requisitions', async () => {
    const scripted = port()
    scripted.listResidents.mockResolvedValue(ok([resident({ state: 'probation' })]))
    render(<Workforce port={scripted} t={t} />)
    expect(screen.getByRole('status', { name: en['page.loading'] })).toBeTruthy()
    await screen.findByRole('heading', { level: 1, name: en['panel'] })
    expect(scripted.listRequisitions).toHaveBeenCalledWith({}, expect.any(AbortSignal))
    expect(screen.getAllByRole('tab').map(node => node.textContent?.replace(/\s*\d*$/, ''))).toEqual([
      en['tab.requisitions'], en['tab.probation'], en['tab.offboarding'], en['tab.archived'],
    ])
    expect(screen.getByText('Data analyst')).toBeTruthy()
    showTab(en['tab.probation'])
    expect(screen.getByText('Analyst')).toBeTruthy()
    showTab(en['tab.archived'])
    expect(screen.getByText('Retired')).toBeTruthy()
  })

  it('renders Chinese copy', async () => {
    render(<Workforce port={port()} t={makeTranslate(zh)} />)
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(zh['panel'])
  })

  it.each([
    ['circles', { circles: () => Promise.resolve(fail(new RemoteError('workforce/unauthenticated', 'x', { reason: 'r' }))) }, 'error.unauthenticated'],
    ['requisitions', { requisitions: () => Promise.resolve(refused('x')) }, 'error.refused'],
    ['residents', { residents: () => Promise.resolve(fail(new RemoteError('workforce/forbidden', 'x', { reason: 'r' }))) }, 'error.forbidden'],
    ['archived', { archived: () => Promise.resolve(fail(new RemoteError('gateway/internal', 'x', {}))) }, 'error.generic'],
  ] as const)('reports a failed first load of the %s list with a retry', async (_name, script, key) => {
    const scripted = port(script)
    render(<Workforce port={scripted} t={t} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en[key])
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    scripted.listCircles.mockImplementation(() => Promise.resolve(ok([])))
    scripted.listRequisitions.mockImplementation(() => Promise.resolve(ok([])))
    scripted.listResidents.mockImplementation(() => Promise.resolve(ok([])))
    scripted.listArchived.mockImplementation(() => Promise.resolve(ok([])))
    click(en['page.retry'])
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByText(en['requisition.empty'])).toBeTruthy()
  })

  it('reports a rejected first load as an unreachable local service', async () => {
    render(<Workforce port={port({ circles: () => Promise.reject(new Error('down')) })} t={t} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.transport'])
  })

  it('keeps the page and offers a retry when a refresh fails', async () => {
    const scripted = port()
    await open(scripted)
    scripted.listResidents.mockImplementation(() => Promise.resolve(refused('stale-approval')))
    click(en['page.refresh'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.stale'])
    expect(screen.getByText('Data analyst')).toBeTruthy()
    scripted.listResidents.mockImplementation(() => Promise.reject(new Error('down')))
    click(en['page.retry'])
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.transport']) })
    scripted.listResidents.mockImplementation(() => Promise.resolve(ok([])))
    click(en['page.retry'])
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('disables Refresh while reloading and keeps a failed first load retryable once', async () => {
    const scripted = port({ circles: () => Promise.resolve(refused('x')) })
    render(<Workforce port={scripted} t={t} />)
    await screen.findByRole('alert')
    const slow = pending<never>()
    scripted.listCircles.mockImplementation(() => slow.promise as never)
    click(en['page.retry'])
    expect((screen.getByRole('button', { name: en['page.retry'] }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('ignores answers that arrive after the page unmounted', async () => {
    const slow = pending<never>()
    const late = render(<Workforce port={port({ circles: () => slow.promise as never })} t={t} />)
    late.unmount()
    await act(async () => { slow.resolve(ok([]) as never); await Promise.resolve() })
    const rejecting = pending<never>()
    const other = render(<Workforce port={port({ circles: () => rejecting.promise as never })} t={t} />)
    other.unmount()
    await act(async () => { rejecting.resolve(Promise.reject(new Error('late')) as never); await Promise.resolve().catch(() => undefined) })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('requisitions', () => {
  it('compares recruitment stages within the displayed requisitions', async () => {
    const approved = requisition({ state: 'assembly', assembled: true, reachedActive: false,
      decision: { decision: 'approved', by: 'Owner', at: 1 } })
    const pending = requisition({ id: 'rq-2', reachedActive: false })
    await open(port({
      requisitions: () => Promise.resolve(ok([approved, pending])),
      residents: () => Promise.resolve(ok([resident({ state: 'active' })])),
    }))
    const stage = within(screen.getByRole('region', { name: en['workforce.pipeline'] })).getAllByRole('listitem')
    expect(stage.map(entry => entry.textContent)).toEqual([
      `2${en['workforce.requested']}`,
      `1${en['workforce.approved']}50%`,
      `1${en['workforce.enteredProbation']}100%`,
      `0${en['workforce.active']}0%`,
    ])
  })

  it('retries an approved requisition using its approved revision and reloads the residents after assembly', async () => {
    const approved = requisition({ state: 'assembly', canDecide: false, canAssemble: true })
    const scripted = port({ requisitions: () => Promise.resolve(ok([approved])), residents: () => Promise.resolve(ok([])) })
    scripted.assembleRequisition.mockResolvedValueOnce(refused('assembly-step-failed'))
    await open(scripted)
    click('View requisition Data analyst')
    click(en['requisition.assemble'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.assemblyFailed'])
    scripted.assembleRequisition.mockImplementationOnce(async () => {
      const completed = { ...approved, assembled: true, canAssemble: false }
      scripted.listRequisitions.mockResolvedValue(ok([completed]))
      scripted.listResidents.mockResolvedValue(ok([resident({ state: 'probation' })]))
      return ok(completed)
    })
    click(en['requisition.retryAssembly'])
    const details = screen.getByRole('region', { name: 'Decision for requisition Data analyst' })
    await within(details).findByText(en['requisition.assembled'])
    expect(scripted.assembleRequisition.mock.calls).toEqual([
      [{ requisitionId: approved.id, revision: approved.revision }],
      [{ requisitionId: approved.id, revision: approved.revision }],
    ])
    showTab(en['tab.probation'])
    expect(screen.getByText('Analyst')).toBeTruthy()
  })

  it('drafts a standing requisition and reloads', async () => {
    const scripted = port()
    await open(scripted)
    click(en['requisition.new'])
    const submit = screen.getByRole('button', { name: en['form.submit'] }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    type(en['field.role'], ' Reviewer ')
    type(en['field.purpose'], 'Review')
    type(en['field.justification'], 'Overloaded')
    type(en['field.accountabilities'], 'a, b')
    type(en['field.skills'], 'review')
    type(en['field.tools'], 'grep')
    type(en['field.scopesHint'], 'space-page:page-9:write')
    type(en['field.costLimit'], '4.5')
    fireEvent.change(screen.getByRole('combobox', { name: en['field.circle'] }), { target: { value: 'c2' } })
    expect(submit.disabled).toBe(false)
    fireEvent.submit(screen.getByRole('form', { name: en['form.title'] }))
    await waitFor(() => { expect(scripted.createRequisition).toHaveBeenCalledTimes(1) })
    expect(scripted.createRequisition).toHaveBeenCalledWith({
      role: 'Reviewer', circleId: 'c2', purpose: 'Review', accountabilities: ['a', 'b'], skills: ['review'], tools: ['grep'],
      scopes: [{ kind: 'space-page', id: 'page-9', access: 'write' }], kpis: [], budget: { dailyCostLimitUsd: 4.5 },
      justification: 'Overloaded', kind: 'standing',
    })
    await waitFor(() => { expect(scripted.listRequisitions).toHaveBeenCalledTimes(2) })
    expect(screen.queryByRole('form')).toBeNull()
  })

  it('drafts a temporary requisition that ends after the entered days', async () => {
    const scripted = port()
    await open(scripted)
    click(en['requisition.new'])
    type(en['field.role'], 'Temp')
    type(en['field.purpose'], 'P')
    type(en['field.justification'], 'J')
    fireEvent.click(screen.getByRole('tab', { name: en['requisition.kind.temporary'] }))
    type(en['field.days'], '7')
    const before = Date.now()
    click(en['form.submit'])
    await waitFor(() => { expect(scripted.createRequisition).toHaveBeenCalledTimes(1) })
    const input = scripted.createRequisition.mock.calls[0]?.[0]
    expect(input).toMatchObject({ kind: 'temporary', budget: {}, scopes: [] })
    expect((input?.expiresAt ?? 0) - before).toBeGreaterThanOrEqual(7 * 86_400_000 - 5000)
  })

  it.each([
    ['unreadable scopes', { [en['field.scopesHint']]: 'oops' }],
    ['a non-numeric cost limit', { [en['field.costLimit']]: 'lots' }],
  ])('refuses %s without calling the Host', async (_name, fields) => {
    const scripted = port()
    await open(scripted)
    click(en['requisition.new'])
    type(en['field.role'], 'R')
    type(en['field.purpose'], 'P')
    type(en['field.justification'], 'J')
    for (const [name, value] of Object.entries(fields)) type(name, value)
    click(en['form.submit'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.invalid'])
    expect(scripted.createRequisition).not.toHaveBeenCalled()
  })

  it('refuses a temporary requisition without positive days', async () => {
    const scripted = port()
    await open(scripted)
    click(en['requisition.new'])
    type(en['field.role'], 'R')
    type(en['field.purpose'], 'P')
    type(en['field.justification'], 'J')
    fireEvent.click(screen.getByRole('tab', { name: en['requisition.kind.temporary'] }))
    click(en['form.submit'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.invalid'])
    fireEvent.click(screen.getByRole('tab', { name: en['requisition.kind.standing'] }))
    expect(screen.queryByLabelText(en['field.days'])).toBeNull()
    click(en['form.submit'])
    await waitFor(() => { expect(scripted.createRequisition).toHaveBeenCalledTimes(1) })
  })

  it('shows a Host refusal and lets the member cancel the form', async () => {
    const scripted = port()
    scripted.createRequisition.mockImplementation(() => Promise.resolve(refused('hire-limit-reached')))
    await open(scripted)
    click(en['requisition.new'])
    expect(screen.getByRole('button', { name: en['requisition.new'] }).getAttribute('aria-disabled')).toBe('true')
    type(en['field.role'], 'R')
    type(en['field.purpose'], 'P')
    type(en['field.justification'], 'J')
    click(en['form.submit'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.hireLimit'])
    click(en['page.cancel'])
    expect(screen.queryByRole('form')).toBeNull()
  })

  it('keeps Submit disabled when there are no circles to join', async () => {
    await open(port({ circles: () => Promise.resolve(ok([])) }))
    click(en['requisition.new'])
    type(en['field.role'], 'R')
    type(en['field.purpose'], 'P')
    type(en['field.justification'], 'J')
    expect((screen.getByRole('button', { name: en['form.submit'] }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('keeps the approved requisition open for assembly after submitting a note', async () => {
    const scripted = port()
    await open(scripted)
    click(en['requisition.open'].replace('{role}', 'Data analyst'))
    const view = screen.getByRole('region', { name: en['requisition.decisionFor'].replace('{role}', 'Data analyst') })
    expect(within(view).getByText('Overloaded')).toBeTruthy()
    expect(within(view).getByText('read page-1')).toBeTruthy()
    expect(within(view).getByText('search')).toBeTruthy()
    expect(within(view).getByText(en['budget.cost'].replace('{usd}', '3'))).toBeTruthy()
    expect(within(view).getByText('inbox-1')).toBeTruthy()
    const approved = requisition({ state: 'assembly', canDecide: false, canAssemble: true })
    scripted.decideRequisition.mockImplementationOnce(async () => {
      scripted.listRequisitions.mockResolvedValue(ok([approved]))
      return ok(approved)
    })
    type(en['decision.note'], ' fine ')
    click(en['decision.approve'])
    await waitFor(() => { expect(scripted.decideRequisition).toHaveBeenCalledTimes(1) })
    expect(scripted.decideRequisition).toHaveBeenCalledWith({ requisitionId: 'rq-1', decision: 'approved', revision: 2, note: 'fine' })
    await waitFor(() => { expect(scripted.listRequisitions).toHaveBeenCalledTimes(2) })
    expect(await within(view).findByRole('button', { name: en['requisition.assemble'] })).toBeTruthy()
  })

  it('rejects without a note and reports a stale revision', async () => {
    const scripted = port()
    scripted.decideRequisition.mockImplementation(() => Promise.resolve(refused('stale-approval')))
    await open(scripted)
    click(en['requisition.open'].replace('{role}', 'Data analyst'))
    click(en['decision.reject'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.stale'])
    expect(scripted.decideRequisition).toHaveBeenCalledWith({ requisitionId: 'rq-1', decision: 'rejected', revision: 2 })
    click(en['page.close'])
    expect(screen.queryByRole('region', { name: en['requisition.decisionFor'].replace('{role}', 'Data analyst') })).toBeNull()
  })

  it('shows settled requisitions without decision buttons, including cancellation and empty facts', async () => {
    const settled = requisition({
      id: 'rq-2', role: 'Temp writer', state: 'rejected', kind: 'temporary', expiresAt: 1_700_000_000_000, canDecide: false,
      scopes: [], tools: [], budget: {},
      decision: { decision: 'approved', by: 'Owner', note: 'ok', at: 1 }, cancellation: { at: 2, reason: 'expired' },
    })
    const plain = requisition({ id: 'rq-3', role: 'Editor', state: 'assembly', canDecide: false, decision: { decision: 'rejected', by: 'Owner', at: 1 } })
    await open(port({ requisitions: () => Promise.resolve(ok([settled, plain])) }))
    click(en['requisition.open'].replace('{role}', 'Temp writer'))
    const view = screen.getByRole('region', { name: en['requisition.decisionFor'].replace('{role}', 'Temp writer') })
    expect(within(view).getByText(en['decision.approvedBy'].replace('{name}', 'Owner'), { exact: false })).toBeTruthy()
    expect(within(view).getByText(en['decision.cancelled'].replace('{reason}', 'expired'))).toBeTruthy()
    expect(within(view).getAllByText(en['value.none'])).toHaveLength(3)
    expect(within(view).queryByRole('button', { name: en['decision.approve'] })).toBeNull()
    click(en['page.close'])
    click(en['requisition.open'].replace('{role}', 'Editor'))
    expect(within(screen.getByRole('region', { name: en['requisition.decisionFor'].replace('{role}', 'Editor') })).getByText(en['decision.rejectedBy'].replace('{name}', 'Owner'))).toBeTruthy()
  })
})

describe('residents', () => {
  it('keeps the review and choices in one sheet until an extension is submitted', async () => {
    const deadline = Date.now() + 86_400_000
    const row = resident({ state: 'probation', canManageLifecycle: true, probationDueAt: deadline })
    const scripted = port({ residents: () => Promise.resolve(ok([row])) })
    const extendProbation = vi.fn(async () => ok(row))
    const startImprovement = vi.fn(async () => ok(row))
    render(<Workforce port={{ ...scripted, extendProbation, startImprovement }} t={t} initialTab="probation" />)
    fireEvent.click(await screen.findByRole('button', { name: en['resident.open'].replace('{name}', row.name) }))
    const review = screen.getByRole('dialog', { name: row.name })
    const options = within(review)
    fireEvent.click(options.getByRole('button', { name: en['improvement.start'] }))
    expect(options.getByRole('textbox', { name: en['improvement.targetsLabel'] })).toBeTruthy()
    expect(options.getByRole('button', { name: en['probation.extend'] })).toBeTruthy()
    fireEvent.click(options.getByRole('button', { name: en['probation.extend'] }))
    expect(options.getByRole('heading', { name: en['probation.title'] })).toBeTruthy()
    expect(screen.getAllByRole('dialog')).toEqual([review])
    fireEvent.click(options.getByRole('button', { name: en['probation.addDays'].replace('{days}', '7') }))
    fireEvent.click(options.getByRole('button', { name: en['probation.extendSubmit'] }))
    await screen.findByText(en['probation.reviewSaved'])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(startImprovement).not.toHaveBeenCalled()
    expect(extendProbation).toHaveBeenCalledWith({ residentId: row.residentId, expectedAt: deadline, until: expect.any(Number) })
  })

  it('lists residents and shows probation, scorecard, and improvement targets', async () => {
    const row = resident({
      state: 'improvement', kind: 'temporary', expiresAt: 1_700_000_000_000,
      probation: { passRate: 0.8, evaluated: 5, passed: true, threshold: 0.75, note: 'solid' },
      scorecard: {
        periods: [
          { period: '2026-W45', outcome: 'below', at: 1, note: 'slow' },
          { period: '2026-W46', outcome: 'below', at: 2 },
          { period: '2026-W47', outcome: 'meets', at: 3 },
        ],
        consecutiveBelow: 2,
      },
      improvement: { targets: ['Cut latency'], startedAt: 1_700_000_000_000 },
    })
    const failed = resident({
      residentId: 'res-2', name: 'Newbie', state: 'probation',
      scorecard: { periods: [{ period: '2026-W44', outcome: 'meets', at: 1 }], consecutiveBelow: 0 },
      probation: { passRate: 0.4, evaluated: 5, passed: false, threshold: 0.75 },
    })
    await open(port({ residents: () => Promise.resolve(ok([row, failed])) }), en['tab.probation'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    const detail = screen.getByRole('region', { name: en['resident.detail'].replace('{name}', 'Analyst') })
    expect(within(detail).getByText(`${en['probation.passed'].replace('{percent}', '80').replace('{count}', '5').replace('{threshold}', '75')} · solid`)).toBeTruthy()
    expect(within(detail).getByText(`${en['scorecard.below'].replace('{period}', '2026-W45')} · slow`)).toBeTruthy()
    expect(within(detail).getByText(en['scorecard.meets'].replace('{period}', '2026-W47'))).toBeTruthy()
    expect(within(detail).getByText(en['scorecard.twoBelow'].replace('{count}', '2'))).toBeTruthy()
    expect(within(detail).getByText('Cut latency')).toBeTruthy()
    click(en['page.close'])
    click(en['resident.open'].replace('{name}', 'Newbie'))
    expect(screen.getByText(en['probation.failed'].replace('{percent}', '40').replace('{count}', '5').replace('{threshold}', '75'))).toBeTruthy()
    expect(screen.getByText(en['scorecard.meets'].replace('{period}', '2026-W44'))).toBeTruthy()
    expect(screen.queryByText(/in a row/)).toBeNull()
    expect(screen.queryByRole('button', { name: en['offboarding.start'] })).toBeNull()
    click(en['page.close'])
    expect(screen.queryByRole('region', { name: /Newbie/ })).toBeNull()
  })

  it('localizes the knowledge export preview title in Chinese', async () => {
    const translated = makeTranslate(zh)
    render(<Workforce port={port()} t={translated} />)
    await screen.findByRole('heading', { level: 1 })
    click(zh['workforce.startOffboarding'])
    fireEvent.click(await screen.findByRole('button', { name: zh['resident.open'].replace('{name}', 'Analyst') }))
    click(zh['offboarding.start'])
    fireEvent.click(await screen.findByRole('radio', { name: zh['offboarding.reason.other'] }))
    type(zh['offboarding.detail'], '交接说明')
    for (let step = 0; step < 3; step += 1) click(zh['offboarding.next'])
    expect(await screen.findByText(zh['offboarding.exportPage'].replace('{title}', zh['offboarding.exportTitle'].replace('{name}', 'Analyst')))).toBeTruthy()
  })

  it('shows an empty list message', async () => {
    await open(port({ residents: () => Promise.resolve(ok([])) }), en['tab.offboarding'])
    expect(screen.getByText(en['workforce.noOffboarding'])).toBeTruthy()
  })

  it('shows a pending offboarding request and decides it', async () => {
    const scripted = port({ residents: () => Promise.resolve(ok([resident({ offboarding: proposal() })])) })
    await open(scripted, en['tab.offboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    expect(screen.getByText(en['proposal.offboarding'])).toBeTruthy()
    expect(screen.getByText(en['proposal.inbox'].replace('{id}', 'inbox-9'))).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['offboarding.start'] })).toBeNull()
    click(en['decision.approve'])
    await waitFor(() => { expect(scripted.decideProposal).toHaveBeenCalledWith({ proposalId: 'prop-1', decision: 'approved' }) })
    await waitFor(() => { expect(scripted.listResidents).toHaveBeenCalledTimes(2) })
  })

  it('declines a request and reports a refusal', async () => {
    const scripted = port({ residents: () => Promise.resolve(ok([resident({ offboarding: proposal() })])) })
    scripted.decideProposal.mockImplementation(() => Promise.resolve(refused('offboarding-incomplete')))
    await open(scripted, en['tab.offboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    click(en['decision.reject'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.offboardingIncomplete'])
  })

  it('hides decision buttons for a request the member cannot decide', async () => {
    await open(port({ residents: () => Promise.resolve(ok([resident({ offboarding: proposal({ canDecide: false }) })])) }), en['tab.offboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    expect(screen.queryByRole('button', { name: en['decision.approve'] })).toBeNull()
  })

  it('resumes an offboarding that was approved but did not finish', async () => {
    const stuck = resident({ state: 'offboarding', offboarding: proposal({ state: 'approved', canDecide: false }) })
    const scripted = port({ residents: () => Promise.resolve(ok([stuck])) })
    await open(scripted, en['tab.offboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    expect(screen.getByText(en['proposal.approved'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['decision.reject'] })).toBeNull()
    click(en['offboarding.resume'])
    await waitFor(() => { expect(scripted.resumeOffboarding).toHaveBeenCalledWith({ residentId: 'res-1' }) })
    scripted.resumeOffboarding.mockImplementation(() => Promise.resolve(refused('offboarding-incomplete')))
    await waitFor(() => { expect(scripted.listResidents).toHaveBeenCalledTimes(2) })
    click(en['offboarding.resume'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.offboardingIncomplete'])
  })

  it('lists an interrupted offboarding and a completed receipt and explains where execution stopped', async () => {
    const active = resident({ state: 'offboarding', offboarding: proposal({
      state: 'approved', canDecide: false, offboardingProgress: {
        startedAt: 1, updatedAt: 2, completed: ['freeze', 'handoff', 'knowledge-draft'], failedAt: 'revocation',
      },
    }) })
    const receipt = archived({ residentId: 'earlier', name: 'Previous analyst', offboardingProgress: {
      startedAt: 1, updatedAt: 2, completed: ['freeze', 'handoff', 'knowledge-draft', 'revocation', 'budget-close', 'archive'],
    } })
    await open(port({ residents: () => Promise.resolve(ok([active])), archived: () => Promise.resolve(ok([receipt])) }), en['tab.offboarding'])
    expect(screen.getByText(en['offboarding.interrupted'])).toBeTruthy()
    expect(screen.getAllByRole('progressbar')).toHaveLength(2)
    click(en['resident.open'].replace('{name}', 'Analyst'))
    const detail = within(screen.getByRole('dialog'))
    const progress = detail.getByRole('region', { name: en['offboarding.progress'] })
    const timeline = within(progress).getByRole('list', { name: en['offboarding.steps'] })
    const [freeze, handoff, knowledge, revocation, budget, archive] = within(timeline).getAllByRole('listitem')
    for (const stage of [freeze, handoff, knowledge]) expect(stage?.textContent).toContain(en['offboarding.stepDone'])
    expect(revocation?.getAttribute('aria-current')).toBe('step')
    expect(revocation?.textContent).toContain(en['offboarding.stepFailed'])
    for (const stage of [budget, archive]) expect(stage?.textContent).toContain(en['offboarding.stepPending'])
    expect(within(progress).getByRole('status').textContent)
      .toContain(en['offboarding.stepStoppedAt'].replace('{stage}', en['offboarding.phase.revocation']))
    expect(detail.getByRole('button', { name: en['offboarding.resume'] })).toBeTruthy()
    click(en['page.close'])
    const completed = en['offboarding.receiptFor'].replace('{name}', receipt.name)
    click(completed)
    expect(within(screen.getByRole('dialog', { name: completed })).getByRole('progressbar')).toHaveProperty('value', 6)
  })
})

describe('offboarding wizard', () => {
  async function wizard(scripted = port()) {
    await open(scripted)
    click(en['workforce.startOffboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    click(en['offboarding.start'])
    await screen.findByRole('form', { name: en['offboarding.title'].replace('{name}', 'Analyst') })
    return scripted
  }

  function fillReason(detail = 'Role closed', reason = en['offboarding.reason.role-removed']): void {
    fireEvent.click(screen.getByRole('radio', { name: reason }))
    type(en['offboarding.detail'], detail)
    click(en['offboarding.next'])
  }

  it('previews handoff, revocations, and export before sending the request', async () => {
    const scripted = await wizard()
    expect(scripted.previewOffboarding).toHaveBeenCalledWith({ residentId: 'res-1' }, expect.any(AbortSignal))
    expect(screen.getByRole('button', { name: en['offboarding.next'] })).toHaveProperty('disabled', true)
    fillReason(' Role closed ')
    expect(screen.getByText(en['offboarding.handoffAgent'].replace('{name}', 'Lead'))).toBeTruthy()
    click(en['offboarding.next'])
    expect(screen.getByText(en['offboarding.revokeScope'].replace('{access}', 'write').replace('{id}', 'page-1'))).toBeTruthy()
    expect(screen.getByText(en['offboarding.closeBudget'])).toBeTruthy()
    click(en['offboarding.next'])
    expect(screen.getByText(en['offboarding.exportPage'].replace('{title}', 'Handover: Analyst'))).toBeTruthy()
    expect(screen.getByText(en['offboarding.exportDuties'].replace('{count}', '2'))).toBeTruthy()
    expect(screen.getByText(en['offboarding.exportKpis'].replace('{count}', '1'))).toBeTruthy()
    click(en['offboarding.next'])
    expect(screen.getByRole('button', { name: en['offboarding.submit'] })).toHaveProperty('disabled', true)
    type(en['offboarding.confirmName'].replace('{name}', 'Analyst'), 'Analyst')
    click(en['offboarding.submit'])
    await waitFor(() => { expect(scripted.startOffboarding).toHaveBeenCalledTimes(1) })
    expect(scripted.startOffboarding).toHaveBeenCalledWith({ residentId: 'res-1', reason: 'role-removed', detail: 'Role closed' })
    await waitFor(() => { expect(scripted.listResidents).toHaveBeenCalledTimes(2) })
  })

  it('goes back a step, reports a refusal, and can be cancelled', async () => {
    const scripted = port()
    scripted.startOffboarding.mockImplementation(() => Promise.resolve(refused('reviewer-protected')))
    await wizard(scripted)
    fillReason('why')
    click(en['offboarding.back'])
    expect(screen.getByRole('radio', { name: en['offboarding.reason.role-removed'] })).toHaveProperty('checked', true)
    for (let step = 0; step < 4; step += 1) click(en['offboarding.next'])
    type(en['offboarding.confirmName'].replace('{name}', 'Analyst'), 'Analyst')
    click(en['offboarding.submit'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.reviewerProtected'])
    click(en['offboarding.back'])
    click(en['page.cancel'])
    expect(screen.queryByRole('form')).toBeNull()
    expect(screen.getByRole('button', { name: en['offboarding.start'] })).toBeTruthy()
  })

  it('names a human coordinator and says when there is none', async () => {
    const human = port()
    human.previewOffboarding.mockImplementation(() => Promise.resolve(ok(preview({ handoff: { name: 'Ada', kind: 'human' } }))))
    await wizard(human)
    fillReason()
    expect(screen.getByText(en['offboarding.handoffHuman'].replace('{name}', 'Ada'))).toBeTruthy()
    cleanup()
    const none = port()
    none.previewOffboarding.mockImplementation(() => Promise.resolve(ok(preview({ handoff: {} }))))
    await wizard(none)
    fillReason()
    expect(screen.getByText(en['offboarding.noHandoff'])).toBeTruthy()
  })

  it.each([
    ['a refusal', () => Promise.resolve(refused('illegal-transition')), 'error.refused'],
    ['a rejected call', () => Promise.reject(new Error('down')), 'error.transport'],
  ] as const)('reports %s while previewing', async (_name, answer, key) => {
    const scripted = port()
    scripted.previewOffboarding.mockImplementation(answer as never)
    await open(scripted)
    click(en['workforce.startOffboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    click(en['offboarding.start'])
    expect((await screen.findByRole('alert')).textContent).toBe(en[key])
    click(en['page.cancel'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores a preview that arrives after the wizard closed', async () => {
    const slow = pending<never>()
    const scripted = port()
    scripted.previewOffboarding.mockImplementation(() => slow.promise as never)
    await open(scripted)
    click(en['workforce.startOffboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    click(en['offboarding.start'])
    expect(screen.getByRole('status', { name: en['page.loading'] })).toBeTruthy()
    click(en['resident.open'].replace('{name}', 'Analyst'))
    await act(async () => { slow.resolve(ok(preview()) as never); await Promise.resolve() })
    expect(screen.queryByRole('form')).toBeNull()
    const failing = port()
    const late = pending<never>()
    failing.previewOffboarding.mockImplementation(() => late.promise as never)
    cleanup()
    await open(failing)
    click(en['workforce.startOffboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    click(en['offboarding.start'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    await act(async () => { late.resolve(Promise.reject(new Error('late')) as never); await Promise.resolve() })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('archive and rehire', () => {
  it('shows an empty archive', async () => {
    await open(port({ archived: () => Promise.resolve(ok([])) }), en['tab.archived'])
    expect(screen.getByText(en['archived.empty'])).toBeTruthy()
  })

  it('proposes a rehire with a reason', async () => {
    const scripted = port()
    await open(scripted, en['tab.archived'])
    click(en['rehire.open'])
    const propose = screen.getByRole('button', { name: en['rehire.propose'] }) as HTMLButtonElement
    expect(propose.disabled).toBe(true)
    type(en['rehire.detail'].replace('{name}', 'Retired'), ' needed again ')
    click(en['rehire.propose'])
    await waitFor(() => { expect(scripted.proposeRehire).toHaveBeenCalledWith({ residentId: 'res-2', detail: 'needed again' }) })
    await waitFor(() => { expect(scripted.listArchived).toHaveBeenCalledTimes(2) })
  })

  it('reports a refused rehire proposal', async () => {
    const scripted = port()
    scripted.proposeRehire.mockImplementation(() => Promise.resolve(refused('hire-limit-reached')))
    await open(scripted, en['tab.archived'])
    click(en['rehire.open'])
    type(en['rehire.detail'].replace('{name}', 'Retired'), 'why')
    click(en['rehire.propose'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.hireLimit'])
  })

  it('keeps rejection available after approval fails as stale', async () => {
    const scripted = port({ archived: () => Promise.resolve(ok([archived({ rehire: proposal({ type: 'rehire', state: 'approved' }) })])) })
    scripted.decideProposal.mockImplementationOnce(() => Promise.resolve(refused('stale-approval')))
    await open(scripted, en['tab.archived'])
    click(en['decision.approve'])
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.stale'])
    click(en['decision.reject'])
    await waitFor(() => { expect(scripted.decideProposal).toHaveBeenLastCalledWith({ proposalId: 'prop-1', decision: 'rejected' }) })
    await waitFor(() => { expect(scripted.listArchived).toHaveBeenCalledTimes(2) })
  })

  it('decides a pending rehire request in place', async () => {
    const scripted = port({ archived: () => Promise.resolve(ok([archived({ rehire: proposal({ type: 'rehire', detail: 'Back' }) })])) })
    await open(scripted, en['tab.archived'])
    expect(screen.getByText(en['proposal.rehire'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['rehire.propose'] })).toBeNull()
    click(en['decision.approve'])
    await waitFor(() => { expect(scripted.decideProposal).toHaveBeenCalledWith({ proposalId: 'prop-1', decision: 'approved' }) })
  })
})

describe('useAction', () => {
  it('ignores a second call while one is in flight and clears the failure on the next call', async () => {
    const { result } = renderHook(() => useAction())
    const first = pending<ReturnType<typeof ok<number>> | ReturnType<typeof refused>>()
    const onOk = vi.fn()
    act(() => { result.current.run(() => first.promise as never, onOk) })
    const second = vi.fn(() => Promise.resolve(ok(1)))
    act(() => { result.current.run(second, onOk) })
    expect(second).not.toHaveBeenCalled()
    expect(result.current.busy).toBe(true)
    await act(async () => { first.resolve(refused('stale-approval')); await Promise.resolve() })
    expect(result.current.failure).toBe('error.stale')
    await act(async () => { result.current.run(() => Promise.resolve(ok(2)), onOk); await Promise.resolve() })
    expect(onOk).toHaveBeenCalledWith(2)
    expect(result.current.failure).toBeUndefined()
  })

  it('turns a rejected call into the transport failure and stays silent after unmount', async () => {
    const { result, unmount } = renderHook(() => useAction())
    await act(async () => { result.current.run(() => Promise.reject(new Error('down')), vi.fn()); await Promise.resolve() })
    expect(result.current.failure).toBe('error.transport')
    const slow = pending<never>()
    const onOk = vi.fn()
    act(() => { result.current.run(() => slow.promise as never, onOk) })
    unmount()
    await act(async () => { slow.resolve(ok(1) as never); await Promise.resolve() })
    expect(onOk).not.toHaveBeenCalled()
    const { result: rejecting, unmount: leave } = renderHook(() => useAction())
    const late = pending<never>()
    act(() => { rejecting.current.run(() => late.promise as never, onOk) })
    leave()
    await act(async () => { late.resolve(Promise.reject(new Error('late')) as never); await Promise.resolve() })
    expect(rejecting.current.failure).toBeUndefined()
  })
})

describe('keyboard and long lists', () => {
  it('closes the requisition form and the decision view with Escape', async () => {
    await open(port())
    click(en['requisition.new'])
    fireEvent.keyDown(screen.getByRole('form', { name: en['form.title'] }), { key: 'a' })
    expect(screen.getByRole('form', { name: en['form.title'] })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('form', { name: en['form.title'] }), { key: 'Escape' })
    expect(screen.queryByRole('form', { name: en['form.title'] })).toBeNull()
    click(en['requisition.open'].replace('{role}', 'Data analyst'))
    const view = screen.getByRole('region', { name: en['requisition.decisionFor'].replace('{role}', 'Data analyst') })
    fireEvent.keyDown(view, { key: 'x' })
    expect(view.isConnected).toBe(true)
    fireEvent.keyDown(view, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: en['requisition.decisionFor'].replace('{role}', 'Data analyst') })).toBeNull()
  })

  it('cancels the offboarding wizard with Escape', async () => {
    await open(port())
    click(en['workforce.startOffboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    click(en['offboarding.start'])
    const form = await screen.findByRole('form', { name: en['offboarding.title'].replace('{name}', 'Analyst') })
    fireEvent.keyDown(form, { key: 'a' })
    expect(form.isConnected).toBe(true)
    fireEvent.keyDown(form, { key: 'Escape' })
    expect(screen.queryByRole('form', { name: en['offboarding.title'].replace('{name}', 'Analyst') })).toBeNull()
  })

  it('marks long lists, rejects an invalid threshold, and ships the style', async () => {
    render(<Workforce port={port()} t={t} longListThreshold={1} />)
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByRole('tabpanel').hasAttribute('data-long')).toBe(false)
    cleanup()
    render(<Workforce port={port({ requisitions: () => Promise.resolve(ok([requisition(), requisition({ id: 'req-2', role: 'Second' })])) })} t={t} longListThreshold={1} />)
    await screen.findByRole('heading', { level: 1 })
    expect(screen.getByRole('tabpanel').getAttribute('data-long')).toBe('true')
    cleanup()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(() => render(<Workforce port={port()} t={t} longListThreshold={0} />)).toThrow(/positive integer/)
    quiet.mockRestore()
    const sheet = readFileSync(resolve(import.meta.dirname, '../src/workforce/Workforce.module.css'), 'utf8')
    expect(sheet).toContain('content-visibility: auto')
  })
})

describe('Escape discards safely', () => {
  const formName = { name: en['form.title'] }

  it('asks for a second Escape before discarding a dirty form, and any other key withdraws the first', async () => {
    await open(port())
    click(en['requisition.new'])
    type(en['field.role'], 'Reviewer')
    const form = screen.getByRole('form', formName)
    fireEvent.keyDown(form, { key: 'Escape' })
    expect(screen.getByText(en['escape.confirm'])).toBeTruthy()
    fireEvent.keyDown(form, { key: 'a' })
    expect(screen.queryByText(en['escape.confirm'])).toBeNull()
    fireEvent.keyDown(form, { key: 'Escape' })
    fireEvent.keyDown(form, { key: 'Escape' })
    expect(screen.queryByRole('form', formName)).toBeNull()
  })

  it('ignores Escape that is composing, already handled, from a select, or while a request is in flight', async () => {
    const hold = pending<ReturnType<typeof ok<ReturnType<typeof requisition>>>>()
    const scripted = port()
    scripted.createRequisition.mockImplementation(() => hold.promise)
    await open(scripted)
    click(en['requisition.new'])
    type(en['field.role'], 'Reviewer')
    type(en['field.purpose'], 'Review')
    type(en['field.justification'], 'Overloaded')
    const form = screen.getByRole('form', formName)
    fireEvent.keyDown(form, { key: 'Escape', isComposing: true })
    fireEvent.keyDown(screen.getAllByRole('combobox')[0]!, { key: 'Escape' })
    expect(screen.queryByText(en['escape.confirm'])).toBeNull()
    click(en['form.submit'])
    fireEvent.keyDown(form, { key: 'Escape' })
    fireEvent.keyDown(form, { key: 'Escape' })
    expect(screen.getByRole('form', formName).isConnected).toBe(true)
    expect(screen.queryByText(en['escape.confirm'])).toBeNull()
    hold.resolve(ok(requisition()))
    await waitFor(() => { expect(screen.queryByRole('form', formName)).toBeNull() })
  })

  it('treats a clean form as nothing to discard and returns focus to the opener', async () => {
    await open(port())
    const opener = screen.getByRole('button', { name: en['requisition.new'] })
    opener.focus()
    click(en['requisition.new'])
    fireEvent.keyDown(screen.getByRole('form', formName), { key: 'Escape' })
    expect(screen.queryByRole('form', formName)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: en['requisition.new'] }))
  })

  it('does not move focus when the opener left the page before the form closed', async () => {
    await open(port())
    const detached = document.createElement('button')
    document.body.append(detached)
    detached.focus()
    click(en['requisition.new'])
    detached.remove()
    fireEvent.keyDown(screen.getByRole('form', formName), { key: 'Escape' })
    expect(screen.queryByRole('form', formName)).toBeNull()
    expect(document.activeElement).not.toBe(detached)
  })

  it('requires a second Escape on a decision view with a note and on a wizard with detail', async () => {
    await open(port())
    click(en['requisition.open'].replace('{role}', 'Data analyst'))
    const regionName = { name: en['requisition.decisionFor'].replace('{role}', 'Data analyst') }
    type(en['decision.note'], 'Because')
    fireEvent.keyDown(screen.getByRole('region', regionName), { key: 'Escape' })
    expect(screen.getByRole('region', regionName)).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('region', regionName), { key: 'Escape' })
    expect(screen.queryByRole('region', regionName)).toBeNull()
    cleanup()
    await open(port())
    click(en['workforce.startOffboarding'])
    click(en['resident.open'].replace('{name}', 'Analyst'))
    click(en['offboarding.start'])
    const wizardName = { name: en['offboarding.title'].replace('{name}', 'Analyst') }
    const wizard = await screen.findByRole('form', wizardName)
    click(en['offboarding.next'])
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'details' } })
    fireEvent.keyDown(wizard, { key: 'Escape' })
    expect(screen.getByRole('form', wizardName)).toBeTruthy()
    fireEvent.keyDown(wizard, { key: 'Escape' })
    expect(screen.queryByRole('form', wizardName)).toBeNull()
  })
})
