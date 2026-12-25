// @vitest-environment jsdom
/** The storage row reports usage and removes sessions only after a preview and a confirmation. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { StorageFailureError, StorageRow, type StoragePort } from '../src/client/StorageRow.tsx'
import { storagePort } from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: keyof typeof en, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replace(`{${name}}`, value), en[key])

function row(port: Partial<StoragePort> = {}) {
  const full: StoragePort = {
    usage: vi.fn(() => Promise.resolve({ sessions: 12, bytes: 2048 })),
    prune: vi.fn(() => Promise.resolve({ sessions: 3, bytes: 1024, removed: 0 })),
    ...port,
  }
  render(<StorageRow {...{ port: full, t } as never as ComponentProps<typeof StorageRow>} />)
  return full
}

it('shows the totals and offers a retry while they are unavailable', async () => {
  row()
  expect(await screen.findByText('12 sessions use 2.0KB on this device')).toBeTruthy()
  cleanup()
  row({ usage: () => Promise.reject(new Error('down')) })
  expect(await screen.findByText(en.storageUnavailable)).toBeTruthy()
  expect(screen.queryByRole('button', { name: en.storageManage })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.storageRetry }))
  expect(await screen.findByText(en.storageUnavailable)).toBeTruthy()
})

it('previews, confirms, removes, and refreshes the totals', async () => {
  const usage = vi.fn(() => Promise.resolve({ sessions: 12, bytes: 2048 }))
  const prune = vi.fn((request: { days: number; expected?: number }) => Promise.resolve(
    request.expected === undefined ? { sessions: 3, bytes: 1024, removed: 0 } : { sessions: 3, bytes: 1024, removed: 3 },
  ))
  row({ usage, prune })
  fireEvent.click(await screen.findByRole('button', { name: en.storageManage }))
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '30' } })
  fireEvent.click(screen.getByRole('button', { name: en.storagePreview }))
  expect(await screen.findByText('3 sessions (1.0KB) have been idle for 30 days. Nothing is removed until you confirm.')).toBeTruthy()
  expect(prune).toHaveBeenLastCalledWith({ days: 30 }, expect.any(AbortSignal))
  fireEvent.click(screen.getByRole('button', { name: 'Remove 3 sessions' }))
  fireEvent.click(screen.getByRole('button', { name: en.storageCancel }))
  expect(prune).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Remove 3 sessions' }))
  fireEvent.click(screen.getByRole('button', { name: en.storageConfirm }))
  expect(await screen.findByText('3 sessions removed')).toBeTruthy()
  expect(prune).toHaveBeenLastCalledWith({ days: 30, expected: 3 }, expect.any(AbortSignal))
  await waitFor(() => { expect(usage).toHaveBeenCalledTimes(2) })
})

it('says when nothing is idle, and rejects an invalid day count', async () => {
  row({ prune: () => Promise.resolve({ sessions: 0, bytes: 0, removed: 0 }) })
  fireEvent.click(await screen.findByRole('button', { name: en.storageManage }))
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en.storagePreview }).disabled).toBe(true)
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '7' } })
  fireEvent.click(screen.getByRole('button', { name: en.storagePreview }))
  expect(await screen.findByText('No stored session has been idle for 7 days.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
})

it('reports each failure reason and returns to a state that can retry', async () => {
  const failures = [
    ['changed', new StorageFailureError('changed'), en.storageChanged],
    ['ownerOnly', new StorageFailureError('ownerOnly'), en.storageOwnerOnly],
    ['failed', new Error('network'), en.storageFailed],
  ] as const
  const prune = vi.fn()
  row({ prune })
  fireEvent.click(await screen.findByRole('button', { name: en.storageManage }))
  for (const [, error, message] of failures) {
    prune.mockResolvedValueOnce({ sessions: 2, bytes: 10, removed: 0 }).mockRejectedValueOnce(error)
    fireEvent.click(screen.getByRole('button', { name: en.storagePreview }))
    fireEvent.click(await screen.findByRole('button', { name: /^Remove 2/ }))
    fireEvent.click(screen.getByRole('button', { name: en.storageConfirm }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(message) })
  }
})

it('closes the dialog', async () => {
  row()
  fireEvent.click(await screen.findByRole('button', { name: en.storageManage }))
  fireEvent.click(screen.getAllByRole('button', { name: en.storageClose })[0]!)
  await waitFor(() => { expect(screen.queryByRole('spinbutton')).toBeNull() })
})

it('maps Remote results to the storage port', async () => {
  const ok = <T,>(value: T) => Promise.resolve({ ok: true as const, value })
  const refuse = (reason: string) => Promise.resolve({ ok: false as const, error: { code: 'session/prune-refused', details: { reason } } })
  const remote = {
    storageUsage: vi.fn(() => ok({ sessions: 4, events: 9, bytes: 77 })),
    prune: vi.fn(),
  }
  const port = storagePort(remote as never)
  const signal = new AbortController().signal
  expect(await port.usage(signal)).toEqual({ sessions: 4, bytes: 77 })
  remote.prune.mockReturnValueOnce(ok({ dryRun: true, cutoff: 1, sessions: 2, bytes: 5, removed: 0 }))
  expect(await port.prune({ days: 5 }, signal)).toEqual({ sessions: 2, bytes: 5, removed: 0 })
  expect(remote.prune).toHaveBeenLastCalledWith({ olderThanDays: 5, dryRun: true }, signal)
  remote.prune.mockReturnValueOnce(ok({ dryRun: false, cutoff: 1, sessions: 2, bytes: 5, removed: 2 }))
  await port.prune({ days: 5, expected: 2 }, signal)
  expect(remote.prune).toHaveBeenLastCalledWith({ olderThanDays: 5, dryRun: false, expectedSessions: 2 }, signal)
  remote.prune.mockReturnValueOnce(refuse('owner-only'))
  await expect(port.prune({ days: 5, expected: 2 }, signal)).rejects.toMatchObject({ reason: 'ownerOnly' })
  remote.prune.mockReturnValueOnce(refuse('selection-changed'))
  await expect(port.prune({ days: 5, expected: 2 }, signal)).rejects.toMatchObject({ reason: 'changed' })
  remote.prune.mockReturnValueOnce(Promise.resolve({ ok: false, error: { code: 'gateway/internal', details: {} } }))
  await expect(port.prune({ days: 5 }, signal)).rejects.toMatchObject({ reason: 'failed' })
  remote.storageUsage.mockReturnValueOnce(Promise.resolve({ ok: false, error: { code: 'gateway/internal', details: {} } }) as never)
  await expect(port.usage(signal)).rejects.toMatchObject({ reason: 'failed' })
})

it('ignores answers that arrive after the row or the dialog went away', async () => {
  let finishUsage: (value: { sessions: number; bytes: number }) => void = () => {}
  let failUsage: (error: Error) => void = () => {}
  const usage = vi.fn()
    .mockReturnValueOnce(new Promise((resolve) => { finishUsage = resolve }))
    .mockReturnValueOnce(new Promise((_resolve, reject) => { failUsage = reject }))
  const first = render(<StorageRow {...{ port: { usage, prune: vi.fn() }, t } as never as ComponentProps<typeof StorageRow>} />)
  first.unmount()
  finishUsage({ sessions: 1, bytes: 1 })
  render(<StorageRow {...{ port: { usage, prune: vi.fn() }, t } as never as ComponentProps<typeof StorageRow>} />)
  cleanup()
  failUsage(new Error('late'))
  await Promise.resolve()
  expect(usage).toHaveBeenCalledTimes(2)

  let finish: (value: { sessions: number; bytes: number; removed: number }) => void = () => {}
  let fail: (error: Error) => void = () => {}
  const prune = vi.fn()
    .mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    .mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
  row({ prune })
  fireEvent.click(await screen.findByRole('button', { name: en.storageManage }))
  fireEvent.click(screen.getByRole('button', { name: en.storagePreview }))
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } })
  fireEvent.click(screen.getByRole('button', { name: en.storagePreview }))
  finish({ sessions: 9, bytes: 9, removed: 0 })
  await Promise.resolve()
  expect(screen.queryByText(/9 sessions/)).toBeNull()
  fireEvent.click(screen.getAllByRole('button', { name: en.storageClose })[0]!)
  fail(new Error('late'))
  await Promise.resolve()
  expect(screen.queryByRole('alert')).toBeNull()
})
