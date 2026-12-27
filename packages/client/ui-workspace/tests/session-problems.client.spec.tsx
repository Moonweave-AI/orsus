// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionProblemActions, WorkspaceBrowserProps } from '../src/client/contract/slots.ts'
import { zh } from '../src/client/locales.ts'
import { SessionProblems } from '../src/client/rows/SessionProblems.tsx'

afterEach(cleanup)

const t = makeTranslate(zh, commonZh) as WorkspaceBrowserProps['t']
const path = '/data/sessions/p/s1/session.v4.jsonl'

function show(state: Partial<SessionListState>, over: Partial<SessionProblemActions> = {}) {
  const actions = { retry: vi.fn(async () => {}), canReveal: vi.fn(async () => true), reveal: vi.fn(async () => true), ...over }
  const list: SessionListState = { ids: [], byId: {}, phase: 'ready', projectionsBySession: {}, ...state }
  const useSessions = ((select: (value: SessionListState) => unknown) => select(list)) as WorkspaceBrowserProps['useSessions']
  render(<SessionProblems useSessions={useSessions} t={t} actions={actions} />)
  return actions
}

it('shows nothing while every Session was read', () => {
  show({})
  expect(screen.queryByRole('button')).toBeNull()
})

it('names each unreadable Session with its reason and file, and offers retry and reveal', async () => {
  const sessionId = SessionId('s1')
  const actions = show({
    problems: { count: 1, entries: [{ path, reason: 'damaged', sessionId }] },
    projectionsBySession: { [sessionId]: { values: { title: '周报' }, state: 'idle', error: null } } as never,
  })
  fireEvent.click(screen.getByRole('button', { name: '有 1 个会话无法读取' }))
  expect(screen.getByText('周报')).toBeTruthy()
  expect(screen.getByText(zh['problems.reason.damaged'])).toBeTruthy()
  expect(screen.getByText(path)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(actions.retry).toHaveBeenCalledOnce()
  fireEvent.click(await screen.findByRole('button', { name: '在文件夹中显示' }))
  await waitFor(() => { expect(actions.reveal).toHaveBeenCalledExactlyOnceWith(path) })
})

it('offers only copying the path where the Host has no desktop', async () => {
  const actions = show({ problems: { count: 1, entries: [{ path, reason: 'denied' }] } }, { canReveal: vi.fn(async () => false) })
  fireEvent.click(screen.getByRole('button', { name: '有 1 个会话无法读取' }))
  await waitFor(() => { expect(actions.canReveal).toHaveBeenCalled() })
  expect(screen.queryByRole('button', { name: '在文件夹中显示' })).toBeNull()
  expect(screen.getByRole('button', { name: '复制路径' })).toBeTruthy()
  expect(screen.getByText('无法识别名称的会话')).toBeTruthy()
})

it('tells a member who is not the owner the number only', () => {
  show({ problems: { count: 3 } })
  fireEvent.click(screen.getByRole('button', { name: '有 3 个会话无法读取' }))
  expect(screen.getByText(zh['problems.ownerOnly'])).toBeTruthy()
  expect(screen.queryByRole('listitem')).toBeNull()
})
