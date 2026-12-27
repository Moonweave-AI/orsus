// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { FeedAccountResult } from '@moonweaveai/orsus-feed-collector/types'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthorizationLink } from '../src/client/FeedAuthorizationLink.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('stops checking an authorization at its expiry', async () => {
  vi.useFakeTimers()
  const finish = vi.fn(async (): Promise<FeedAccountResult<string>> => ({ ok: false, code: 'pending' }))
  const onFailure = vi.fn()
  const onConnected = vi.fn()
  render(<FeedAuthorizationLink t={makeTranslate(en)} url="https://social.example/authorize" expiresAt={new Date(Date.now() + 2500).toISOString()}
    finish={finish} onConnected={onConnected} onFailure={onFailure} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('link', { name: 'Open authorization page' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(finish).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(onFailure).toHaveBeenCalledWith('expired')
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(finish).toHaveBeenCalledTimes(1)
  expect(onConnected).not.toHaveBeenCalled()
})

it('ignores an in-flight result after closing authorization', async () => {
  vi.useFakeTimers()
  let resolve!: (result: FeedAccountResult<string>) => void
  const finish = vi.fn(() => new Promise<FeedAccountResult<string>>((callback) => { resolve = callback }))
  const onClose = vi.fn()
  const onConnected = vi.fn()
  render(<FeedAuthorizationLink t={makeTranslate(en)} url="https://social.example/authorize" expiresAt={new Date(Date.now() + 60_000).toISOString()}
    finish={finish} onConnected={onConnected} onFailure={vi.fn()} onClose={onClose} />)
  fireEvent.click(screen.getByRole('link', { name: 'Open authorization page' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  fireEvent.click(screen.getByRole('button', { name: 'Close authorization' }))
  await act(async () => { resolve({ ok: true, value: 'account' }) })
  expect(onClose).toHaveBeenCalledOnce()
  expect(onConnected).not.toHaveBeenCalled()
  expect(finish).toHaveBeenCalledTimes(1)
})

it('renders a dismissible error bar when the authorization link uses an unsafe protocol', () => {
  render(<FeedAuthorizationLink t={makeTranslate(en)} url="javascript:alert(1)" expiresAt={new Date(Date.now() + 60_000).toISOString()}
    finish={vi.fn()} onConnected={vi.fn()} onFailure={vi.fn()} onClose={vi.fn()} />)
  const alert = screen.getByRole('alert')
  expect(alert.textContent).toBe(en.accountProtocol)
  fireEvent.click(alert.querySelector('button')!)
  expect(screen.queryByRole('alert')).toBeNull()
})
