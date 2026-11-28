// @vitest-environment jsdom
/** Dispatch and thread controls use the current circle projection. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CircleId, ThreadId } from '@moonweaveai/dsh-experimental-agent-bus'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import { Governance } from '../src/governance/Governance.tsx'
import { type GovernanceKey, en } from '../src/governance/locales.ts'
import type { DispatchGovernanceRequest, GovernanceBoard } from '../src/governance/types.ts'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import { ok, refuse } from './support.client.ts'

const circle = CircleId('operations')
const resident = ResidentId('operator')
const threadId = ThreadId('handoff-operations')
const t: TranslateNS<'org-governance'> = (key, params) => {
  const text = en[key as GovernanceKey] ?? key
  return text.replace(/\{(\w+)\}/g, (_, token: string) => {
    const value = params?.[token]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  })
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('scopes threads and dispatch targets to the selected circle and sends real request arguments', async () => {
  const data: GovernanceBoard = {
    circles: [{ id: circle, name: 'Operations', coordinatorId: resident }],
    targets: [
      { id: resident, name: 'Operator', circleIds: [circle], canDispatch: true },
      { id: ResidentId('analyst'), name: 'Analyst', circleIds: [], canDispatch: true },
    ],
    threads: [
      { id: threadId, state: 'open', circleIds: [circle], route: ['Operator'], canResume: false, tokens: 2 },
      { id: ThreadId('outside'), state: 'frozen', circleIds: [], route: ['Analyst'], canResume: true, tokens: 0 },
    ],
    alerts: [],
    watchdogAvailable: false,
  }
  const port = {
    getBoard: vi.fn(() => Promise.resolve(ok(data))),
    dispatch: vi.fn(() => Promise.resolve(ok({ threadId }))),
    setFrozen: vi.fn(() => Promise.resolve(ok({ threadId }))),
  }
  await act(async () => { render(<Governance port={port} t={t} />) })
  expect(screen.getByText('Analyst', { selector: 'option' })).toBeDefined()
  fireEvent.change(screen.getByLabelText('Circle'), { target: { value: circle } })
  expect(screen.queryByRole('button', { name: 'Resume thread' })).toBeNull()
  const recipient = screen.getByLabelText('Resident')
  expect(within(recipient).queryByText('Analyst')).toBeNull()
  expect(recipient).toHaveProperty('value', resident)
  fireEvent.change(screen.getByLabelText('Objective'), { target: { value: 'Review the queue' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Dispatch' })) })
  expect(screen.getByText('Objective delivered')).toBeDefined()
  expect(port.dispatch).toHaveBeenCalledExactlyOnceWith(
    { residentId: resident, objective: 'Review the queue', requestKey: expect.any(String) as string }, expect.any(AbortSignal),
  )
  expect(screen.getByRole('button', { name: 'Freeze thread' })).toHaveProperty('disabled', false)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Freeze thread' })) })
  expect(screen.getByText('Thread frozen')).toBeDefined()
  expect(port.setFrozen).toHaveBeenCalledExactlyOnceWith({ threadId, frozen: true }, expect.any(AbortSignal))
})

const analyst = ResidentId('analyst')
const board: GovernanceBoard = {
  circles: [{ id: circle, name: 'Operations' }, { id: CircleId('empty'), name: 'Empty' }],
  targets: [
    { id: resident, name: 'Operator', circleIds: [circle], canDispatch: true },
    { id: analyst, name: 'Analyst', circleIds: [], canDispatch: true },
  ],
  threads: [
    {
      id: threadId, state: 'frozen', circleIds: [circle], route: ['Operator'], canResume: true, tokens: 0, topic: 'Handover',
      activity: { from: 'Ada', to: 'Operator', act: 'handoff', hop: 2, maxHop: 7, delivery: 'pending' },
    },
    { id: ThreadId('spent'), state: 'frozen', circleIds: [circle], route: ['Operator'], canResume: false, tokens: 9 },
  ],
  alerts: [{ id: InboxItemId('alert'), residentId: resident, title: 'Queue stalled', body: 'Look now.' }],
  watchdogAvailable: true,
}

function mount(options: { board?: GovernanceBoard; circleId?: string; openNativeChat?: () => void } = {}) {
  const port = {
    getBoard: vi.fn<Parameters<typeof Governance>[0]['port']['getBoard']>(async () => ok(options.board ?? board)),
    dispatch: vi.fn<Parameters<typeof Governance>[0]['port']['dispatch']>(async () => ok({ threadId })),
    setFrozen: vi.fn<Parameters<typeof Governance>[0]['port']['setFrozen']>(async () => ok({ threadId })),
  }
  const show = () => render(<Governance port={port} t={t} circleId={options.circleId} openNativeChat={options.openNativeChat} />)
  return { port, show }
}

const click = async (name: string): Promise<void> => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}
const objective = (value: string): void => { fireEvent.change(screen.getByLabelText('Objective'), { target: { value } }) }
const submit = async (): Promise<void> => {
  await act(async () => { fireEvent.submit(screen.getByLabelText('Objective').closest('form')!) })
}
const denied = refuse(new RemoteError('org-governance/refused', 'no', { reason: 'forbidden' }))
const internal = refuse(new RemoteError('gateway/internal', 'boom', {}))

describe('board loading', () => {
  it('renders nothing when the Host has no governance method', async () => {
    const { port, show } = mount()
    port.getBoard.mockResolvedValue(refuse(new RemoteError('gateway/method-unavailable', 'no', {} as never)))
    const view = show()
    await act(async () => {})
    expect(view.container.textContent).toBe('')
  })

  it('keeps the last board through a transient failure and withdraws it once access is refused', async () => {
    const { port, show } = mount()
    await act(async () => { show() })
    port.getBoard.mockResolvedValueOnce(internal)
    await click('Refresh Agent Bus')
    expect(screen.getByRole('alert').textContent).toBe(en['error.load'])
    expect(screen.getByText('Handover')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Resume thread' })).toHaveProperty('disabled', true)
    port.getBoard.mockRejectedValueOnce(new Error('closed'))
    await click('Refresh Agent Bus')
    expect(screen.getByRole('alert').textContent).toBe(en['error.load'])
    port.getBoard.mockResolvedValueOnce(denied)
    await click('Refresh Agent Bus')
    expect(screen.queryByText('Handover')).toBeNull()
  })

  it.each(['resolve', 'reject'] as const)('ignores a board that settles by %s after unmount', async (settle) => {
    const { port, show } = mount()
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof port.getBoard>>>()
    port.getBoard.mockReturnValue(gate.promise)
    const view = show()
    expect(screen.getByRole('status', { name: 'Loading Agent Bus' })).toBeDefined()
    view.unmount()
    await act(async () => {
      if (settle === 'resolve') gate.resolve(ok(board))
      else gate.reject(new Error('closed'))
    })
    expect(port.getBoard.mock.calls[0]?.[0]?.aborted).toBe(true)
  })
})

describe('threads and alerts', () => {
  it('shows each thread route, activity, and budget state, and resumes a resumable one', async () => {
    const { port, show } = mount()
    await act(async () => { show() })
    expect(screen.getByText('Ada → Operator')).toBeDefined()
    expect(screen.getByText('Hop 2/7')).toBeDefined()
    expect(screen.getByText('Pending delivery')).toBeDefined()
    expect(screen.getByText('9 tokens')).toBeDefined()
    expect(screen.getByText('Token budget exhausted')).toBeDefined()
    expect(screen.getByText('2 frozen')).toBeDefined()
    await click('Resume thread')
    expect(port.setFrozen).toHaveBeenCalledExactlyOnceWith({ threadId, frozen: false }, expect.any(AbortSignal))
    expect(screen.getByText('Thread resumed')).toBeDefined()
  })

  it('lists the alerts of the scoped residents in a sheet', async () => {
    const { show } = mount()
    await act(async () => { show() })
    await click('Sentinel & governance (1)')
    expect(screen.getByText('Look now.')).toBeDefined()
    await click('Close')
    expect(screen.queryByText('Look now.')).toBeNull()
    fireEvent.change(screen.getByLabelText('Circle'), { target: { value: 'empty' } })
    expect(screen.getByText(en['panel.empty'])).toBeDefined()
    expect(screen.getByText(en['dispatch.empty'])).toBeDefined()
    await click('Sentinel & governance')
    expect(screen.getByText(en['alerts.empty'])).toBeDefined()
  })

  it('says when the watchdog is unavailable', async () => {
    const { show } = mount({ board: { ...board, alerts: [], watchdogAvailable: false } })
    await act(async () => { show() })
    await click('Sentinel & governance')
    expect(screen.getByText(en['alerts.unavailable'])).toBeDefined()
  })
})

describe('dispatch', () => {
  it('preselects the circle coordinator and offers native chat', async () => {
    const openNativeChat = vi.fn()
    const coordinated = { ...board, circles: [{ id: circle, name: 'Operations', coordinatorId: resident }] }
    const { show } = mount({ board: coordinated, circleId: circle, openNativeChat })
    await act(async () => { show() })
    expect(screen.getByLabelText('Resident')).toHaveProperty('value', resident)
    expect(screen.getByText('Circle coordinator · Operator', { selector: 'option' })).toBeDefined()
    await click('Open native chat')
    expect(openNativeChat).toHaveBeenCalledOnce()
  })

  it('reuses one retry key until the request changes, and explains each failure', async () => {
    const { port, show } = mount()
    await act(async () => { show() })
    await submit()
    expect(port.dispatch).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Resident'), { target: { value: analyst } })
    await submit()
    expect(port.dispatch).not.toHaveBeenCalled()
    objective('Review')
    port.dispatch.mockResolvedValueOnce(refuse(new RemoteError('org-governance/refused', 'no', { reason: 'delivery-failed' })))
    await submit()
    expect(screen.getByText(en['error.delivery-failed'])).toBeDefined()
    port.dispatch.mockResolvedValueOnce(internal)
    await submit()
    expect(screen.getByText(en['error.action'])).toBeDefined()
    port.dispatch.mockRejectedValueOnce(new Error('closed'))
    await submit()
    const keys = port.dispatch.mock.calls.map((call: readonly [DispatchGovernanceRequest, ...unknown[]]) => call[0].requestKey)
    expect(new Set(keys).size).toBe(1)
    expect(keys[0]).toMatch(/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/)
    objective('Review again')
    await submit()
    expect(port.dispatch.mock.calls.at(-1)?.[0]).toMatchObject({ residentId: analyst, objective: 'Review again' })
    expect(port.dispatch.mock.calls.at(-1)?.[0].requestKey).not.toBe(keys[0])
    expect(screen.getByLabelText('Objective')).toHaveProperty('value', '')
  })

  it('runs one command at a time and dismisses its notice when the toast ends', async () => {
    vi.useFakeTimers()
    const { port, show } = mount()
    await act(async () => { show() })
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof port.dispatch>>>()
    port.dispatch.mockReturnValueOnce(gate.promise)
    objective('Review')
    fireEvent.change(screen.getByLabelText('Resident'), { target: { value: analyst } })
    await submit()
    await submit()
    expect(port.dispatch).toHaveBeenCalledOnce()
    await act(async () => { gate.resolve(ok({ threadId })) })
    expect(screen.getByText('Objective delivered')).toBeDefined()
    await act(async () => { vi.advanceTimersByTime(10_000) })
    expect(screen.queryByText('Objective delivered')).toBeNull()
  })

  it.each(['resolve', 'reject'] as const)('aborts a pending command that settles by %s after unmount', async (settle) => {
    const { port, show } = mount()
    let view!: ReturnType<typeof show>
    await act(async () => { view = show() })
    const gate = Promise.withResolvers<Awaited<ReturnType<typeof port.setFrozen>>>()
    port.setFrozen.mockReturnValueOnce(gate.promise)
    await click('Resume thread')
    view.unmount()
    await act(async () => {
      if (settle === 'resolve') gate.resolve(ok({ threadId }))
      else gate.reject(new Error('closed'))
    })
    expect(port.setFrozen.mock.calls[0]?.[1]?.aborted).toBe(true)
    expect(port.getBoard).toHaveBeenCalledOnce()
  })
})
