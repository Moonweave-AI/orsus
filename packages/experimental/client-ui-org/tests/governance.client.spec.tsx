// @vitest-environment jsdom
/** Dispatch and thread controls use the current circle projection. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CircleId, ThreadId } from '@moonweaveai/dsh-experimental-agent-bus'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import { Governance } from '../src/governance/Governance.tsx'
import { type GovernanceKey, en } from '../src/governance/locales.ts'
import type { GovernanceBoard } from '../src/governance/types.ts'
import { ok } from './support.client.ts'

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

afterEach(cleanup)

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
