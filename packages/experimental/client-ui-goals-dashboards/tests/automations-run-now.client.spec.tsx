// @vitest-environment jsdom
/** Run now preview and confirmation when the page loses access or the sheet closes mid-request. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Automations } from '../src/automations/Automations.tsx'
import { en } from '../src/automations/locales.ts'
import { card, draft, list, ok, port } from './automations.support.client.ts'
import type { AutomationsPort } from '../src/automations/port.ts'
import type { RunNowView } from '../src/automations/types.ts'

afterEach(() => { cleanup() })

const t = makeTranslate(en)
const plain: RunNowView = { revision: 3, wouldRun: ['notify'], needsApproval: false, disabled: false }
const receipt = { id: 'run-1', outcome: 'succeeded', startedAt: 1, receipts: [] } as const

interface Deferred<T> { readonly promise: Promise<T>; resolve(value: T): void; reject(reason: Error): void }

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function control(name: string): HTMLInputElement | HTMLSelectElement {
  const node = screen.getAllByLabelText(name).find(item => item.tagName === 'INPUT' || item.tagName === 'SELECT')
  if (node === undefined) throw new Error(name)
  return node as HTMLInputElement | HTMLSelectElement
}

async function open(access: AbortController) {
  const scheduled = card({ draft: draft({ triggerKind: 'schedule', triggerFields: { mode: 'interval', everyMinutes: '30' } }) })
  const preview = deferred<Awaited<ReturnType<NonNullable<AutomationsPort['previewRunNow']>>>>()
  const run = deferred<Awaited<ReturnType<NonNullable<AutomationsPort['runNow']>>>>()
  const scripted = {
    ...port(() => Promise.resolve(ok(list({ rules: [scheduled] })))),
    previewRunNow: vi.fn<NonNullable<AutomationsPort['previewRunNow']>>(() => preview.promise),
    runNow: vi.fn<NonNullable<AutomationsPort['runNow']>>(() => run.promise),
  }
  render(<Automations port={scripted} t={t} accessSignal={access.signal} />)
  await screen.findByRole('heading', { level: 1, name: en.panel })
  fireEvent.change(control(en.chooseRule), { target: { value: 'rule-1' } })
  return { scripted, preview, run }
}

describe('Run now request lifecycle', () => {
  it.each(['resolve', 'reject'] as const)('drops a preview that settles after access ended (%s)', async (mode) => {
    const access = new AbortController()
    const { preview } = await open(access)
    fireEvent.click(screen.getByRole('button', { name: en.runNow }))
    access.abort()
    await act(async () => {
      if (mode === 'resolve') preview.resolve(ok(plain))
      else preview.reject(new Error('down'))
      await preview.promise.catch(() => undefined)
    })
    expect(screen.queryByText(en['runNow.body'].replace('{count}', '1'))).toBeNull()
    expect(screen.queryByText(en['error.generic'])).toBeNull()
  })

  it.each(['resolve', 'reject'] as const)('drops a run that settles after access ended (%s)', async (mode) => {
    const access = new AbortController()
    const { preview, run } = await open(access)
    fireEvent.click(screen.getByRole('button', { name: en.runNow }))
    await act(async () => { preview.resolve(ok(plain)); await preview.promise })
    expect(screen.queryByText(en['runNow.approval'])).toBeNull()
    expect(screen.queryByText(en['runNow.disabled'])).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: en['runNow.confirm'] }))
    access.abort()
    await act(async () => {
      if (mode === 'resolve') run.resolve(ok(receipt))
      else run.reject(new Error('down'))
      await run.promise.catch(() => undefined)
    })
    expect(screen.queryByText(en['runNow.started'])).toBeNull()
    expect(screen.queryByText(en['error.generic'])).toBeNull()
  })

  it('keeps the confirmation open while the run is in flight', async () => {
    const access = new AbortController()
    const { preview, run } = await open(access)
    fireEvent.click(screen.getByRole('button', { name: en.runNow }))
    await act(async () => { preview.resolve(ok(plain)); await preview.promise })
    fireEvent.click(await screen.findByRole('button', { name: en['runNow.confirm'] }))
    fireEvent.click(screen.getByRole('button', { name: en['delete.cancel'] }))
    expect(screen.getByRole('button', { name: en['runNow.confirm'] })).toBeTruthy()
    await act(async () => { run.resolve(ok(receipt)); await run.promise })
    await waitFor(() => { expect(screen.queryByRole('button', { name: en['runNow.confirm'] })).toBeNull() })
  })
})
