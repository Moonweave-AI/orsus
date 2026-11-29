// @vitest-environment jsdom
/** Schedule picker, overlap policy, Run now confirmation, and run receipts in the automation editor. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Automations } from '../src/automations/Automations.tsx'
import { en } from '../src/automations/locales.ts'
import { card, draft, fail, history, list, ok, port } from './automations.support.client.ts'
import type { AutomationsPort } from '../src/automations/port.ts'
import type { RunNowView } from '../src/automations/types.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(en)

function control(name: string): HTMLInputElement | HTMLSelectElement {
  const node = screen.getAllByLabelText(name).find(item => item.tagName === 'INPUT' || item.tagName === 'SELECT')
  if (node === undefined) throw new Error(name)
  return node as HTMLInputElement | HTMLSelectElement
}

const preview: RunNowView = { revision: 2, wouldRun: ['set-property', 'notify'], needsApproval: true, disabled: true }

function runnable() {
  const scheduled = card({ draft: draft({ triggerKind: 'schedule', triggerFields: { mode: 'interval', everyMinutes: '30' } }) })
  const scripted = {
    ...port(() => Promise.resolve(ok(list({ rules: [scheduled] })))),
    previewRunNow: vi.fn<NonNullable<AutomationsPort['previewRunNow']>>(() => Promise.resolve(ok(preview))),
    runNow: vi.fn<NonNullable<AutomationsPort['runNow']>>(() => Promise.resolve(ok({
      id: 'run-9', outcome: 'succeeded', startedAt: 1, receipts: [],
    }))),
  }
  return scripted
}

async function openRule(scripted: ReturnType<typeof runnable>) {
  render(<Automations port={scripted} t={t} />)
  await screen.findByRole('heading', { level: 1, name: en.panel })
  fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
}

describe('schedule picker and overlap', () => {
  it('switches timing mode, previews the next runs, and saves the overlap policy', async () => {
    const scripted = runnable()
    await openRule(scripted)
    expect(screen.getByText(en['schedule.next'])).toBeTruthy()
    expect(screen.getAllByRole('listitem').length).toBeGreaterThanOrEqual(3)
    fireEvent.change(control(en['field.scheduleMode']), { target: { value: 'cron' } })
    expect(screen.getByText(en['schedule.nextNone'])).toBeTruthy()
    fireEvent.change(control(en['field.cron']), { target: { value: '0 9 * * 1' } })
    expect(screen.queryByText(en['schedule.nextNone'])).toBeNull()
    fireEvent.change(control(en.overlap), { target: { value: 'skip' } })
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(scripted.save).toHaveBeenCalled() })
    expect(scripted.save.mock.calls[0]?.[0].draft).toMatchObject({
      overlap: 'skip', triggerFields: { mode: 'cron', cron: '0 9 * * 1' },
    })
  })
})

describe('Run now', () => {
  it('previews, confirms, runs, and reloads history', async () => {
    const scripted = runnable()
    await openRule(scripted)
    fireEvent.click(screen.getByRole('button', { name: en.runNow }))
    await screen.findByText(en['runNow.approval'])
    expect(screen.getByText(en['runNow.disabled'])).toBeTruthy()
    expect(scripted.previewRunNow.mock.calls[0]?.[0]).toEqual({ id: 'rule-1' })
    const loads = scripted.history.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: en['runNow.confirm'] }))
    await screen.findByText(en['runNow.started'])
    expect(scripted.runNow.mock.calls[0]?.[0]).toEqual({ id: 'rule-1', confirmedRevision: 2 })
    await waitFor(() => { expect(scripted.history.mock.calls.length).toBeGreaterThan(loads) })
    expect(screen.queryByText(en['runNow.approval'])).toBeNull()
  })

  it('reports a failed preview, a failed run, and a rejected call', async () => {
    const scripted = runnable()
    await openRule(scripted)
    scripted.previewRunNow.mockImplementationOnce(() => Promise.resolve(fail()))
    fireEvent.click(screen.getByRole('button', { name: en.runNow }))
    await screen.findByText(en['error.forbidden'])
    scripted.previewRunNow.mockImplementationOnce(() => Promise.reject(new Error('down')))
    fireEvent.click(screen.getByRole('button', { name: en.runNow }))
    await screen.findByText(en['error.generic'])
    fireEvent.click(screen.getByRole('button', { name: en.runNow }))
    await screen.findByText(en['runNow.approval'])
    scripted.runNow.mockImplementationOnce(() => Promise.resolve(fail('automationsPage/not-found')))
    fireEvent.click(screen.getByRole('button', { name: en['runNow.confirm'] }))
    await screen.findByText(en['error.notFound'])
    fireEvent.click(screen.getByRole('button', { name: en.runNow }))
    await screen.findByText(en['runNow.approval'])
    scripted.runNow.mockImplementationOnce(() => Promise.reject(new Error('down')))
    fireEvent.click(screen.getByRole('button', { name: en['runNow.confirm'] }))
    await screen.findByText(en['error.generic'])
  })

  it('closes the confirmation without running and hides the button when the commands are missing', async () => {
    const scripted = runnable()
    await openRule(scripted)
    fireEvent.click(screen.getByRole('button', { name: en.runNow }))
    await screen.findByText(en['runNow.approval'])
    fireEvent.click(screen.getByRole('button', { name: en['delete.cancel'] }))
    await waitFor(() => { expect(screen.queryByText(en['runNow.approval'])).toBeNull() })
    expect(scripted.runNow).not.toHaveBeenCalled()
    cleanup()
    const bare = port(() => Promise.resolve(ok(list({ rules: [card()] }))))
    render(<Automations port={bare} t={t} />)
    await screen.findByRole('heading', { level: 1, name: en.panel })
    fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
    expect(screen.queryByRole('button', { name: en.runNow })).toBeNull()
  })
})

describe('run receipts', () => {
  it('shows who started a run, how long each action took, and its session', async () => {
    const scripted = runnable()
    scripted.history.mockImplementation(() => Promise.resolve(ok(history({
      runs: [{
        id: 'run-1', outcome: 'cancelled', startedAt: 0, manualBy: 'user',
        receipts: [{ index: 0, kind: 'ask-resident', status: 'done', durationMs: 42, sessionId: 'sess-7' }],
      }],
    }))))
    await openRule(scripted)
    await screen.findByText(new RegExp(en['outcome.cancelled']))
    expect(screen.getByText(new RegExp(en['run.manual']))).toBeTruthy()
    expect(screen.getByText(/42 ms/)).toBeTruthy()
    expect(screen.getByText(/sess-7/)).toBeTruthy()
  })
})
