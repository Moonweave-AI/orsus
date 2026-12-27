// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { afterEach, expect, it, vi } from 'vitest'
import type { UnavailableSessionProps } from '../src/client/contract/slots.ts'
import { zh } from '../src/client/locales.ts'
import { UnavailableSession } from '../src/client/session-actions/UnavailableSession.tsx'

afterEach(cleanup)

it('explains the missing Session and starts a new one on request', () => {
  const startSession = vi.fn()
  const props = { t: makeTranslate(zh, commonZh), startSession } as Partial<UnavailableSessionProps> as UnavailableSessionProps
  render(<UnavailableSession {...props} />)
  expect(screen.getByText('此空间中找不到该会话')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '新建会话' }))
  expect(startSession).toHaveBeenCalledExactlyOnceWith()
})

it('says that a requested Session is being opened', () => {
  const props = { t: makeTranslate(zh, commonZh), opening: {} } as Partial<UnavailableSessionProps> as UnavailableSessionProps
  render(<UnavailableSession {...props} />)
  expect(screen.getByText('正在打开会话…')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

it.each([
  [undefined, '会话没有打开。请重试'],
  ['disk is full', 'disk is full。请重试'],
])('says why a requested Session did not open and offers to try again (%s)', (detail, body) => {
  const retry = vi.fn()
  const failure = { ...(detail === undefined ? {} : { detail }), retry }
  const props = { t: makeTranslate(zh, commonZh), opening: { failure } } as Partial<UnavailableSessionProps> as UnavailableSessionProps
  render(<UnavailableSession {...props} />)
  expect(screen.getByRole('alert').textContent).toContain(body)
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(retry).toHaveBeenCalledOnce()
})
