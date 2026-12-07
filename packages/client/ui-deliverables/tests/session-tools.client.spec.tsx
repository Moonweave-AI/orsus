// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { SessionToolsTab, type SessionToolsApi, type SessionToolsTabProps } from '../src/client/SessionToolsTab.tsx'
import { parseSessionToolsAddress, sessionToolsAddress, sessionToolsDefinition } from '../src/client/session-tools.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const SESSION = 'session one' as SessionId
const ok = <T,>(value: T) => Promise.resolve({ ok: true as const, value })
const refused = (message: string) => Promise.resolve({ ok: false as const, error: { message } })

function api(overrides: Partial<SessionToolsApi> = {}): { [K in keyof SessionToolsApi]: ReturnType<typeof vi.fn> } & SessionToolsApi {
  return {
    restorePoints: vi.fn(() => ok({ points: [
      { seq: 3, turn: 1, kind: 'turn-start', cutSeq: 2, restorable: true },
      { seq: 9, turn: 2, kind: 'turn-start', cutSeq: 8, restorable: false },
      { seq: 12, turn: 2, kind: 'before-restore', restorable: true },
    ] })),
    restore: vi.fn(() => ok({ saved: 13, seq: 14, files: 2, unrestorable: 1 })),
    artifacts: vi.fn(() => ok({ artifacts: [
      { kind: 'presented', seq: 5, turn: 1, path: 'report.md', description: 'Weekly report' },
      { kind: 'changed', seq: 6, turn: 2, path: '/w/src/a.ts', display: 'src/a.ts', added: 1, deleted: 0 },
    ], expiredTurns: [3] })),
    sideChat: vi.fn(() => ok({ sideChatId: 'side-1', reply: 'It retries three times.' })),
    closeSideChat: vi.fn(() => ok(undefined)),
    branch: vi.fn(() => Promise.resolve()),
    ...overrides,
  } as never
}

function renderTab(view: 'restore' | 'artifacts' | 'chat', tools: SessionToolsApi) {
  const openResource = vi.fn()
  const sessions = createSnapshotStore({ byId: { [SESSION]: { cwd: '/w' } } })
  const props = {
    useTabInfo: () => ({ tab: { contentId: sessionToolsAddress(SESSION, view), actions: { openResource } } }),
    useSessions: bindSnapshotSelector(sessions),
    api: tools, t: makeTranslate(en),
  } as never as SessionToolsTabProps
  const result = render(<SessionToolsTab {...props} />)
  return { openResource, ...result }
}

describe('session tool addresses', () => {
  it('round-trips a Session and view, and reads nothing from another address', () => {
    expect(parseSessionToolsAddress(sessionToolsAddress(SESSION, 'chat'))).toEqual({ sessionId: SESSION, view: 'chat' })
    for (const other of ['dsh-resource://other/x', 'dsh-resource://session-tools/session/a', 'dsh-resource://session-tools/session//restore',
      'dsh-resource://session-tools/session/a/nope', 'dsh-resource://session-tools/session/%E0%A4%A/restore']) {
      expect(parseSessionToolsAddress(other)).toBeUndefined()
    }
  })

  it('names each tab by its view and claims only its own addresses', () => {
    const definition = sessionToolsDefinition(makeTranslate(en))
    expect(definition.title?.(sessionToolsAddress(SESSION, 'restore'))).toBe(en['tools.restore.title'])
    expect(definition.title?.(sessionToolsAddress(SESSION, 'artifacts'))).toBe(en['tools.artifacts.title'])
    expect(definition.title?.('elsewhere')).toBe('elsewhere')
    expect(definition.canOpen?.(sessionToolsAddress(SESSION, 'chat'))).toBe(true)
    expect(definition.canOpen?.('elsewhere')).toBe(false)
  })
})

describe('restore points view', () => {
  it('lists points newest first and marks one whose snapshot is gone', async () => {
    renderTab('restore', api())
    await screen.findByText(en['tools.restore.count'].replace('{count}', '3'))
    const rows = Array.from(document.querySelectorAll('[data-restore-point]')).map(row => row.getAttribute('data-restore-point'))
    expect(rows).toEqual(['12', '9', '3'])
    expect(within(document.querySelector('[data-restore-point="9"]') as HTMLElement).getByText(en['tools.restore.unavailable'])).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Restore to before turn 2' }).length).toBeGreaterThan(0)
  })

  it('restores a point only after confirmation, then reports the files and reloads', async () => {
    const tools = api()
    renderTab('restore', tools)
    await screen.findByText(en['tools.restore.count'].replace('{count}', '3'))
    fireEvent.click(within(document.querySelector('[data-restore-point="3"]') as HTMLElement).getByRole('button', { name: 'Restore to before turn 1' }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: en['tools.cancel'] }))
    expect(tools.restore).not.toHaveBeenCalled()
    fireEvent.click(within(document.querySelector('[data-restore-point="3"]') as HTMLElement).getByRole('button', { name: 'Restore to before turn 1' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['tools.close'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(document.querySelector('[data-restore-point="3"]') as HTMLElement).getByRole('button', { name: 'Restore to before turn 1' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['tools.restore.restore'] }))
    await screen.findByText('Restored 2 files; 1 files stayed as they were because their snapshot was too large.')
    expect(tools.restore).toHaveBeenCalledWith(SESSION, 3)
    expect(tools.restorePoints).toHaveBeenCalledTimes(2)
  })

  it('reverts all to the first restorable turn start and reports a refusal', async () => {
    const tools = api({ restore: vi.fn(() => refused('busy')) })
    renderTab('restore', tools)
    await screen.findByText(en['tools.restore.count'].replace('{count}', '3'))
    fireEvent.click(screen.getByRole('button', { name: en['tools.restore.revertAll'] }))
    expect(screen.getByRole('dialog').textContent).toContain('Restore to before turn 1?')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['tools.restore.restore'] }))
    expect((await screen.findByRole('alert')).textContent).toBe('No files were restored: busy')
    expect(tools.restore).toHaveBeenCalledWith(SESSION, 3)
  })

  it('branches from the cut of a point, and from the start of the log when no event precedes it', async () => {
    const tools = api()
    renderTab('restore', tools)
    await screen.findByText(en['tools.restore.count'].replace('{count}', '3'))
    fireEvent.click(within(document.querySelector('[data-restore-point="3"]') as HTMLElement).getByRole('button', { name: 'Branch from before turn 1' }))
    expect(tools.branch).toHaveBeenCalledWith(SESSION, 2)
    fireEvent.click(within(document.querySelector('[data-restore-point="12"]') as HTMLElement).getByRole('button', { name: 'Branch from before turn 2' }))
    expect(tools.branch).toHaveBeenLastCalledWith(SESSION, undefined)
  })

  it('has nothing to revert without a restorable point, and shows failures with a retry', async () => {
    const tools = api({ restorePoints: vi.fn().mockResolvedValueOnce({ ok: false, error: { message: 'offline' } }).mockResolvedValueOnce({ ok: true, value: { points: [] } }) })
    renderTab('restore', tools)
    expect((await screen.findByRole('alert')).textContent).toContain('Could not read: offline')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByText(en['tools.restore.empty'])
    expect(screen.getByRole('button', { name: en['tools.restore.revertAll'] }).hasAttribute('disabled')).toBe(true)
  })

  it('reports a rejected read as a failure', async () => {
    renderTab('restore', api({ restorePoints: vi.fn(() => Promise.reject(new Error('boom'))) }))
    expect((await screen.findByRole('alert')).textContent).toContain('boom')
  })

  it('reports a rejected read that is not an Error by its text', async () => {
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- the non-Error rejection is the scenario under test
    renderTab('restore', api({ restorePoints: vi.fn(() => Promise.reject('plain')) }))
    expect((await screen.findByRole('alert')).textContent).toContain('plain')
  })
})

describe('unmounting during a read', () => {
  it('drops an answer or a rejection that arrives after the tab closed', async () => {
    let answer: (value: Awaited<ReturnType<SessionToolsApi['restorePoints']>>) => void = () => {}
    const late = renderTab('restore', api({ restorePoints: vi.fn(() => new Promise<Awaited<ReturnType<SessionToolsApi['restorePoints']>>>((resolve) => { answer = resolve })) }))
    late.unmount()
    await act(async () => { answer({ ok: true, value: { points: [] } }); await Promise.resolve() })
    let fail: (error: Error) => void = () => {}
    const rejected = renderTab('restore', api({ restorePoints: vi.fn(() => new Promise<Awaited<ReturnType<SessionToolsApi['restorePoints']>>>((_resolve, reject) => { fail = reject })) }))
    rejected.unmount()
    await act(async () => { fail(new Error('late')); await Promise.resolve() })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('artifacts view', () => {
  it('lists the files a session handed over, opens one in the sidebar, and names turns it can no longer list', async () => {
    const { openResource } = renderTab('artifacts', api())
    await screen.findByText(en['tools.artifacts.expired'].replace('{turns}', '3'))
    expect(document.querySelectorAll('[data-artifact]')).toHaveLength(2)
    expect(screen.getByText(/Weekly report/u)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open report.md in sidebar' }))
    expect(openResource).toHaveBeenCalledOnce()
    expect(String(openResource.mock.calls[0]?.[0])).toContain('report.md')
  })

  it('says when nothing was handed over and when the read fails', async () => {
    const view = renderTab('artifacts', api({ artifacts: vi.fn(() => ok({ artifacts: [], expiredTurns: [] })) }))
    await screen.findByText(en['tools.artifacts.empty'])
    view.unmount()
    renderTab('artifacts', api({ artifacts: vi.fn(() => refused('gone')) }))
    expect((await screen.findByRole('alert')).textContent).toContain('gone')
  })
})

describe('side chat view', () => {
  it('asks, continues the same side chat, and discards it when the tab closes', async () => {
    const tools = api()
    const view = renderTab('chat', tools)
    const box = screen.getByRole('textbox', { name: en['tools.chat.placeholder'] })
    expect(screen.getByRole('button', { name: en['tools.chat.send'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(box, { target: { value: 'Why three retries?' } })
    fireEvent.submit(box.closest('form') as HTMLFormElement)
    await screen.findByText('It retries three times.')
    expect(tools.sideChat).toHaveBeenLastCalledWith(SESSION, undefined, 'Why three retries?')
    fireEvent.change(box, { target: { value: 'And the delay?' } })
    fireEvent.submit(box.closest('form') as HTMLFormElement)
    await waitFor(() => { expect(tools.sideChat).toHaveBeenLastCalledWith(SESSION, 'side-1', 'And the delay?') })
    await waitFor(() => { expect(screen.getAllByText('It retries three times.')).toHaveLength(2) })
    view.unmount()
    expect(tools.closeSideChat).toHaveBeenCalledWith('side-1')
  })

  it('shows a refused or rejected question under it and ignores blank text', async () => {
    const sideChat = vi.fn().mockResolvedValueOnce({ ok: false, error: { message: 'no turn yet' } }).mockRejectedValueOnce(new Error('lost')).mockRejectedValueOnce('odd')
    const tools = api({ sideChat })
    renderTab('chat', tools)
    const box = screen.getByRole('textbox', { name: en['tools.chat.placeholder'] })
    fireEvent.submit(box.closest('form') as HTMLFormElement)
    expect(sideChat).not.toHaveBeenCalled()
    for (const [question, reason] of [['one', 'no turn yet'], ['two', 'lost'], ['three', 'odd']] as const) {
      fireEvent.change(box, { target: { value: question } })
      fireEvent.submit(box.closest('form') as HTMLFormElement)
      await screen.findByText(`Could not read: ${reason}`)
    }
    expect(tools.closeSideChat).not.toHaveBeenCalled()
  })

  it('does not send a second question while one is answered', async () => {
    let finish!: (value: unknown) => void
    const sideChat = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    renderTab('chat', api({ sideChat: sideChat as never }))
    const box = screen.getByRole('textbox', { name: en['tools.chat.placeholder'] })
    fireEvent.change(box, { target: { value: 'first' } })
    fireEvent.submit(box.closest('form') as HTMLFormElement)
    expect(screen.getByRole('status').textContent).toBe(en['tools.chat.thinking'])
    fireEvent.change(box, { target: { value: 'second' } })
    fireEvent.submit(box.closest('form') as HTMLFormElement)
    expect(sideChat).toHaveBeenCalledOnce()
    await act(async () => { finish({ ok: true, value: { sideChatId: 's', reply: 'done' } }) })
    await screen.findByText('done')
  })
})

it('refuses a tab whose address is not a session tools address', () => {
  const props = {
    useTabInfo: () => ({ tab: { contentId: 'dsh-resource://elsewhere', actions: {} } }),
    useSessions: bindSnapshotSelector(createSnapshotStore({ byId: {} })),
    api: api(), t: makeTranslate(en),
  } as never as SessionToolsTabProps
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(() => render(<SessionToolsTab {...props} />)).toThrow('not a session tools address')
})
