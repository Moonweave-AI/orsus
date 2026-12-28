// @vitest-environment jsdom
/** The task composer starts runs for Space agents and directory agents and explains why a run cannot start. */
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { taskComposerFixture } from './space-api.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpaceTaskComposer } from '../src/client/SpaceTaskComposer.tsx'
import { en, zh, type SpaceKey } from '../src/client/locales.ts'
import type { SpaceScreen } from '../src/client/store.ts'
import type { SpaceTranslate } from '../src/client/SpacePage.tsx'

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => {
  cleanup()
  for (const resource of resources.splice(0)) await resource.host.dispose()
})

function translator(table: Record<SpaceKey, string>): SpaceTranslate {
  return (key, values) => Object.entries(values ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), table[key])
}
type Snapshot = NonNullable<SpaceScreen['snapshot']>
type Sessions = Awaited<ReturnType<ReturnType<typeof createSpaceActions>['taskSessions']>>

async function setup(options: {
  readonly directory?: { readonly status: string; readonly runnable: boolean }
  readonly screen?: Partial<SpaceScreen>
  readonly mounts?: readonly object[] | null
  readonly t?: SpaceTranslate
} = {}) {
  const resource = await taskComposerFixture()
  resources.push(resource)
  const { store, sourceId, agent } = resource
  await store.assign(sourceId, agent.id)
  await store.prepareRecordRun(sourceId)
  const actions = createSpaceActions(store)
  const prepare = vi.spyOn(actions, 'prepareRecordRun').mockResolvedValue(true)
  const t = options.t ?? translator(en)
  function Composer() {
    const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    const snapshot = state.snapshot!
    const directory = options.directory === undefined ? {} : {
      directoryAgents: [{ id: 'directory-runner', name: 'Directory runner', ...options.directory }],
      pages: snapshot.pages.map(page => page.id === sourceId ? { ...page, assigneeAgentId: 'directory-runner' } : page),
    }
    const shown = { ...state, ...options.screen,
      snapshot: { ...snapshot, ...directory,
        ...(options.mounts === undefined ? {} : { mounts: options.mounts ?? undefined }) } as object as Snapshot }
    return <SpaceTaskComposer screen={shown} actions={actions} t={t} />
  }
  render(<Composer />)
  return { ...resource, actions, prepare, t }
}

it('continues an existing conversation, reports a session feed failure, and sends a project command', async () => {
  const sessions = [
    { sessionId: 'abcdef123456', title: 'Earlier chat', activeRunId: null, running: false },
    { sessionId: 'fedcba654321', title: '', activeRunId: null, running: false },
    { sessionId: '550e8400-e29b-41d4-a716-446655440000', title: '550e8400-e29b-41d4-a716-446655440000', activeRunId: null, running: false },
    { sessionId: 'elsewhere0001', title: 'Other folder', activeRunId: null, running: false, directoryMismatch: true },
  ] as object as Sessions
  const base = await taskComposerFixture()
  resources.push(base)
  await base.store.assign(base.sourceId, base.agent.id)
  await base.store.prepareRecordRun(base.sourceId)
  const real = createSpaceActions(base.store)
  const sessionFeed = vi.spyOn(real, 'taskSessions')
  sessionFeed.mockRejectedValueOnce(new Error('Sessions offline')).mockResolvedValue(sessions)
  const prepare = vi.spyOn(real, 'prepareRecordRun').mockResolvedValue(true)
  const t = translator(en)
  function Composer() {
    const state = useSyncExternalStore(listener => base.store.subscribe(listener), () => base.store.getSnapshot())
    const mounts = [{ id: 'mount-1', status: 'active', label: null, directoryWorkspaceId: 'workspace-1' },
      { id: 'mount-2', status: 'active', label: 'Docs', directoryWorkspaceId: 'workspace-2' },
      { id: 'mount-3', status: 'detached', label: 'Gone', directoryWorkspaceId: 'workspace-3' }]
    const shown = { ...state, snapshot: { ...state.snapshot!, mounts } as object as Snapshot }
    return <SpaceTaskComposer screen={shown} actions={real} t={t} />
  }
  render(<Composer />)
  expect((await screen.findByRole('alert')).textContent).toContain(en['space.actionError'])
  fireEvent.click(screen.getByRole('button', { name: en['editor.retry'] }))
  await waitFor(() => { expect(sessionFeed).toHaveBeenCalledTimes(2) })
  expect(await screen.findByText(en['execution.sessionDirectoryMismatch'])).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: en['execution.instruction'] }), { target: { value: 'Continue the review.' } })
  const review = screen.getByRole<HTMLButtonElement>('button', { name: en['execution.review'] })
  fireEvent.click(screen.getByRole('button', { name: en['execution.session'] }))
  expect(screen.queryByRole('menuitem', { name: 'Other folder' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: /fedcba65|550e8400/ })).toBeNull()
  expect(screen.getAllByRole('menuitem', { name: t('execution.untitledSession') })).toHaveLength(2)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Earlier chat' }))
  expect(review.disabled).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: en['execution.session'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: en['execution.chooseSession'] }))
  expect(review.disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: en['execution.session'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Earlier chat' }))
  fireEvent.change(screen.getByRole('textbox', { name: en['execution.command'] }), { target: { value: 'pnpm test' } })
  expect(review.disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: en['execution.directory'] }))
  expect(screen.queryByRole('menuitem', { name: 'Gone' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'workspace-1' })).toBeNull()
  expect(screen.getByRole('menuitem', { name: en['project.root'] })).toBeTruthy()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Docs' }))
  expect(review.disabled).toBe(false)
  fireEvent.click(review)
  await waitFor(() => { expect(prepare).toHaveBeenCalledTimes(1) })
  expect(prepare.mock.calls[0]?.[1]).toMatchObject({ sessionId: 'abcdef123456', agentId: base.agent.id, instruction: 'Continue the review.',
    command: { mountId: 'mount-2', command: 'pnpm test' } })
})

it.each([['en', en], ['zh', zh]] as const)('starts a runnable directory agent in a new Session without Space-agent options (%s)', async (_name, table) => {
  const t = translator(table)
  const { prepare, agent } = await setup({ directory: { status: 'active', runnable: true }, t })
  expect(agent.id).not.toBe('directory-runner')
  expect(screen.getByRole('status', { name: '' }).textContent).toBe(t('run.directoryAgent.scope'))
  fireEvent.change(screen.getByRole('textbox', { name: t('execution.instruction') }), { target: { value: 'Summarize the page.' } })
  const start = screen.getByRole<HTMLButtonElement>('button', { name: t('execution.review') })
  expect(start.disabled).toBe(false)
  expect(screen.queryByRole('textbox', { name: t('execution.command') })).toBeNull()
  fireEvent.click(start)
  await waitFor(() => { expect(prepare).toHaveBeenCalledTimes(1) })
  const request = prepare.mock.calls[0]?.[1]
  expect(request).toMatchObject({ agentId: 'directory-runner', sessionId: null, executionRootPageId: null, instruction: 'Summarize the page.' })
  expect(request).not.toHaveProperty('command')
})

it.each([
  ['paused', 'run.directoryAgent.paused'],
  ['archived', 'run.directoryAgent.archived'],
  ['retired', 'run.directoryAgent.unavailable'],
] as const)('explains a %s directory agent and keeps the review button disabled', async (status, key) => {
  await setup({ directory: { status, runnable: false } })
  fireEvent.change(screen.getByRole('textbox', { name: en['execution.instruction'] }), { target: { value: 'Try anyway.' } })
  expect(screen.getByRole('status', { name: '' }).textContent).toBe(en[key])
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['execution.review'] }).disabled).toBe(true)
})

it.each([['en', en], ['zh', zh]] as const)('shows the Host refusal of a run in %s', async (_name, table) => {
  const t = translator(table)
  await setup({ t, screen: { executionIssue: 'run.refusal.widening' } })
  expect(screen.getByRole('alert').textContent).toBe(table['run.refusal.widening'])
})

it('shows that the source changed while the composer was open', async () => {
  await setup({ screen: { executionIssue: 'sourceChanged' } })
  expect(screen.getByRole('alert').textContent).toBe(en['execution.sourceChanged'])
})

it('reports a run that was not prepared and a failure of the Host command beside the inputs', async () => {
  const { prepare } = await setup({ directory: { status: 'active', runnable: true } })
  fireEvent.change(screen.getByRole('textbox', { name: en['execution.instruction'] }), { target: { value: 'Summarize.' } })
  prepare.mockResolvedValueOnce(false)
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: en['execution.review'] }))
  expect((await screen.findByRole('alert')).textContent).toBe(en['record.unsaved'])
  prepare.mockRejectedValueOnce(new Error('Host is down'))
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: en['execution.review'] }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain(en['space.actionError']) })
  prepare.mockRejectedValueOnce('plain refusal')
  fireEvent.click(screen.getByRole<HTMLButtonElement>('button', { name: en['execution.review'] }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain(en['space.actionError']) })
})

it('offers no linked folder for a project command when the Space lists none', async () => {
  await setup({ mounts: null })
  fireEvent.click(screen.getByRole('button', { name: en['execution.directory'] }))
  expect(screen.queryAllByRole('menuitem')).toHaveLength(0)
})
