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
