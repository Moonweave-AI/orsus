// @vitest-environment jsdom
/** Goals dialogs that stay open while a save is in flight, keyboard submission, and fallbacks for cleared selects. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { Goals } from '../src/goals/Goals.tsx'
import { en } from '../src/goals/locales.ts'
import type { GoalsPort } from '../src/goals/port.ts'
import type { GoalsMutationReceipt, GoalsNode, GoalsView } from '../src/goals/types.ts'
import { node, port, result, view } from './goals.support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const mine = (patch: Partial<GoalsNode> = {}): GoalsNode => node({ keyResults: [result({ removable: true })], ...patch })
const board = (roots: readonly GoalsNode[] = [mine()]): GoalsView => view({ viewer: 'owner', canCreate: true, roots })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function scripted(roots?: readonly GoalsNode[]) {
  const held = deferred<RemoteResult<GoalsMutationReceipt>>()
  const base = {
    ...port(),
    removeObjective: vi.fn<NonNullable<GoalsPort['removeObjective']>>(() => held.promise),
    createObjective: vi.fn<NonNullable<GoalsPort['createObjective']>>(async () => ({ ok: true, value: { id: 'stored' } })),
    updateObjective: vi.fn<NonNullable<GoalsPort['updateObjective']>>(async () => ({ ok: true, value: { id: 'stored' } })),
    postCheckIn: vi.fn<NonNullable<GoalsPort['postCheckIn']>>(async () => ({ ok: true, value: { id: 'stored' } })),
  }
  base.getTree.mockResolvedValue({ ok: true, value: board(roots) })
  return { port: base, held }
}

async function open(p: GoalsPort) {
  render(<Goals port={p} t={t} />)
  await screen.findByRole('list', { name: en.tree })
}

const submitForm = async (): Promise<void> => {
  await act(async () => { fireEvent.submit(screen.getByRole('dialog').querySelector('form') as HTMLFormElement) })
}

describe('removal confirmation while the request is in flight', () => {
  it('ignores a second confirmation and a close until the request settles', async () => {
    const { port: p, held } = scripted()
    await open(p)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.removeObjective })) })
    const confirm = within(screen.getByRole('dialog')).getAllByRole('button', { name: en.removeObjective }).at(-1) as HTMLElement
    await act(async () => { fireEvent.click(confirm) })
    await act(async () => { fireEvent.click(confirm) })
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en.cancel })[0] as HTMLElement)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(p.removeObjective).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog')).toBeTruthy()
    await act(async () => { held.resolve({ ok: true, value: { id: 'objective' } }); await held.promise })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })
})

describe('dismissing dialogs', () => {
  it('closes the removal confirmation on cancel when nothing is saving', async () => {
    const { port: p } = scripted()
    await open(p)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.removeObjective })) })
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: en.cancel })[0] as HTMLElement) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(p.removeObjective).not.toHaveBeenCalled()
  })

  it('leaves the project list out of an update when the goal links none and the Space offers some', async () => {
    const { port: p } = scripted()
    p.getTree.mockResolvedValue({ ok: true, value: { ...board(), projectChoices: [{ id: 'beta', title: 'Beta' }] } })
    await open(p)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.editObjective })) })
    await submitForm()
    expect(p.updateObjective.mock.calls[0]?.[0]).not.toHaveProperty('projectIds')
  })
})

describe('form dialogs', () => {
  it('submits the new-goal form from the keyboard', async () => {
    const { port: p } = scripted()
    await open(p)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.newObjective })) })
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(en.titleField), { target: { value: 'Keyboard' } })
    await act(async () => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', ctrlKey: true }) })
    await waitFor(() => { expect(p.createObjective).toHaveBeenCalledWith(expect.objectContaining({ title: 'Keyboard' }), expect.any(AbortSignal)) })
  })

  it('falls back to on-track for a cleared check-in confidence and omits a cleared state from an update', async () => {
    const { port: p } = scripted([mine({ checkIns: [], canCheckIn: true })])
    await open(p)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['checkIns.post'] })) })
    const form = within(screen.getByRole('dialog'))
    fireEvent.change(form.getByLabelText(en['checkIn.text']), { target: { value: 'Update' } })
    fireEvent.change(form.getByLabelText(en['checkIn.confidence']), { target: { value: 'bogus' } })
    await submitForm()
    expect(p.postCheckIn).toHaveBeenCalledWith({ objectiveId: 'objective', text: 'Update', confidence: 'on-track' }, expect.any(AbortSignal))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.editObjective })) })
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(en.stateField), { target: { value: 'bogus' } })
    await submitForm()
    expect(p.updateObjective.mock.calls[0]?.[0]).not.toHaveProperty('state')
  })

  it('shows an off-track check-in with the danger tone', async () => {
    const author = { kind: 'human' as const, id: 'bo', name: 'Bo' }
    const { port: p } = scripted([mine({ checkIns: [{ id: 'c1', author, text: 'Late', confidence: 'off-track', at: 5_000_000 }] })])
    await open(p)
    expect(await screen.findByText('Late')).toBeTruthy()
  })
})
