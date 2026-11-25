// @vitest-environment jsdom
/** Organization chart: circle picker, one filled surface, member rows, profile entry, empty copy, and failures. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { OrgChart } from '../src/chart/OrgChart.tsx'
import { en, zh } from '../src/chart/locales.ts'
import { formatTime } from '../src/chart/model.ts'
import {
  GENERATED_AT, circle, internal, member, ok, port, renderSlot, renderSlotSpy, unauthenticated, view,
} from './support.client.ts'

function showProfile(_name: string, props: object): ReactNode {
  const goBack = 'goBack' in props ? props.goBack : undefined
  return <><p>resident profile</p><button type="button" onClick={() => { if (typeof goBack === 'function') goBack() }}>{en['page.back']}</button></>
}
renderSlotSpy.mockImplementation(showProfile)

afterEach(() => {
  cleanup()
  renderSlotSpy.mockReset()
  renderSlotSpy.mockImplementation(showProfile)
})

type Port = ReturnType<typeof port>

async function open(scripted: Port, locale: typeof en | typeof zh = en) {
  const rendered = render(<OrgChart port={scripted} t={makeTranslate(locale)} renderSlot={renderSlot} />)
  await screen.findByRole('heading', { level: 1 })
  return rendered
}

const openCircle = (name = 'Product engineering') => {
  fireEvent.click(screen.getByRole('button', { name: en['circle.select'].replace('{name}', name) }))
}
const details = () => screen.getByRole('dialog')

describe('member access', () => {
  it('does not read the chart when the member access signal is already aborted', () => {
    const scripted = port()
    const controller = new AbortController()
    controller.abort()
    render(<OrgChart port={scripted} t={makeTranslate(en)} renderSlot={renderSlot} accessSignal={controller.signal} />)
    expect(scripted.getChart).not.toHaveBeenCalled()
  })
})

describe('reading', () => {
  it('shows the page title, the selected circle, and member rows', async () => {
    const scripted = port()
    await open(scripted)
    expect(scripted.getChart).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(en['panel'])
    expect(screen.queryByRole('dialog')).toBeNull()
    openCircle()
    expect(within(details()).getByRole('heading', { name: 'Product engineering' })).toBeTruthy()
    expect(screen.getAllByText('Ship the product').length).toBeGreaterThan(0)
    expect(within(details()).getByText('product')).toBeTruthy()
    expect(within(details()).getByText('engineering')).toBeTruthy()
    expect(screen.getByText(en['circle.roles'].replace('{names}', 'Data analyst'))).toBeTruthy()
    expect(within(details()).getByRole('button', { name: en['member.openProfile'].replace('{name}', 'Analyst') })).toBeTruthy()
    expect(screen.getByText(en['member.coordinator'])).toBeTruthy()
    expect(screen.getAllByText(en['heartbeat.idle']).length).toBeGreaterThan(0)
    expect(screen.getAllByText(en['autonomy.level'].replace('{level}', '3')).length).toBeGreaterThan(0)
    expect(screen.getByText(formatTime(GENERATED_AT - 60_000, GENERATED_AT))).toBeTruthy()
    expect(screen.getByRole('button', { name: en['page.refresh'] }).textContent).toBe('')
  })

  it('lists every circle as a picker row and fills only the selected circle', async () => {
    const other = circle({
      id: 'circ-2',
      name: 'Knowledge',
      purpose: 'Keep the library',
      domains: ['ops'],
      parentId: circle().id,
      parentName: 'Product engineering',
      roles: [{ id: 'role-lib', name: 'Librarian', purpose: 'Index', filled: true }],
      members: [member({ id: 'res-2', name: 'Librarian', role: 'Librarian', roleId: 'role-lib', coordinator: false, heartbeat: 'running' })],
      heartbeat: 'running',
      autonomyLevel: 2,
    })
    await open(port({ getChart: () => Promise.resolve(ok(view({ circles: [circle(), other] }))) }))
    const root = screen.getByRole('button', { name: en['circle.select'].replace('{name}', 'Product engineering') })
    const child = screen.getByRole('button', { name: en['circle.select'].replace('{name}', 'Knowledge') })
    expect(root.getAttribute('aria-current')).toBe('true')
    expect(root.closest('li')?.contains(child)).toBe(true)
    openCircle()
    expect(within(details()).getByRole('heading', { name: 'Product engineering' })).toBeTruthy()
    expect(within(details()).getByRole('button', { name: en['member.openProfile'].replace('{name}', 'Analyst') })).toBeTruthy()
    expect(within(details()).queryByText('Librarian')).toBeNull()
    expect(document.querySelectorAll('[class*="focus"]').length).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: en['circle.select'].replace('{name}', 'Knowledge') }))
    expect(screen.getByRole('heading', { name: 'Knowledge' })).toBeTruthy()
    expect(screen.getByText(en['circle.parent'].replace('{name}', 'Product engineering'))).toBeTruthy()
    expect(screen.getAllByText('Librarian').length).toBeGreaterThan(0)
    expect(within(details()).queryByText('Analyst')).toBeNull()
  })

  it('opens recruitment from an unfilled role and keeps the action out of filled roles', async () => {
    const openRequisitions = vi.fn()
    const vacancy = { id: 'role-empty', name: 'Librarian', purpose: 'Index', filled: false }
    const scripted = {
      ...port({ getChart: () => Promise.resolve(ok(view({ circles: [circle({ roles: [...circle().roles, vacancy] })] }))) }),
      assign: vi.fn(() => Promise.resolve(internal())),
      listAssignmentCandidates: vi.fn(() => Promise.resolve(ok([]))),
    }
    render(<OrgChart port={scripted} t={makeTranslate(en)} renderSlot={renderSlot} openRequisitions={openRequisitions} />)
    fireEvent.click(await screen.findByRole('button', { name: /Librarian/ }))
    const decision = within(within(details()).getByRole('group', { name: en['role.vacant'] }))
    expect(decision.getByText(en['role.vacancyHint'])).toBeTruthy()
    expect(decision.getByRole('button', { name: en['role.action.assign'] })).toBeTruthy()
    fireEvent.click(decision.getByRole('button', { name: en['role.requisitions'] }))
    expect(openRequisitions).toHaveBeenCalledOnce()
    expect(openRequisitions).toHaveBeenCalledWith(expect.objectContaining({ name: 'Librarian', purpose: 'Index' }))
    fireEvent.click(screen.getByRole('button', { name: /Data analyst.*Analyst/ }))
    expect(screen.queryByRole('button', { name: en['role.requisitions'] })).toBeNull()
  })

  it('falls back to the first circle when the selected circle disappears on refresh', async () => {
    const other = circle({
      id: 'circ-2',
      name: 'Knowledge',
      purpose: 'Keep the library',
      domains: ['ops'],
      roles: [{ id: 'role-lib', name: 'Librarian', purpose: 'Index', filled: true }],
      members: [member({ id: 'res-2', name: 'Librarian', role: 'Librarian', roleId: 'role-lib', coordinator: false, heartbeat: 'running' })],
      heartbeat: 'running',
      autonomyLevel: 2,
    })
    let attempts = 0
    const scripted = port({
      getChart: () => Promise.resolve(ok(view({ circles: attempts++ === 0 ? [circle(), other] : [circle()] }))),
    })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['circle.select'].replace('{name}', 'Knowledge') }))
    expect(screen.getByRole('heading', { name: 'Knowledge' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Product engineering' })).toBeTruthy()
    })
    expect(screen.getAllByText('Analyst').length).toBeGreaterThan(0)
  })

  it('uses one empty sentence when there are no circles, and a member empty sentence inside a circle', async () => {
    await open(port({ getChart: () => Promise.resolve(ok({ generatedAt: GENERATED_AT, circles: [] })) }))
    expect(screen.getByText(en['page.empty'])).toBeTruthy()
    cleanup()
    await open(port({ getChart: () => Promise.resolve(ok(view({ circles: [circle({ members: [] })] }))) }))
    openCircle()
    expect(screen.getByText(en['circle.membersEmpty'])).toBeTruthy()
  })

  it('renders the title in Chinese', async () => {
    await open(port(), zh)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(zh['panel'])
  })
})

describe('members', () => {
  const states = [
    ['running', member({ heartbeat: 'running' })],
    ['idle', member({ heartbeat: 'idle' })],
    ['warning', member({ heartbeat: 'warning', warning: 'paused' })],
  ] as const

  it.each(states)('shows the %s heartbeat state', async (state, row) => {
    const chart = view({ circles: [circle({ members: [row], heartbeat: row.heartbeat })] })
    await open(port({ getChart: () => Promise.resolve(ok(chart)) }))
    openCircle()
    const mark = details().querySelector(`[data-heartbeat="${state}"]`)
    expect(mark).not.toBeNull()
    if (state === 'running') {
      expect(mark?.querySelector('svg')).toBeNull()
      expect(mark?.querySelector('[data-state="done"]')).not.toBeNull()
    }
    if (row.warning === undefined) expect(screen.getAllByText(en[`heartbeat.${state}`]).length).toBeGreaterThan(0)
    else expect(screen.getByText(en['warning.paused'])).toBeTruthy()
  })

  it('opens a resident profile and returns with the back control', async () => {
    await open(port())
    openCircle()
    fireEvent.click(screen.getByRole('button', { name: en['member.openProfile'].replace('{name}', 'Analyst') }))
    expect(renderSlotSpy).toHaveBeenCalledWith('resident.profile', expect.objectContaining({ residentId: 'res-1', goBack: expect.any(Function) }), expect.objectContaining({ fallback: expect.anything() }))
    expect(screen.getByText('resident profile')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['page.back'] }))
    openCircle()
    expect(screen.getAllByText('Analyst').length).toBeGreaterThan(0)
  })

  it('shows a circle-level needs-attention heartbeat when no member carries a warning', async () => {
    await open(port({ getChart: () => Promise.resolve(ok(view({
      circles: [circle({ heartbeat: 'warning', members: [member({ heartbeat: 'idle' })] })],
    }))) }))
    openCircle()
    expect(screen.getAllByText(en['heartbeat.warning']).length).toBeGreaterThan(0)
  })

  it('shows budget warnings on member rows', async () => {
    await open(port({ getChart: () => Promise.resolve(ok(view({
      circles: [circle({
        members: [
          member({ id: 'over', warning: 'budget-exceeded', heartbeat: 'warning' }),
          member({ id: 'near', roleId: 'role-near', warning: 'budget-near', heartbeat: 'warning' }),
        ],
        heartbeat: 'warning',
      })],
    }))) }))
    openCircle()
    expect(screen.getByText(en['warning.budget-exceeded'])).toBeTruthy()
    expect(screen.getByText(en['warning.budget-near'])).toBeTruthy()
  })

  it('omits domains, roles, and autonomy when a circle has none', async () => {
    await open(port({ getChart: () => Promise.resolve(ok(view({
      circles: [circle({ domains: [], roles: [], members: [member({ autonomyLevel: undefined })], autonomyLevel: undefined })],
    }))) }))
    openCircle()
    expect(screen.queryByText(en['circle.roles'].replace('{names}', 'Data analyst'))).toBeNull()
    expect(screen.queryByText('product · engineering')).toBeNull()
    expect(screen.queryByText(en['autonomy.level'].replace('{level}', '3'))).toBeNull()
  })

  it('lists a human member without a profile control and uses the role when the name is empty', async () => {
    await open(port({ getChart: () => Promise.resolve(ok(view({
      circles: [circle({
        members: [
          member({ kind: 'human', id: 'p1', name: '', role: 'Owner', roleId: 'role-owner', coordinator: false, heartbeat: undefined, autonomyLevel: undefined, lastActivityAt: undefined }),
        ],
      })],
    }))) }))
    openCircle()
    expect(screen.getAllByText('Owner').length).toBeGreaterThan(0)
    expect(screen.getByText(en['member.human'])).toBeTruthy()
    expect(within(details()).queryByRole('button', { name: /Open / })).toBeNull()
  })
})

describe('assignment dialogs', () => {
  it.each(['assign', 'handoff'] as const)('centers %s, preserves the role, and returns focus after closing', async (operation) => {
    const role = { id: 'role-assignment', name: 'Release steward', purpose: 'Review releases', filled: operation === 'handoff' }
    const priorHolder = member({ roleId: role.id })
    const replacement = member({ kind: 'human', id: 'new-holder', name: 'Morgan', roleId: role.id })
    let saved = false
    const submit = vi.fn(() => {
      saved = true
      return Promise.resolve(ok({ roleId: role.id, memberId: replacement.id, memberKind: 'human' as const, since: 1 }))
    })
    const scripted = {
      ...port({ getChart: () => Promise.resolve(ok(view({ circles: [circle({
        roles: [{ ...role, filled: saved || role.filled }],
        members: saved ? [replacement] : role.filled ? [priorHolder] : [],
      })] }))) }),
      listAssignmentCandidates: vi.fn(() => Promise.resolve(ok([
        { kind: 'human' as const, id: replacement.id, name: replacement.name },
      ]))),
      ...(operation === 'assign' ? { assign: submit } : { handoffAssignment: submit }),
    }
    await act(async () => { render(<OrgChart port={scripted} t={makeTranslate(en)} renderSlot={renderSlot} />) })
    fireEvent.click(screen.getByRole('button', { name: /Release steward/ }))
    const roleDetail = screen.getByRole('dialog', { name: role.name })
    const action = en[`role.action.${operation}`]
    const trigger = within(roleDetail).getByRole('button', { name: action })
    trigger.focus()
    await act(async () => { fireEvent.click(trigger) })
    const firstDialog = screen.getByRole('dialog', { name: action })
    expect(firstDialog.closest('[data-placement]')?.getAttribute('data-placement')).toBe('center')
    expect(within(firstDialog).getByText(role.name)).toBeTruthy()
    expect(roleDetail.closest('[data-placement]')?.getAttribute('data-placement')).toBe('end')
    const cancel = within(firstDialog).getAllByRole('button', { name: en['circle.cancel'] }).at(-1)
    expect(cancel).toBeDefined()
    if (cancel !== undefined) fireEvent.click(cancel)
    expect(document.activeElement).toBe(trigger)
    expect(submit).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(trigger) })
    const nextDialog = within(screen.getByRole('dialog', { name: action }))
    expect(nextDialog.getByRole('option', { name: replacement.name })).toBeTruthy()
    const confirm = nextDialog.getByRole('button', { name: action })
    expect(confirm).toHaveProperty('disabled', true)
    fireEvent.change(nextDialog.getByRole('combobox'), { target: { value: `human:${replacement.id}` } })
    await act(async () => { fireEvent.click(confirm) })
    expect(within(roleDetail).getByText(replacement.name)).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: action })).toBeNull()
    expect(roleDetail.contains(document.activeElement)).toBe(true)
    const target = { id: replacement.id, kind: 'human' }
    const request = operation === 'assign' ? { roleId: role.id, member: target } : { roleId: role.id, to: target }
    expect(submit).toHaveBeenCalledWith(request, expect.any(AbortSignal))
  })

  it('keeps approval disabled when the current holder is the only candidate', async () => {
    const holder = member()
    const submit = vi.fn(() => Promise.resolve(internal()))
    const scripted = {
      ...port(), handoffAssignment: submit,
      listAssignmentCandidates: () => Promise.resolve(ok([{ id: holder.id, kind: holder.kind, name: holder.name }])),
    }
    await act(async () => { render(<OrgChart port={scripted} t={makeTranslate(en)} renderSlot={renderSlot} />) })
    fireEvent.click(screen.getByRole('button', { name: /Data analyst.*Analyst/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['role.action.handoff'] })) })
    const picker = within(screen.getByRole('dialog', { name: en['role.action.handoff'] }))
    expect(picker.getByText(en['role.noCandidates'])).toBeTruthy()
    expect(picker.getByRole('button', { name: en['role.action.handoff'] })).toHaveProperty('disabled', true)
    expect(submit).not.toHaveBeenCalled()
  })
})

describe('loading and failure', () => {
  it('centers a signed-out failure in the same stage as the first load', async () => {
    const pending = Promise.withResolvers<never>()
    const loading = render(<OrgChart port={port({ getChart: () => pending.promise })} t={makeTranslate(en)} renderSlot={renderSlot} />)
    const stage = loading.getByRole('status').className
    loading.unmount()
    render(<OrgChart port={port({ getChart: () => Promise.resolve(unauthenticated()) })} t={makeTranslate(en)} renderSlot={renderSlot} />)
    const alert = await screen.findByRole('alert')
    expect(alert.parentElement?.parentElement?.className).toBe(stage)
  })

  it('centers a spinner and no loading sentence', () => {
    const pending = Promise.withResolvers<never>()
    render(<OrgChart port={port({ getChart: () => pending.promise })} t={makeTranslate(en)} renderSlot={renderSlot} />)
    const status = screen.getByRole('status')
    expect(status.getAttribute('aria-label')).toBe(en['page.loading'])
    expect(status.textContent).toBe('')
  })

  it('disables retry while a failed first load is in flight', async () => {
    const second = Promise.withResolvers<ReturnType<typeof ok<ReturnType<typeof view>>>>()
    let attempts = 0
    const scripted = port({ getChart: () => {
      attempts += 1
      return attempts === 1 ? Promise.resolve(unauthenticated()) : second.promise
    } })
    render(<OrgChart port={scripted} t={makeTranslate(en)} renderSlot={renderSlot} />)
    fireEvent.click(await screen.findByRole('button', { name: en['page.retry'] }))
    expect((screen.getByRole('button', { name: en['page.retry'] }) as HTMLButtonElement).disabled).toBe(true)
    second.resolve(ok(view()))
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(en['panel'])
  })

  it.each([
    ['unauthenticated', unauthenticated, en['error.unauthenticated']],
    ['internal', internal, en['error.generic']],
  ])('keeps the column for a %s failure and retries', async (_name, failure, message) => {
    let attempts = 0
    const scripted = port({ getChart: () => Promise.resolve(attempts++ === 0 ? failure() : ok(view())) })
    render(<OrgChart port={scripted} t={makeTranslate(en)} renderSlot={renderSlot} />)
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(screen.getByRole('article')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(en['panel'])
    expect(scripted.getChart).toHaveBeenCalledTimes(2)
  })

  it('keeps the loaded column when a refresh fails, then retries', async () => {
    let attempts = 0
    const scripted = port({ getChart: () => Promise.resolve(attempts++ === 1 ? internal() : ok(view())) })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(screen.getAllByText('Analyst').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(scripted.getChart).toHaveBeenCalledTimes(3)
  })

  it('keeps the loaded column when a refresh rejects', async () => {
    let attempts = 0
    const scripted = port({ getChart: () => attempts++ === 0 ? Promise.resolve(ok(view())) : Promise.reject(new Error('down')) })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.transport'])
    expect(screen.getAllByText('Analyst').length).toBeGreaterThan(0)
  })

  it('reports a rejected first read as an unreachable local service', async () => {
    render(<OrgChart port={port({ getChart: () => Promise.reject(new Error('down')) })} t={makeTranslate(en)} renderSlot={renderSlot} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.transport'])
  })

  it('reloads on Refresh, keeps the rows, and cancels the previous read', async () => {
    const second = Promise.withResolvers<ReturnType<typeof ok<ReturnType<typeof view>>>>()
    let attempts = 0
    const scripted = port({ getChart: () => {
      attempts += 1
      return attempts === 1 ? Promise.resolve(ok(view())) : second.promise
    } })
    await open(scripted)
    const first = scripted.getChart.mock.calls[0]?.[0]
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    await waitFor(() => { expect(scripted.getChart).toHaveBeenCalledTimes(2) })
    expect(first?.aborted).toBe(true)
    expect((screen.getByRole('button', { name: en['page.refresh'] }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getAllByText('Analyst').length).toBeGreaterThan(0)
    second.resolve(ok(view()))
    await waitFor(() => { expect((screen.getByRole('button', { name: en['page.refresh'] }) as HTMLButtonElement).disabled).toBe(false) })
  })

  it('ignores an answer that arrives after the page unmounts', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof ok<ReturnType<typeof view>>>>()
    const scripted = port({ getChart: () => pending.promise })
    const { unmount } = render(<OrgChart port={scripted} t={makeTranslate(en)} renderSlot={renderSlot} />)
    unmount()
    pending.resolve(ok(view()))
    await pending.promise
    expect(scripted.getChart.mock.calls[0]?.[0]?.aborted).toBe(true)
  })

  it('ignores a rejection after the page unmounts', async () => {
    const pending = Promise.withResolvers<never>()
    const { unmount } = render(<OrgChart port={port({ getChart: () => pending.promise })} t={makeTranslate(en)} renderSlot={renderSlot} />)
    unmount()
    pending.reject(new Error('aborted'))
    await expect(pending.promise).rejects.toThrow('aborted')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('column stylesheet', () => {
  const stylesheet = readFileSync(resolve(import.meta.dirname, '../src/chart/OrgChart.module.css'), 'utf8')

  it('uses a compact app header, one divider at the detail pane, and token-based controls', () => {
    const block = (name: string) => new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? ''
    expect(stylesheet).toMatch(/\.row,\s*button\.row\s*\{[^}]*min-height: 56px/)
    expect(stylesheet).toMatch(/\.row,\s*button\.row\s*\{[^}]*padding: 10px 12px/)
    expect(stylesheet).toMatch(/\.row,\s*button\.row\s*\{[^}]*border: 0/)
    expect(stylesheet).toMatch(/\.row,\s*button\.row\s*\{[^}]*border-radius: var\(--dsw-radius-md\)/)
    const focus = block('focus')
    expect(focus).toContain('padding: 16px 32px 16px 16px')
    expect(focus).not.toMatch(/background:|box-shadow:/)
    expect(focus).toContain('border: 0')
    const column = block('column')
    expect(column).toContain('width: min(1200px, 100%)')
    expect(column).toContain('padding-inline: 32px')
    expect(stylesheet).not.toMatch(/repeat\(auto-fill/)
    expect(stylesheet).toContain('@media (hover: hover)')
    expect(stylesheet).toContain('.row:hover')
    expect(stylesheet).toContain('background: var(--dsw-alias-interactive-bg-hover)')
    expect(block('heading')).toContain('min-height: 48px')
    expect(stylesheet).toContain('var(--dsh-frame-leading-clearance, 0px)')
    expect(block('loading')).toContain('place-items: center')
    expect(block('iconButton')).toContain('width: 28px')
    expect(stylesheet).not.toMatch(/font-weight:\s*(?:[7-9]00|[1-9]\d{3})/)
    expect(stylesheet).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
  })
})

describe('keyboard and accessibility', () => {
  const second = () => circle({
    id: 'circ-2', name: 'Knowledge', purpose: 'Keep the library', domains: [], roles: [], members: [], heartbeat: 'running',
  })
  const third = () => circle({ id: 'circ-3', name: 'Support', purpose: 'Answer', domains: [], roles: [], members: [], heartbeat: 'idle' })

  async function openMany() {
    await open(port({ getChart: () => Promise.resolve(ok(view({ circles: [circle(), second(), third()] }))) }))
    return screen.getAllByRole('button').filter(node => node.hasAttribute('data-circle'))
  }

  it('labels the picker and the member list and keeps one tab stop in the picker', async () => {
    const buttons = await openMany()
    expect(screen.getByRole('list', { name: en['circle.list'] })).toBeTruthy()
    openCircle()
    expect(screen.getByRole('list', { name: en['circle.members'].replace('{name}', 'Product engineering') })).toBeTruthy()
    expect(buttons.map(node => node.tabIndex)).toEqual([0, -1, -1])
  })

  it('moves keyboard focus among circles without opening their detail sheet', async () => {
    const buttons = await openMany()
    const picker = screen.getByRole('list', { name: en['circle.list'] })
    fireEvent.keyDown(picker, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(buttons[1])
    fireEvent.keyDown(picker, { key: 'End' })
    expect(document.activeElement).toBe(buttons[2])
    fireEvent.keyDown(picker, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(buttons[2])
    fireEvent.keyDown(picker, { key: 'Home' })
    expect(document.activeElement).toBe(buttons[0])
    fireEvent.keyDown(picker, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(buttons[0])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('pans and fits the chart from the focused canvas', async () => {
    await openMany()
    const canvas = screen.getByRole('group', { name: en['chart.canvas'] })
    const root = within(canvas).getByText(en['chart.root']).parentElement
    canvas.focus()
    fireEvent.keyDown(canvas, { key: 'ArrowRight' })
    expect(root?.style.getPropertyValue('--chart-pan')).toBe('-40px 0px')
    fireEvent.keyDown(canvas, { key: '+' })
    expect(within(canvas).getByText('85%')).toBeTruthy()
    fireEvent.keyDown(canvas, { key: '0' })
    expect(root?.style.getPropertyValue('--chart-pan')).toBe('0px 0px')
    expect(within(canvas).getByText('75%')).toBeTruthy()
  })

  it('ignores modified and unrelated keys in the picker', async () => {
    const buttons = await openMany()
    const picker = screen.getByRole('list', { name: en['circle.list'] })
    fireEvent.keyDown(picker, { key: 'ArrowDown', ctrlKey: true })
    fireEvent.keyDown(picker, { key: 'ArrowDown', metaKey: true })
    fireEvent.keyDown(picker, { key: 'ArrowDown', altKey: true })
    fireEvent.keyDown(picker, { key: 'a' })
    expect(buttons[0]?.tabIndex).toBe(0)
  })

  it('returns from a resident profile with Escape and ignores other keys there', async () => {
    await open(port())
    openCircle()
    fireEvent.click(screen.getByRole('button', { name: en['member.openProfile'].replace('{name}', 'Analyst') }))
    const article = screen.getByRole('article')
    fireEvent.keyDown(article, { key: 'Enter' })
    expect(screen.getByRole('button', { name: en['page.back'] })).toBeTruthy()
    fireEvent.keyDown(article, { key: 'Escape' })
    expect(screen.getByRole('heading', { name: en['panel'] })).toBeTruthy()
  })

  it('exposes the full circle name as a title for truncated rows', async () => {
    await openMany()
    expect(document.querySelector('[title="Knowledge"]')).not.toBeNull()
  })
})

describe('focus styling', () => {
  it('shows a visible focus ring on rows and icon buttons without horizontal overflow rules', () => {
    for (const file of ['chart/OrgChart.module.css', 'workforce/Workforce.module.css']) {
      const sheet = readFileSync(resolve(import.meta.dirname, '../src', file), 'utf8')
      expect(sheet).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/)
      expect(sheet).toContain('@media (max-width: 520px)')
    }
  })
})

describe('profile Escape handling', () => {
  async function openProfile(slot: () => ReactNode) {
    renderSlotSpy.mockImplementation((name, props) => <>{showProfile(name, props)}{slot()}</>)
    await open(port())
    openCircle()
    fireEvent.click(screen.getByRole('button', { name: en['member.openProfile'].replace('{name}', 'Analyst') }))
    return screen.getByRole('article')
  }
  const stillOpen = () => expect(screen.getByRole('button', { name: en['page.back'] })).toBeTruthy()

  it.each(['textarea', 'input', 'select'])('keeps the profile open when Escape comes from a %s', async (tag) => {
    await openProfile(() => createElement(tag, { 'data-testid': 'editor' }))
    fireEvent.keyDown(screen.getByTestId('editor'), { key: 'Escape' })
    stillOpen()
  })

  it('keeps the profile open when a child already handled Escape, or an input method is composing', async () => {
    const article = await openProfile(() => createElement('button', {
      'data-testid': 'child',
      onKeyDown: (event: { preventDefault: () => void }) => { event.preventDefault() },
    }))
    fireEvent.keyDown(screen.getByTestId('child'), { key: 'Escape' })
    stillOpen()
    fireEvent.keyDown(article, { key: 'Escape', isComposing: true })
    stillOpen()
    fireEvent.keyDown(article, { key: 'Escape' })
    expect(screen.getByRole('heading', { name: en['panel'] })).toBeTruthy()
  })
})

describe('showcase controls', () => {
  it('finds role holders, updates zoom, and opens the role detail', async () => {
    await open(port())
    fireEvent.click(screen.getByRole('button', { name: en['chart.zoomIn'] }))
    expect(screen.getByText('85%')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['chart.zoomReset'] }))
    expect(screen.getByText('75%')).toBeTruthy()
    const search = screen.getByRole('searchbox', { name: en['chart.search'] })
    fireEvent.change(search, { target: { value: 'absent name' } })
    expect(screen.getByText(en['chart.noResults'])).toBeTruthy()
    fireEvent.change(search, { target: { value: 'analyst' } })
    fireEvent.click(screen.getByRole('button', { name: 'View role Data analyst (Analyst)' }))
    expect(screen.getByRole('heading', { name: 'Data analyst' })).toBeTruthy()
    expect(screen.getByText('Read signals')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['chart.closeDetail'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'View role Data analyst (Analyst)' }))
    expect(screen.getByRole('heading', { name: 'Data analyst' })).toBeTruthy()
  })

  it('opens the role holder’s authorization matrix from the autonomy menu', async () => {
    await open(port())
    fireEvent.click(screen.getByRole('button', { name: 'View role Data analyst (Analyst)' }))
    fireEvent.click(within(details()).getByRole('button', { name: en['member.openAutonomy'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['member.viewAutonomy'] }))
    expect(renderSlotSpy).toHaveBeenCalledWith('resident.profile', expect.objectContaining({ initialTab: 'autonomy' }), expect.anything())
  })

  it('creates a circle in the active Space and opens the new circle', async () => {
    const createCircle = vi.fn(() => Promise.resolve(ok({ id: 'new-circle' })))
    const original = circle()
    let reads = 0
    const getChart = vi.fn(() => Promise.resolve(ok(view({
      circles: ++reads === 1 ? [original] : [original, circle({ id: 'new-circle', name: 'Support', parentId: original.id, roles: [], members: [] })],
    }))))
    render(<OrgChart port={{ getChart, createCircle }} t={makeTranslate(en)} renderSlot={renderSlot} />)
    fireEvent.click(await screen.findByRole('button', { name: en['circle.create'] }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByRole('textbox', { name: en['circle.name'] }), { target: { value: ' Support ' } })
    const purpose = within(dialog).getByRole('textbox', { name: en['circle.purpose'], description: en['circle.purposeHint'] })
    const domains = within(dialog).getByRole('textbox', { name: en['circle.domains'], description: en['circle.domainsHint'] })
    fireEvent.change(purpose, { target: { value: ' Assist ' } })
    fireEvent.change(domains, { target: { value: ' Support playbooks ' } })
    fireEvent.change(within(dialog).getByRole('combobox', { name: en['circle.parentField'] }), { target: { value: original.id } })
    fireEvent.click(within(dialog).getByRole('button', { name: en['circle.create'] }))
    await screen.findByRole('heading', { name: 'Support' })
    expect(createCircle).toHaveBeenCalledWith({
      name: 'Support', purpose: 'Assist', domains: ['Support playbooks'], parentId: original.id,
    }, expect.any(AbortSignal))
  })
})
