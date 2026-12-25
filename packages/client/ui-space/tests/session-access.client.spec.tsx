// @vitest-environment jsdom
/** The request for edit access of a view-only Session: shown to a guest without edit access, hidden from everyone else. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceSessionAccess, SpaceSessionAccessAction, type SpaceSessionAccessInjected } from '../src/client/SpaceSessionAccess.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: SpaceKey): string => en[key]

const toast = vi.fn()
/** The action as the notice mounts it, below the toast host of the window. */
const NoticeAction: typeof SpaceSessionAccess = props => (
  <kit.LabToastContext.Provider value={toast}><SpaceSessionAccessAction {...props} /></kit.LabToastContext.Provider>
)

async function mount(
  role: 'guest' | 'member', standing: { viewOnly: boolean; pending: boolean } | undefined, promptAllowed = true, View = SpaceSessionAccess,
) {
  const screenState = { spaceId: 'sp', actorId: 'bo', snapshot: { members: [{ principalId: 'bo', role }] } }
  const accessState = vi.fn<SpaceSessionAccessInjected['accessState']>(async () => standing)
  const requestAccess = vi.fn<SpaceSessionAccessInjected['requestAccess']>(async () => true)
  const props = { sessionId: 'session-1', t, accessState, requestAccess, useAccess: () => promptAllowed,
    useSpace: (select: (value: typeof screenState) => unknown) => select(screenState) }
  let changes = 0
  const bar = () => {
    const all = { ...props, useAccessChanges: (select: (value: number) => number) => select(changes) }
    return <View {...all as object as Parameters<typeof SpaceSessionAccess>[0]} />
  }
  const view = await act(async () => render(bar()))
  return { accessState, requestAccess, change: () => act(async () => { changes += 1; view.rerender(bar()) }) }
}

it('leaves as soon as a decision arrives, before the Space screen reloads, and returns when the access is withdrawn', async () => {
  const { accessState, change } = await mount('guest', { viewOnly: true, pending: true })
  expect(screen.getByRole('status').textContent).toContain(en['session.viewerTitle'])
  accessState.mockResolvedValue({ viewOnly: false, pending: false })
  await change()
  expect(screen.queryByRole('status')).toBeNull()
  accessState.mockResolvedValue({ viewOnly: true, pending: false })
  await change()
  expect(screen.getByRole('status')).toBeTruthy()
})

it('asks the Host once for a guest and files the request for that Session', async () => {
  const { requestAccess } = await mount('guest', { viewOnly: true, pending: false })
  expect(screen.getByRole('status').textContent).toContain(en['session.viewerTitle'])
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['session.requestEdit'] })) })
  expect(requestAccess).toHaveBeenCalledWith({ spaceId: 'sp', sessionId: 'session-1', actorId: 'bo' })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['session.requested'] }).disabled).toBe(true)
})

it('shows a waiting request as pending', async () => {
  await mount('guest', { viewOnly: true, pending: true })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['session.requested'] }).disabled).toBe(true)
})

it.each([
  ['a member', 'member' as const, { viewOnly: true, pending: false }],
  ['a guest who may edit', 'guest' as const, { viewOnly: false, pending: false }],
  ['no Host answer', 'guest' as const, undefined],
])('shows nothing for %s', async (_name, role, standing) => {
  await mount(role, standing)
  expect(screen.queryByRole('status')).toBeNull()
})

it('leaves its notice out where the Conversation shows its own', async () => {
  await mount('guest', { viewOnly: true, pending: false }, false)
  expect(screen.queryByRole('status')).toBeNull()
})

it('puts only the request into the notice of the Conversation and reports one that was not sent', async () => {
  const { requestAccess } = await mount('guest', { viewOnly: true, pending: false }, false, NoticeAction)
  requestAccess.mockResolvedValueOnce(false)
  const ask = () => screen.getByRole<HTMLButtonElement>('button', { name: en['session.requestEdit'] })
  await act(async () => { fireEvent.click(ask()) })
  expect(toast).toHaveBeenCalledWith({ v: 'error', title: en['session.requestFailed'] })
  await act(async () => { fireEvent.click(ask()) })
  expect(requestAccess).toHaveBeenCalledTimes(2)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['session.requested'] }).disabled).toBe(true)
})

it('puts nothing into the notice of the Conversation for a member', async () => {
  await mount('member', { viewOnly: true, pending: false }, false, NoticeAction)
  expect(screen.queryByRole('button')).toBeNull()
})
