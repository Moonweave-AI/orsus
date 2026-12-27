// @vitest-environment jsdom
/** The notice of a stored conversation whose folder, agent, or model is gone, and of one that cannot be read. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { SessionId } from '@moonweaveai/orsus-session'
import { OpenRepairNotice, type OpenRepairInjected } from '../src/client/skeleton/OpenRepairNotice.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup() })

const sessionId = SessionId('old')

function mount(session: { openState: string; openError?: { code: string } }, injected: Partial<OpenRepairInjected>,
  stored: { archived?: boolean; next?: () => { provider: string; model: string } } = {}) {
  const block = vi.fn()
  const props: Parameters<typeof OpenRepairNotice>[0] = {
    sessionId,
    useSession: <T,>(select: (value: typeof session) => T) => select(session),
    useProjection: () => stored.next === undefined ? undefined : { next: stored.next() },
    useWorkspaces: <T,>(select: (value: { archivedSessionIds: readonly string[] }) => T) =>
      select({ archivedSessionIds: stored.archived === true ? [sessionId] : [] }),
    readIssue: async () => null,
    listChoices: async () => [],
    chooseFolder: async () => undefined,
    block,
    t: makeTranslate(en),
    ...injected,
  } as never
  const view = render(<OpenRepairNotice {...props} />)
  return Object.assign(block, { rerender: () => { view.rerender(<OpenRepairNotice {...props} />) } })
}

it('names a missing folder, blocks the composer, and clears both once a folder is chosen', async () => {
  const chooseFolder = vi.fn(async () => null)
  const block = mount({ openState: 'open' }, { readIssue: async () => ({ kind: 'folder', name: 'site' }), chooseFolder })
  await screen.findByText(`The folder “site” this conversation works in is not there. ${en['open.folderGrant']}`)
  expect(block).toHaveBeenLastCalledWith(sessionId, { reason: en['open.folderComposer'], lockModel: true })
  fireEvent.click(screen.getByRole('button', { name: en['open.folderAction'] }))
  await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
  expect(chooseFolder).toHaveBeenCalledWith(sessionId)
  expect(block).toHaveBeenLastCalledWith(sessionId, undefined)
})

it('offers the models and keeps the model control usable', async () => {
  const apply = vi.fn(async () => null)
  const block = mount({ openState: 'open' }, {
    readIssue: async () => ({ kind: 'model', name: 'retired-1' }),
    listChoices: async () => [{ id: 'p/m', label: 'Model M', apply }],
  })
  await screen.findByText('The model “retired-1” is no longer available.')
  expect(block).toHaveBeenLastCalledWith(sessionId, { reason: en['open.modelComposer'] })
  fireEvent.click(screen.getByRole('button', { name: en['open.modelAction'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Model M' }))
  await waitFor(() => { expect(apply).toHaveBeenCalledOnce() })
})

it('says that the end is missing and leaves the composer usable', async () => {
  const block = mount({ openState: 'open' }, { readIssue: async () => ({ kind: 'shortened' }) })
  await screen.findByText(en['open.shortened'])
  expect(screen.queryByRole('button')).toBeNull()
  expect(block).not.toHaveBeenCalled()
})

it('takes the composer from a conversation that cannot be read, without asking the Host again', () => {
  const readIssue = vi.fn()
  const block = mount({ openState: 'error', openError: { code: 'session/unreadable' } }, { readIssue })
  expect(block).toHaveBeenLastCalledWith(sessionId, { reason: en['open.cannotContinue'], lockModel: true })
  expect(readIssue).not.toHaveBeenCalled()
})

it('offers no repair on an archived conversation', async () => {
  const readIssue = vi.fn(async () => ({ kind: 'folder' as const, name: 'site' }))
  const block = mount({ openState: 'open' }, { readIssue }, { archived: true })
  await waitFor(() => { expect(readIssue).toHaveBeenCalled() })
  expect(screen.queryByRole('status')).toBeNull()
  expect(block).not.toHaveBeenCalled()
})

it('asks again when the same model is picked from another provider', async () => {
  let provider = 'removed'
  const readIssue = vi.fn(async () => provider === 'removed' ? { kind: 'model' as const, name: 'm' } : null)
  const block = mount({ openState: 'open' }, { readIssue }, { next: () => ({ provider, model: 'm' }) })
  await screen.findByRole('status')
  provider = 'other'
  block.rerender()
  await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
  expect(block).toHaveBeenLastCalledWith(sessionId, undefined)
})

it('ignores late choices after switching sessions and explains when no replacement exists', async () => {
  let resolveChoices: ((items: { id: string; label: string; apply: () => Promise<null> }[]) => void) | undefined
  let currentSession = SessionId('old')
  const listChoices = vi.fn((target: SessionId) => target === SessionId('old')
    ? new Promise<{ id: string; label: string; apply: () => Promise<null> }[]>((resolve) => { resolveChoices = resolve })
    : Promise.resolve([]))
  const session = { openState: 'open' }
  const renderFor = (id: SessionId) => createElement(OpenRepairNotice, {
    sessionId: id,
    useSession: <T,>(select: (value: typeof session) => T) => select(session),
    useProjection: () => undefined,
    useWorkspaces: <T,>(select: (value: { archivedSessionIds: readonly string[] }) => T) =>
      select({ archivedSessionIds: [] }),
    readIssue: async () => ({ kind: 'agent', name: 'gone' }),
    listChoices,
    chooseFolder: async () => undefined,
    block: vi.fn(),
    t: makeTranslate(en),
  } as never)
  const view = render(renderFor(currentSession))
  await screen.findByText(en['open.agent'])
  fireEvent.click(screen.getByRole('button', { name: en['open.agentAction'] }))

  currentSession = SessionId('next')
  view.rerender(renderFor(currentSession))
  await screen.findByText(en['open.agent'])
  resolveChoices?.([{ id: 'stale', label: 'Stale Agent', apply: async () => null }])
  await waitFor(() => { expect(screen.queryByRole('menuitem', { name: 'Stale Agent' })).toBeNull() })

  fireEvent.click(screen.getByRole('button', { name: en['open.agentAction'] }))
  expect((await screen.findByRole('status', { hidden: false })).textContent).toContain(en['open.agent'])
  expect(await screen.findByText(en['open.agentNone'])).toBeTruthy()
})
