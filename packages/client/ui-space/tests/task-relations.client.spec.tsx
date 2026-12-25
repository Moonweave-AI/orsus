// @vitest-environment jsdom
/** Task project links, prerequisites and the shared task detail against the production Space controller. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SidePeekContext } from '@moonweaveai/orsus-client-ui-primitives'
import { teamTasks, type TeamTask } from '@moonweaveai/orsus-space/types'
import { TaskAssociations, WorkDependencyGroups } from '../src/client/SpaceTaskRelations.tsx'
import { SpaceTaskPeekBody, type SpaceTaskPeekBodyProps } from '../src/client/SpaceTaskPeekBody.tsx'
import { spaceTaskPeekId } from '../src/client/task-peek.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import type { SpaceScreenStore } from '../src/client/store.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { taskComposerFixture } from './space-api.ts'

if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

/** Open the listbox select whose accessible name ends with `name` and pick `option`. */
function choose(name: string, option: string): void {
  fireEvent.click(screen.getByRole('button', { name: label => label.endsWith(name) }))
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }))
}

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => { cleanup(); for (const resource of resources.splice(0)) await resource.host.dispose() })

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

async function fixture() {
  const value = await taskComposerFixture()
  resources.push(value)
  const { host, store, spaceId, agent } = value
  const project = async (title: string) => host.space.applyProject({ spaceId, actorId: 'owner', action: 'create',
    requestId: title, project: { title, description: title } })
  const alpha = await project('Alpha')
  const beta = await project('Beta')
  const task = async (title: string, assigneeAgentId?: string) => (await host.space.createPage({ spaceId, title, kind: 'task',
    bodyKind: 'prose', mediaType: 'text/plain', text: '', actorId: 'owner',
    ...(assigneeAgentId === undefined ? {} : { assigneeAgentId }) })).page
  const survey = await task('Survey', agent.id)
  const calibrate = await task('Calibrate')
  await store.refresh()
  const actions = createSpaceActions(store)
  const relations = () => store.getSnapshot().snapshot!.taskRelations.find(item => item.taskPageId === survey.id)
  return { ...value, actions, alpha, beta, survey, calibrate, relations }
}

function useScreen(store: SpaceScreenStore) {
  return useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
}

const teamTask = (snapshot: Parameters<typeof teamTasks>[0], id: string): TeamTask =>
  teamTasks(snapshot, new Date().toISOString(), true).find(item => item.id === id)!

it('links projects, chooses the primary one and records prerequisites in place', async () => {
  const f = await fixture()
  function Editor() {
    const snapshot = useScreen(f.store).snapshot!
    return <TaskAssociations task={teamTask(snapshot, f.survey.id)} snapshot={snapshot} actions={f.actions} t={t} />
  }
  render(<Editor />)
  const section = screen.getByRole('region', { name: en['workbench.relatedTasks'] })
  expect(section.textContent).toContain(en['workbench.noPrimary'])
  expect(screen.queryByRole('checkbox')).toBeNull()
  const toggle = within(section).getByRole('button', { name: en['workbench.projectSettings'] })
  fireEvent.click(toggle)

  const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name })
  const settled = async (check: () => void) => {
    await waitFor(() => { check(); expect(box('Alpha').closest('fieldset')!.disabled).toBe(false) })
  }
  fireEvent.click(box('Alpha'))
  await settled(() => { expect(f.relations()?.projectIds).toEqual([f.alpha.projectId]) })
  fireEvent.click(box('Beta'))
  await settled(() => { expect(f.relations()?.projectIds).toEqual([f.alpha.projectId, f.beta.projectId]) })
  choose(en['workbench.primaryProject'], 'Alpha')
  await settled(() => { expect(f.relations()?.primaryProjectId).toBe(f.alpha.projectId) })
  expect(section.textContent).toContain('Alpha · Beta')
  fireEvent.click(box('Beta'))
  await settled(() => { expect(f.relations()).toMatchObject({ projectIds: [f.alpha.projectId], primaryProjectId: f.alpha.projectId }) })
  fireEvent.click(box('Alpha'))
  await settled(() => { expect(f.relations()).toMatchObject({ projectIds: [], primaryProjectId: null }) })
  fireEvent.click(box('Alpha'))
  await settled(() => { expect(f.relations()?.projectIds).toEqual([f.alpha.projectId]) })
  choose(en['workbench.primaryProject'], 'Alpha')
  await settled(() => { expect(f.relations()?.primaryProjectId).toBe(f.alpha.projectId) })
  choose(en['workbench.primaryProject'], en['workbench.noPrimary'])
  await settled(() => { expect(f.relations()?.primaryProjectId).toBeNull() })

  fireEvent.click(box('Calibrate'))
  await settled(() => { expect(f.relations()?.dependencyTaskIds).toEqual([f.calibrate.id]) })
  expect(within(section).getByRole('region', { name: en['workbench.dependencies'] }).textContent).toContain('Calibrate')
  fireEvent.click(box('Calibrate'))
  await settled(() => { expect(f.relations()?.dependencyTaskIds).toEqual([]) })

  vi.spyOn(f.actions, 'relateTeamTask').mockResolvedValueOnce(false)
  fireEvent.click(box('Beta'))
  expect((await screen.findByRole('alert')).textContent).toBe(en['teams.saveFailed'])
  fireEvent.click(toggle)
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('records the first prerequisite and project of a task that has no relation row yet', async () => {
  const f = await fixture()
  const snapshot = { ...f.store.getSnapshot().snapshot!, taskRelations: [] }
  const relate = vi.spyOn(f.actions, 'relateTeamTask').mockResolvedValue(true)
  render(<TaskAssociations task={teamTask(snapshot, f.survey.id)} snapshot={snapshot} actions={f.actions} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectSettings'] }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Calibrate' }))
  await waitFor(() => { expect(relate).toHaveBeenCalledOnce() })
  expect(relate.mock.calls[0]?.[0]).toMatchObject({ taskPageId: f.survey.id, expectedRevision: 0, dependencyTaskIds: [f.calibrate.id] })
  await waitFor(() => { expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Alpha' }).closest('fieldset')!.disabled).toBe(false) })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Alpha' }))
  await waitFor(() => { expect(relate).toHaveBeenCalledTimes(2) })
  expect(relate.mock.calls[1]?.[0]).toMatchObject({ projectIds: [f.alpha.projectId] })
})

it('groups prerequisites by status, opens them, and counts the unreadable ones', async () => {
  const f = await fixture()
  const snapshot = f.store.getSnapshot().snapshot!
  const view = (dependencies: readonly string[], onTask?: (id: string) => void) => <WorkDependencyGroups t={t}
    taskIds={[f.survey.id]} {...onTask === undefined ? {} : { onTask }} snapshot={{ ...snapshot,
      taskRelations: [{ ...snapshot.taskRelations[0]!, taskPageId: f.survey.id,
        dependencies: dependencies.map(taskId => ({ taskId })) as never }] }} />
  const rendered = render(view([]))
  expect(rendered.container.textContent).toBe('')
  const open = vi.fn()
  rendered.rerender(view([f.calibrate.id, f.survey.id, 'hidden'], open))
  fireEvent.click(screen.getByRole('button', { name: 'Calibrate' }))
  expect(open).toHaveBeenCalledWith(f.calibrate.id)
  expect(screen.getByText(t('workbench.projectMap.unavailable.one', { count: 1 }))).toBeTruthy()
  rendered.rerender(view([f.calibrate.id, 'hidden', 'also-hidden']))
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.getByRole('listitem').textContent).toBe('Calibrate')
  expect(screen.getByText(t('workbench.projectMap.unavailable', { count: 2 }))).toBeTruthy()
})

it.each([
  ['done', 'done'], ['failed', 'error'], ['running', 'ongoing'], ['review', 'warning'],
  ['waiting', 'warning'], ['paused', 'warning'], ['queued', 'idle'],
] as const)('shows a %s prerequisite under its status heading', async (status, _tone) => {
  const f = await fixture()
  const snapshot = f.store.getSnapshot().snapshot!
  render(<WorkDependencyGroups t={t} taskIds={[f.survey.id]} snapshot={{ ...snapshot,
    taskMeta: [{ pageId: f.calibrate.id, currentAcceptance: { reason: null } }] as object as typeof snapshot.taskMeta,
    pages: snapshot.pages.map(page => page.id === f.calibrate.id ? { ...page, status } : page),
    taskRelations: [{ ...snapshot.taskRelations[0]!, taskPageId: f.survey.id,
      dependencies: [{ taskId: f.calibrate.id }] as never }] }} />)
  const heading = screen.getByRole('heading', { level: 3 })
  expect(heading.textContent).toBe(`${t(`status.${status}`)}1`)
})

function peekProps(f: Awaited<ReturnType<typeof fixture>>, extra: Partial<SpaceTaskPeekBodyProps>) {
  const useResource = (() => ({ status: 'live', failure: undefined, value: { kind: 'task',
    value: teamTask(f.store.getSnapshot().snapshot!, f.survey.id) } })) as SpaceTaskPeekBodyProps['useResource']
  return { t, actions: f.actions, useResource, openPage: vi.fn(), openSession: vi.fn(), openContentReference: vi.fn(),
    humanTask: vi.fn(), requestNativeReview: vi.fn(), closePeek: vi.fn(),
    id: spaceTaskPeekId({ spaceId: f.spaceId, actorId: null, taskId: f.survey.id, tab: 'overview' }), ...extra } as object as SpaceTaskPeekBodyProps
}

function Body({ store, props }: { store: SpaceScreenStore; props: SpaceTaskPeekBodyProps }) {
  const current = useScreen(store)
  return <SpaceTaskPeekBody {...props} useSpace={select => select(current)} />
}

it('shows the task detail in the side peek, saving a focused field before the body is replaced', async () => {
  const f = await fixture()
  let guard: (() => boolean) | undefined
  const release = vi.fn()
  const reportTaskPeek = vi.fn(() => () => {})
  const trashTask = vi.fn(async () => {})
  const props = peekProps(f, { reportTaskPeek, trashTask, startTaskPlanning: vi.fn() })
  const rendered = render(<SidePeekContext.Provider value={{ body: null, guard: (next) => { guard = next; return release } }}>
    <Body store={f.store} props={props} /></SidePeekContext.Provider>)
  const detail = screen.getByRole('region', { name: 'Survey' })
  expect(within(detail).getByRole('region', { name: en['workbench.relatedTasks'] })).toBeTruthy()
  expect(reportTaskPeek).toHaveBeenCalledTimes(1)

  const outside = document.body.appendChild(document.createElement('input'))
  outside.focus()
  expect(guard!()).toBe(true)
  expect(document.activeElement).toBe(outside)
  outside.remove()
  const trash = within(detail).getByRole('button', { name: en['work.task.trash'] })
  trash.focus()
  expect(guard!()).toBe(true)
  expect(document.activeElement).toBe(document.body)

  await act(async () => { fireEvent.click(trash) })
  expect(trashTask).toHaveBeenCalledWith(f.survey.id)
  expect(props.closePeek).toHaveBeenCalledTimes(1)
  expect(Object.values(f.store.getSnapshot().teamWorkbenches ?? {})[0])
    .toMatchObject({ trashedTaskNotice: { id: f.survey.id, title: 'Survey' } })
  rendered.unmount()
  expect(release).toHaveBeenCalled()
})

it('hides the advanced task controls from a reader who cannot edit the task', async () => {
  const f = await fixture()
  const props = peekProps(f, { startTaskPlanning: vi.fn() })
  function Reader() {
    const current = useScreen(f.store)
    const readable = { ...current, snapshot: { ...current.snapshot!, creatableParentPageIds: [] } }
    return <SpaceTaskPeekBody {...props} useSpace={select => select(readable)} />
  }
  const view = render(<Reader />)
  expect(screen.getByRole('region', { name: 'Survey' })).toBeTruthy()
  expect(view.container.querySelector('[data-team-task-peek]')).not.toBeNull()
  expect(screen.queryByRole('button', { name: en['work.task.trash'] })).toBeNull()
})

it('does not close the next preview when a trash result arrives after this body was removed', async () => {
  const f = await fixture()
  const gate = Promise.withResolvers<undefined>()
  const props = peekProps(f, { trashTask: () => gate.promise })
  const rendered = render(<Body store={f.store} props={props} />)
  fireEvent.click(screen.getByRole('button', { name: en['work.task.trash'] }))
  rendered.unmount()
  await act(async () => { gate.resolve(undefined) })
  expect(props.closePeek).not.toHaveBeenCalled()
})

it('offers neither trash nor field editing without the matching capability', async () => {
  const f = await fixture()
  render(<Body store={f.store} props={peekProps(f, {})} />)
  expect(screen.queryByRole('button', { name: en['work.task.trash'] })).toBeNull()
})
