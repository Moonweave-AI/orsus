// @vitest-environment jsdom
/** Task detail and prepared review retain their actions across structured presentations. */
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { teamTasks } from '@moonweaveai/dsh-space/types'
import { taskComposerFixture } from './space-api.ts'
import { SpaceTaskExecution } from '../src/client/SpaceTaskExecution.tsx'
import { SpaceTaskPeek } from '../src/client/SpaceTaskPeek.tsx'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => { cleanup(); for (const resource of resources.splice(0)) await resource.host.dispose() })
function t(key: SpaceKey): string { return en[key] }
async function fixture() { const value = await taskComposerFixture(); resources.push(value); return value }

it('names the prepared owner and groups explicit instructions, execution settings, and attachments before confirmation', async () => {
  const { store, agent, sourceId } = await fixture()
  await store.refresh()
  const confirmOperation = vi.fn(async () => {})
  const dismissConfirmation = vi.fn(async () => {})
  render(<SpaceTaskExecution screen={{ ...store.getSnapshot(), confirmation: {
    kind: 'run', previewId: 'prepared-review', targetId: sourceId, level: 'interact', pinRevisionId: null, expiresAt: null,
    review: { title: 'Review measurements', agentId: agent.id, agentName: agent.name,
      instruction: 'Check the attached measurements.\nRetain the source.', sessionId: null, command: null,
      executionRoot: { pageId: sourceId, title: 'Measurement folder' },
      inputs: [{ pageId: sourceId, revisionId: 'pinned-input', title: 'readings.csv', mediaType: 'text/csv' }] },
  } }} actions={{ ...createSpaceActions(store), confirmOperation, dismissConfirmation }} t={t} />)
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(agent.name)).toBeTruthy()
  expect(within(dialog).getByText('Measurement folder')).toBeTruthy()
  expect(within(dialog).getByText(en['execution.newSession'])).toBeTruthy()
  expect(within(dialog).getByRole('region', { name: en['execution.instruction'] }).textContent).toContain('Retain the source.')
  expect(within(dialog).getByRole('region', { name: en['execution.inputs'] }).textContent).toContain('readings.csv')
  fireEvent.click(within(dialog).getByRole('button', { name: en['confirm.apply'] }))
  expect(confirmOperation).toHaveBeenCalledOnce()
  fireEvent.click(within(dialog).getAllByRole('button', { name: en['confirm.cancel'] }).at(-1)!)
  expect(dismissConfirmation).toHaveBeenCalledOnce()
})

it('keeps accepted task history distinct from submitted work and supports keyboard tabs and page navigation', async () => {
  const { host, store, spaceId, agent } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'Accepted measurement review', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', assigneeAgentId: agent.id, actorId: 'owner' })
  await host.space.transitionTask(created.page.id, 'queued', 'owner')
  const { run } = await host.space.startRun({ taskPageId: created.page.id, ownerPrincipalId: agent.id,
    actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write' })
  await host.space.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: created.page.id,
    revisionId: created.revision.id, version: '1', evidence: 'Retained measurement report checked independently' }])
  await host.space.submitRun(run.id, null)
  await host.space.acceptRun(run.id, 'owner', 'Measurements checked')
  await store.refresh()
  const state = store.getSnapshot()
  const task = teamTasks(state.snapshot!, new Date().toISOString(), true).find(item => item.id === created.page.id)!
  // This component only requests the team protocol; the ledger supplies the projected task.
  const useResource = (() => ({ status: 'live', value: { kind: 'task', value: task }, failure: undefined })) as Parameters<typeof SpaceTaskPeek>[0]['useResource']
  const openPage = vi.fn()
  const onClose = vi.fn()
  render(<SpaceTaskPeek taskId={created.page.id} screen={state} actions={createSpaceActions(store)} t={t}
    useResource={useResource} openPage={openPage} openSession={vi.fn()} openContentReference={vi.fn()} onClose={onClose}
    requestNativeReview={async () => { throw new Error('accepted work does not request another review') }}
    humanTask={async () => { throw new Error('AI work does not use human actions') }} />)
  expect(screen.getByText(agent.name)).toBeTruthy()
  expect(within(screen.getByRole('tabpanel')).getByText(en['teams.acceptance.selectedAccepted'])).toBeTruthy()
  expect(screen.queryByText(en['agent.workspace.phase.submitted'])).toBeNull()
  const overview = screen.getByRole('tab', { name: en['teams.tab.overview'] })
  fireEvent.keyDown(overview, { key: 'ArrowRight' })
  expect(screen.getByRole('tab', { name: en['teams.tab.execution'] }).getAttribute('aria-selected')).toBe('true')
  expect(within(screen.getByRole('tabpanel')).getByText(en['run.accepted'])).toBeTruthy()
  expect(screen.queryByText(en['agent.workspace.phase.submitted'])).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['teams.openPage'] }))
  expect(openPage).toHaveBeenCalledWith(created.page.id)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()
  await host.space.appendRevision(created.page.id, created.revision.id, { text: 'Revised measurements' })
  await store.refresh()
  const changed = store.getSnapshot()
  const staleTask = teamTasks(changed.snapshot!, new Date().toISOString(), true).find(item => item.id === created.page.id)!
  const staleResource = (() => ({ status: 'live', value: { kind: 'task', value: staleTask }, failure: undefined })) as Parameters<typeof SpaceTaskPeek>[0]['useResource']
  cleanup()
  render(<SpaceTaskPeek taskId={created.page.id} screen={changed} actions={createSpaceActions(store)} t={t}
    useResource={staleResource} openPage={openPage} openSession={vi.fn()} openContentReference={vi.fn()} onClose={onClose}
    requestNativeReview={async () => { throw new Error('a newer working copy does not re-review the selected accepted evidence') }}
    humanTask={async () => { throw new Error('AI work does not use human actions') }} />)
  expect(staleTask.status).toBe('done')
  expect(within(screen.getByRole('tabpanel')).getByText(en['teams.acceptance.workingChanged'])).toBeTruthy()
  expect(screen.queryByText(en['teams.acceptance.artifact_changed'])).toBeNull()
})

it('offers independent AI review first and keeps manual task acceptance collapsed', async () => {
  const { host, store, spaceId, agent } = await fixture()
  const reviewer = await host.space.upsertAgent({ spaceId, name: 'Independent reviewer', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'monogram' } })
  const created = await host.space.createPage({ spaceId, title: 'Submitted measurements', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', assigneeAgentId: agent.id, actorId: 'owner' })
  await host.space.transitionTask(created.page.id, 'queued', 'owner')
  const started = await host.space.startRun({ taskPageId: created.page.id, ownerPrincipalId: agent.id,
    actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write' })
  await host.space.submitRun(started.run.id, null)
  await store.refresh()
  const state = store.getSnapshot()
  const task = teamTasks(state.snapshot!, new Date().toISOString(), true).find(item => item.id === created.page.id)!
  const useResource = ((address: string) => ({ status: 'live', value: address.includes('/review?')
    ? { kind: 'review', value: { taskId: task.id, submitted: true, automatic: null, reviewerIds: [reviewer.id], items: [] } }
    : { kind: 'task', value: task } })) as Parameters<typeof SpaceTaskPeek>[0]['useResource']
  const requestNativeReview = vi.fn(async (_request: Parameters<Parameters<typeof SpaceTaskPeek>[0]['requestNativeReview']>[0]) => {})
  const accept = vi.fn(async () => true)
  render(<SpaceTaskPeek taskId={task.id} screen={state} actions={{ ...createSpaceActions(store), accept }} t={t}
    useResource={useResource} openPage={vi.fn()} openSession={vi.fn()} openContentReference={vi.fn()} onClose={vi.fn()}
    requestNativeReview={requestNativeReview} humanTask={async () => { throw new Error('AI tasks do not use human status actions') }} />)
  expect(screen.getByRole('region', { name: en['native.review'] })).toBeTruthy()
  const manual = screen.getByText(en['native.manualAcceptance']).closest('details')
  expect(manual?.hasAttribute('open')).toBe(false)
  expect(screen.getByRole('button', { name: en['native.requestReview'] }).closest('details')?.hasAttribute('open')).toBe(false)
  fireEvent.click(screen.getByText(en['native.adjustReview']))
  fireEvent.click(screen.getByRole('button', { name: en['native.requestReview'] }))
  const requested: unknown = requestNativeReview.mock.calls[0]?.[0]
  expect(requested).toMatchObject({ taskId: task.id, reviewerAgentId: reviewer.id })
  expect(accept).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(en['native.manualAcceptance']))
  fireEvent.change(screen.getByRole('textbox', { name: en['run.basis'] }), { target: { value: 'Manually checked the retained measurements.' } })
  fireEvent.click(screen.getByRole('button', { name: en['run.accept'] }))
  expect(accept).toHaveBeenCalledWith('Manually checked the retained measurements.', task.id)
})
