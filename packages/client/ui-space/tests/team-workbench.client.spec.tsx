// @vitest-environment jsdom
/** Logical projects and task navigation reuse real ledger objects and native execution facts. */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createScope } from '@moonweaveai/dsh-scope'
import AgentRegistry, { type Agent } from '@moonweaveai/dsh-agent'
import { Session, SessionId } from '@moonweaveai/dsh-session'
import type { SessionEvent } from '@moonweaveai/dsh-session/types'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { ResourceSnapshot } from '@moonweaveai/dsh-client-resources/client'
import type { ProjectGraphResult } from '@moonweaveai/dsh-project-graph/types'
import type { ProjectObjectiveId, ProjectTeamId } from '@moonweaveai/dsh-space/types'
import { ApprovalRequestId } from '@moonweaveai/dsh-user-approval/types'
import { MessageId } from '@moonweaveai/dsh-llm/brand'
import { InputTriggerController } from '@moonweaveai/dsh-client-ui-input-trigger/client'
import { SessionInputShell } from '@moonweaveai/dsh-client-ui-conversation/src/client/input/facade.ts'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import { SpaceTeamWorkbench } from '../src/client/SpaceTeamWorkbench.tsx'
import { SpaceTaskPeekBody, type SpaceTaskPeekBodyProps } from '../src/client/SpaceTaskPeekBody.tsx'
import { readSpaceTaskPeekId, spaceTaskPeekId } from '../src/client/task-peek.ts'
import { workBreadcrumbs } from '../src/client/work-breadcrumbs.ts'
import { SpaceTeamContext } from '../src/client/SpaceTeamContext.tsx'
import { conversationContextLocation, conversationContextSurface, selectSpaceConversationContext, insertTeamCollaborationReference, teamCollaborationContext } from '../src/client/team-collaboration.ts'
import { createSpaceReferenceSource, parseWorkspaceReferences } from '../src/client/conversation-references.ts'
import { SpaceStructuredPlan } from '../src/client/SpaceStructuredPlan.tsx'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en, zh, type SpaceKey } from '../src/client/locales.ts'
import { api } from './space-api.ts'

// The chart adapter has its own lifecycle and browser interaction suites.
vi.mock('../src/client/SpaceProjectForceGraph.tsx', () => ({ SpaceProjectForceGraph: () => null }))

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { cleanup(); for (const host of hosts.splice(0)) await host.dispose() })
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let value = en[key]
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.replaceAll(`{${name}}`, String(replacement))
  return value
}
type WorkbenchProps = Parameters<typeof SpaceTeamWorkbench>[0]

async function fixture() {
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Research space')
  const spaceId = store.getSnapshot().spaceId!
  const project = await host.space.applyProject({ spaceId, actorId: 'owner', action: 'create', requestId: 'project-a', project: { title: 'Project A', description: 'Check measurements' } })
  const other = await host.space.applyProject({ spaceId, actorId: 'owner', action: 'create', requestId: 'project-b', project: { title: 'Project B', description: 'Publish results' } })
  const task = await host.space.createPage({ spaceId, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '', title: 'Shared task' })
  const independent = await host.space.createPage({ spaceId, kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', text: '', title: 'Independent task' })
  await host.space.relateTask({ taskPageId: task.page.id, actorId: 'owner', requestId: 'relations', expectedRevision: 0, projectIds: [project.projectId, other.projectId] })
  await store.refresh()
  const openTeamCollaboration = vi.fn(async () => {})
  const openPage = vi.fn()
  const openSession = vi.fn()
  const openContentReference = vi.fn(async (_reference: string) => {})
  const shownPeek = createSnapshotStore<PeekId | null>(null)
  const mountedPeeks = createSnapshotStore(0)
  const peeking = {
    peekTask: (taskId: string, tab: 'overview' | 'execution' = 'overview'): void => {
      shownPeek.set(spaceTaskPeekId({ spaceId, actorId: store.getSnapshot().actorId, taskId, tab }))
    },
    reportTaskPeek: (): (() => void) => {
      mountedPeeks.set(mountedPeeks.getSnapshot() + 1)
      return () => { mountedPeeks.set(mountedPeeks.getSnapshot() - 1) }
    },
    closePeek: (): void => { shownPeek.set(null) },
    useTaskPeeks: (selector: (count: number) => boolean) =>
      selector(useSyncExternalStore(listener => mountedPeeks.subscribe(listener), () => mountedPeeks.getSnapshot())),
  }
  function Workbench({ extensions = {}, readGraph }: {
    extensions?: Partial<WorkbenchProps>
    readGraph?: (url: URL) => ResourceSnapshot<ProjectGraphResult>
  }) {
    const props = {
      t, actions: createSpaceActions(store), openTeamCollaboration, openPage, openSession, openContentReference,
      navigate: vi.fn(), humanTask: vi.fn(),
      useSpace: (selector: (state: ReturnType<typeof store.getSnapshot>) => object) =>
        selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())),
      useResource: (address: string) => {
        if (address === '') return { status: 'none' }
        const url = new URL(address)
        if (url.protocol === 'dsh-resource:' && url.hostname === 'project-graph') return readGraph?.(url) ?? { status: 'none' }
        if (url.pathname === '/task') return { status: 'live', value: { kind: 'task', value: host.ctx.teamController.task({
          spaceId, actorId: 'owner', pageId: url.searchParams.get('pageId')! }).task } }
        if (url.pathname === '/activity') return { status: 'live', value: { kind: 'activity', value: host.ctx.teamController.activity({ spaceId, actorId: 'owner' }) } }
        if (url.pathname === '/verification-targets') return { status: 'live', value: { kind: 'verification-targets', value: host.space.verificationTargets(project.projectId, 'owner') } }
        return { status: 'live', value: { kind: 'overview',
          value: host.ctx.teamController.overview({ spaceId, actorId: 'owner' }),
        } }
      },
      ...peeking,
      ...extensions,
    } as WorkbenchProps
    const id = useSyncExternalStore(listener => shownPeek.subscribe(listener), () => shownPeek.getSnapshot())
    const title = id === null ? undefined
      : store.getSnapshot().snapshot?.pages.find(page => page.id === readSpaceTaskPeekId(id).taskId)?.title
    // Stands in for the shell frame: the breadcrumb bar, and the peek host that names its body and offers Close.
    return <>
      <FrameBreadcrumbs store={store} />
      <SpaceTeamWorkbench {...props} />
      {id === null ? null : <div role="dialog" aria-label={title}>
        <button type="button" onClick={peeking.closePeek}>{en['reference.close']}</button>
        <SpaceTaskPeekBody {...props as object as SpaceTaskPeekBodyProps} id={id} />
      </div>}
    </>
  }
  return { host, store, spaceId, project, other, task: task.page, independent: independent.page,
    openTeamCollaboration, openPage, openSession, openContentReference, Workbench }
}

function FrameBreadcrumbs({ store }: { store: SpaceScreenStore }) {
  const [path] = useState(() => workBreadcrumbs({
    screen: { getSnapshot: () => store.getSnapshot(), subscribe: listener => store.subscribe(listener) },
    t, subscribeLocale: () => () => {}, select: (changes) => { store.setTeamSelection(changes) },
  }))
  useEffect(() => path.dispose, [path])
  const crumbs = useSyncExternalStore(listener => path.source.subscribe(listener), () => path.source.getSnapshot())
  return <nav aria-label="breadcrumbs">{crumbs.slice(0, -1).map(crumb => crumb.select === undefined ? null
    : <button key={crumb.id} type="button" onClick={() => { void crumb.select?.() }}>{crumb.label}</button>)}</nav>
}

function showProjects(): void {
  const back = screen.queryByRole('button', { name: en['workbench.projects'] })
  if (back !== null) fireEvent.click(back)
  fireEvent.click(screen.getByRole('tab', { name: en['workbench.projects'] }))
}

function openProject(name = 'Project A'): void {
  showProjects()
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`, 'u') }))
}

function projectSettings(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: en['work.page.more'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: en['workbench.projectSettings'] }))
  return screen.getByRole('dialog', { name: en['workbench.projectSettings'] })
}

function taskPanel(): HTMLElement {
  return screen.getByRole('tabpanel', { name: en['work.page.list'] })
}

function closeTaskSheet(name: string): void {
  fireEvent.click(within(screen.getByRole('dialog', { name })).getByRole('button', { name: en['reference.close'] }))
}

async function acceptedOutput(value: Awaited<ReturnType<typeof fixture>>) {
  const output = await value.host.space.createPage({ spaceId: value.spaceId, title: 'Checked measurements', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Original measurements' })
  await value.host.space.saveTask(value.task.id, 1, { outputPageId: output.page.id })
  await value.host.space.transitionTask(value.task.id, 'queued', 'owner')
  const { run } = await value.host.space.startRun({ taskPageId: value.task.id, ownerPrincipalId: 'owner',
    readablePageIds: [], toolPreset: 'workspace-write' })
  await value.host.space.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: output.page.id,
    revisionId: output.revision.id, version: 'measurement-v1', evidence: 'Retained original measurements' }])
  await value.host.space.submitRun(run.id)
  await value.host.space.acceptRun(run.id, 'owner', 'Compared retained measurements independently')
  return output
}

it('keeps the active run conversation available to the member reviewing its submission', async () => {
  const value = await fixture()
  await value.host.space.transitionTask(value.task.id, 'queued', 'owner')
  const { run } = await value.host.space.startRun({ taskPageId: value.task.id, ownerPrincipalId: 'owner',
    readablePageIds: [], toolPreset: 'workspace-write', hold: true })
  const sessionId = 'retained-evidence-execution'
  await value.host.space.attachRunSession(run.id, sessionId)
  await value.host.space.activateRun(run.id)
  await value.host.space.setRunPhase(run.id, 'running', 'Checking measurements', null)
  await value.store.refresh()
  const accept = vi.spyOn(value.host.api, 'acceptRun')
  expect(await value.store.accept('Checked evidence', value.task.id, run.id)).toBe(false)
  expect(accept).not.toHaveBeenCalled()
  render(<value.Workbench />)
  fireEvent.click(within(taskPanel()).getByRole('button', { name: 'Shared task' }))
  const peek = within(screen.getByRole('dialog', { name: 'Shared task' }))
  expect(peek.getAllByRole('status').some(node => node.textContent === 'Checking measurements')).toBe(true)
  fireEvent.click(peek.getByRole('button', { name: 'Open run' }))
  expect(value.openSession).toHaveBeenLastCalledWith(sessionId)
  await act(async () => {
    await value.host.space.submitRun(run.id)
    await value.store.refresh()
  })
  expect(peek.getAllByRole('status').some(node => node.textContent === en['agent.workspace.phase.submitted'])).toBe(true)
  fireEvent.click(peek.getByRole('button', { name: 'Open run' }))
  expect(value.openSession).toHaveBeenLastCalledWith(sessionId)
  expect(await value.store.accept('Checked prior evidence', value.task.id, 'prior-attempt')).toBe(false)
  expect(accept).not.toHaveBeenCalled()
})

it('opens a newly created task without leaving its project tab', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  openProject()
  fireEvent.click(screen.getByRole('tab', { name: en['work.page.map'] }))
  fireEvent.click(screen.getByRole('button', { name: en['work.page.newTask'] }))
  const form = screen.getByRole('dialog', { name: en['work.page.newTask'] })
  fireEvent.change(within(form).getByRole('textbox', { name: en['work.page.taskTitle'] }), { target: { value: 'Project task' } })
  fireEvent.click(within(form).getByRole('button', { name: en['work.page.createTask'] }))
  expect(await screen.findByRole('dialog', { name: 'Project task' })).toBeTruthy()
  const created = value.host.space.snapshot(value.spaceId).pages.find(page => page.title === 'Project task')
  expect(created?.parentId).toBe(value.project.projectId)
  // The project field of the form links the task, so the project lists it as its primary project.
  expect(value.host.space.projectOverview(value.project.projectId, 'owner').taskIds).toContain(created?.id)
  expect(value.host.space.taskRelations(created!.id, 'owner').primaryProjectId).toBe(value.project.projectId)
  closeTaskSheet('Project task')
  expect(screen.getByRole('tab', { name: en['work.page.map'], selected: true })).toBeTruthy()
})

it('opens the Inbox task form without writing until it is submitted', async () => {
  const value = await fixture()
  const finish = vi.fn()
  render(<value.Workbench extensions={{ finishWorkCreation: finish }} />)
  const before = value.host.space.snapshot(value.spaceId)
  act(() => { value.store.setTeamSelection({ taskCreationRequest: { id: 1, title: 'Draft note' } }) })
  const first = await screen.findByRole('dialog', { name: en['work.page.newTask'] })
  expect(within(first).getByRole('button', { name: en['workbench.projects'] }).textContent).toContain(en['work.page.inboxProject'])
  fireEvent.click(within(first).getByRole('button', { name: en['confirm.cancel'] }))
  expect(finish).toHaveBeenCalledWith(1, true)
  expect(value.host.space.snapshot(value.spaceId).pages).toEqual(before.pages)
  expect(value.host.space.listProjects(value.spaceId, 'owner').some(item => item.purpose === 'inbox')).toBe(false)

  act(() => { value.store.setTeamSelection({ taskCreationRequest: { id: 2, title: 'Persisted note' } }) })
  const second = await screen.findByRole('dialog', { name: en['work.page.newTask'] })
  fireEvent.click(within(second).getByRole('button', { name: en['work.page.createTask'] }))
  expect(await screen.findByRole('dialog', { name: 'Persisted note' })).toBeTruthy()
  const stored = value.host.space.snapshot(value.spaceId)
  const task = stored.pages.find(page => page.title === 'Persisted note')
  const inbox = stored.projects.find(project => project.purpose === 'inbox')
  expect(inbox?.title).toBe(en['work.page.inboxProject'])
  expect(inbox?.taskIds).toEqual([task?.id])
  expect(finish).toHaveBeenCalledWith(2, false)
})

it('names unassessed project health separately from a completed task acceptance', async () => {
  const value = await fixture()
  await acceptedOutput(value)
  await value.store.refresh()
  render(<value.Workbench />)
  openProject()
  const health = screen.getAllByRole('group', { name: en['workbench.projectHealth'] })[0]!
  expect(value.host.space.getPage(value.task.id)?.status).toBe('done')
  const completed = within(screen.getByRole('tabpanel', { name: en['work.page.overview'] })).getByText(en['work.page.done'], { selector: 'span' }).closest('span')
  expect(completed?.querySelector('strong')?.textContent).toBe('1')
  expect(within(health).getByText('Not assessed')).toBeTruthy()
  expect({ english: health.textContent, chinese: zh['workbench.health.unknown'] }).toMatchInlineSnapshot(`
    {
      "chinese": "未评估",
      "english": "Not assessed",
    }
  `)
})

it('opens the selected output revision after the working report changes', async () => {
  const value = await fixture()
  const output = await acceptedOutput(value)
  await value.host.space.appendRevision(output.page.id, output.revision.id,
    { text: 'A later working report' }, { authorPrincipalId: 'owner' })
  await value.store.refresh()
  render(<value.Workbench />)
  openProject()
  const resources = screen.getByRole('region', { name: en['workbench.resources'] })
  fireEvent.click(within(resources).getByRole('button', { name: /Checked measurements/ }))
  await waitFor(() => { expect(value.openContentReference).toHaveBeenCalledTimes(1) })
  expect(value.openContentReference.mock.calls[0]?.[0]).toContain(output.revision.id)
  expect(value.openPage).not.toHaveBeenCalled()
})

it('shows actual human and AI task participation without creating explicit project roles or memberships', async () => {
  const value = await fixture()
  const member = await value.host.space.upsertAgent({ spaceId: value.spaceId, name: 'Current researcher', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const human = await value.host.space.inviteMember(value.spaceId, null, 'Human collaborator', 'member', 'secret')
  await value.host.space.updatePage(value.task.id, { assigneeAgentId: member.id })
  await value.host.space.saveTask(value.task.id, 1, { collaboratorIds: [human.principalId] })
  await value.host.space.transitionTask(value.task.id, 'queued', 'owner')
  const { run } = await value.host.space.startRun({ taskPageId: value.task.id, ownerPrincipalId: member.id,
    readablePageIds: [], toolPreset: 'workspace-write' })
  await value.host.space.submitRun(run.id)
  await value.store.refresh()
  render(<value.Workbench />)
  openProject()
  const people = screen.getByRole('region', { name: en['workbench.peopleAgents'] })
  expect(within(people).getByText('Human collaborator')).toBeTruthy()
  expect(within(people).getByText('Current researcher')).toBeTruthy()
  expect({
    people: screen.getByText('2 participants').textContent,
    actualAgentRole: within(people).getByText('Task assignee · Task executor').textContent,
    humanRole: within(people).getByText('Task collaborator').textContent,
  }).toMatchInlineSnapshot(`
    {
      "actualAgentRole": "Task assignee · Task executor",
      "humanRole": "Task collaborator",
      "people": "2 participants",
    }
  `)
  expect(value.host.space.projectOverview(value.project.projectId, 'owner')).toMatchObject({ memberPersonIds: [], agentBindings: [] })
  await act(async () => {
    await value.host.space.removeMember(value.spaceId, 'owner', member.id)
    await value.host.space.removeMember(value.spaceId, 'owner', human.principalId)
    await value.store.refresh()
  })
  expect(screen.getByText('0 participants')).toBeTruthy()
  expect(within(people).queryByText('Current researcher')).toBeNull()
  expect(within(people).queryByText('Human collaborator')).toBeNull()
})

it('links existing project tasks to new phases and milestones through the plan editor and retains explicit mappings after activation', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  openProject()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.planEdit'] }))
  const dialog = screen.getByRole('dialog', { name: en['workbench.planEdit'] })
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.addPhase'] }))
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.phaseTitle'] }), { target: { value: 'Research phase' } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.addMappedTask'] }))
  expect(screen.queryByRole('menuitem', { name: 'Independent task' })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Shared task' }))
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.addMilestone'] }))
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.milestoneTitle'] }), { target: { value: 'Evidence checked' } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.addMappedTask'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Shared task' }))
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.removeMappedTask'] }))
  expect(within(dialog).getByText(en['workbench.noMappedTasks'])).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.addMappedTask'] }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Shared task' }))
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.planSave'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  const draft = value.host.space.structuredPlan(value.project.projectId, 'owner').versions[0]
  expect(draft?.plan).toMatchObject({ phases: [{ title: 'Research phase', taskIds: [value.task.id] }],
    milestones: [{ title: 'Evidence checked', taskIds: [value.task.id] }] })
  fireEvent.click(screen.getByRole('button', { name: en['workbench.planActivate'] }))
  await waitFor(() => { expect(value.host.space.structuredPlan(value.project.projectId, 'owner').activeVersion).toBe(1) })
  const progress = within(screen.getByRole('region', { name: en['workbench.progress'] }))
  expect(await progress.findByRole('button', { name: /^Evidence checked/u })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Plan versions/u })).toBeNull()
  expect(value.host.space.snapshot(value.spaceId).runs).toHaveLength(0)
})

it('keeps selected milestone acceptance and progress when only the working output changes', async () => {
  const value = await fixture()
  const output = await acceptedOutput(value)
  await value.host.space.applyPlan({ ownerPageId: value.project.projectId, actorId: 'owner', expectedRevision: 0,
    requestId: 'mapped-draft', action: 'create_draft', plan: { goal: 'Review measurements',
      phases: [{ id: 'research', title: 'Research phase', taskIds: [value.task.id], dependsOn: [], acceptance: [] }],
      milestones: [{ id: 'verified', title: 'Evidence checked', phaseId: 'research', taskIds: [], acceptance: [] }],
      acceptanceRules: [], taskBlueprints: [] } })
  await value.host.space.applyPlan({ ownerPageId: value.project.projectId, actorId: 'owner', expectedRevision: 1,
    requestId: 'mapped-activate', action: 'activate' })
  await value.host.space.applyPlan({ ownerPageId: value.project.projectId, actorId: 'owner', expectedRevision: 2,
    requestId: 'mapped-accept', action: 'accept_milestone', milestoneId: 'verified', basis: 'Original evidence checked' })
  await value.store.refresh()
  render(<value.Workbench />)
  openProject()
  expect(screen.getByText('1 / 1 milestone accepted')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^Evidence checked/u }))
  await act(async () => {
    await value.host.space.appendRevision(output.page.id, output.revision.id, { text: 'Revised measurement data' })
    await value.store.refresh()
  })
  expect(screen.getByText('1 / 1 milestone accepted')).toBeTruthy()
  expect(screen.getByText('Original evidence checked')).toBeTruthy()
  expect(value.host.space.structuredPlan(value.project.projectId, 'owner').milestoneAcceptances).toHaveLength(1)
  expect(screen.queryByRole('region', { name: en['teams.group.needsAttention'] })).toBeNull()
})

it('unions expired accepted candidates with disjoint native approval blockers and deduplicates overlapping attention facts', async () => {
  const value = await fixture()
  const output = await acceptedOutput(value)
  await value.host.space.appendRevision(output.page.id, output.revision.id, { text: 'Unreviewed replacement measurements' })
  const agreement = value.host.space.snapshot(value.spaceId).taskMeta.find(item => item.pageId === value.task.id)!
  await value.host.space.saveTask(value.task.id, agreement.revision, { acceptanceCriteria: 'Also verify the additional measurement requirement' })
  await value.host.ctx.plugin(AgentRegistry)
  const member = await value.host.space.upsertAgent({ spaceId: value.spaceId, name: 'Approval worker', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await value.host.space.relateTask({ taskPageId: value.independent.id, actorId: 'owner', requestId: 'approval-project',
    expectedRevision: 0, projectIds: [value.project.projectId] })
  await value.host.space.updatePage(value.independent.id, { assigneeAgentId: member.id })
  await value.host.space.transitionTask(value.independent.id, 'queued', 'owner')
  const { run } = await value.host.space.startRun({ taskPageId: value.independent.id, ownerPrincipalId: member.id,
    actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write', hold: true })
  const session = Session.create(SessionId('mixed-attention-worker'))
  const approvalId = ApprovalRequestId('mixed-attention-approval')
  session.append('approval/asked', { id: approvalId, toolName: 'bash', reason: 'Review the measurement command' })
  const agent: Agent = { id: session.id, session, ctx: value.host.ctx, options: {}, status: 'idle',
    inbox: { nextTurn: [], nextStep: [] } as never,
    send: () => {}, followup: () => {}, steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject: () => {}, cancel: () => {}, runMaintenance: operation => operation(new AbortController().signal),
    whenIdle: async () => {},
  }
  Object.assign(agent, { ctx: createScope(value.host.ctx, agent).ctx })
  await value.host.ctx.agents.register(agent)
  await value.host.space.attachRunSession(run.id, String(session.id))
  await value.host.space.activateRun(run.id)
  await value.store.refresh()
  expect(value.host.space.projectOverview(value.project.projectId, 'owner').attentionTaskIds).toEqual([value.task.id])
  expect(new Set(value.host.ctx.teamController.overview({ spaceId: value.spaceId, actorId: 'owner' }).attentionTaskIds))
    .toEqual(new Set([value.task.id, value.independent.id]))
  render(<value.Workbench />)
  openProject()
  const count = () => within(screen.getByRole('region', { name: en['teams.group.needsAttention'] })).getAllByRole('button').length
  expect(count()).toBe(2)
  expect(within(screen.getByRole('region', { name: en['teams.group.needsAttention'] })).getAllByRole('button')).toHaveLength(2)
  await act(async () => {
    await value.host.space.setRunPhase(run.id, 'waiting', 'Waiting for input', null)
    await value.store.refresh()
  })
  expect(new Set(value.host.space.projectOverview(value.project.projectId, 'owner').attentionTaskIds))
    .toEqual(new Set([value.task.id, value.independent.id]))
  expect(count()).toBe(2)
  await act(async () => {
    session.append('approval/decided', { id: approvalId, outcome: 'allowed-once' })
    await value.host.space.setRunPhase(run.id, 'running', 'Continuing', null)
    await value.store.refresh()
  })
  expect(count()).toBe(1)
})

it('keeps the task list mounted and preserves pinned collaboration across project navigation', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  openProject('Project B')
  const settings = projectSettings()
  fireEvent.click(within(settings).getByRole('button', { name: en['workbench.pin'] }))
  fireEvent.click(within(settings).getByRole('button', { name: en['workbench.openAI'] }))
  expect(value.openTeamCollaboration).toHaveBeenCalledWith(undefined)
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: en['workbench.viewTasks'] }))
  expect(within(taskPanel()).queryByRole('button', { name: 'Independent task' })).toBeNull()
  const row = within(taskPanel()).getByRole('button', { name: 'Shared task' })
  fireEvent.click(row)
  expect(screen.getByRole('dialog', { name: 'Shared task' })).toBeTruthy()
  await act(async () => {
    await value.host.space.recordTeamActivity(value.spaceId, 'owner', 'edit', value.project.projectId, 'Background update')
    await value.store.refresh()
  })
  expect(screen.getByRole('dialog', { name: 'Shared task' })).toBeTruthy()
  closeTaskSheet('Shared task')
  expect(within(taskPanel()).getByRole('button', { name: 'Shared task' })).toBe(row)
  expect(Object.values(value.store.getSnapshot().teamWorkbenches ?? {})[0]?.aiBinding)
    .toEqual({ mode: 'pinned', type: 'project', id: value.other.projectId })
  expect(value.host.space.snapshot(value.spaceId).runs).toHaveLength(0)
})


it('opens the project sheet only for an explicit, one-time creation request', async () => {
  const value = await fixture()
  const finish = vi.fn()
  const initial = value.host.space.snapshot(value.spaceId)
  const ordinary = render(<value.Workbench />)
  expect(screen.queryByRole('dialog', { name: en['workbench.newProject'] })).toBeNull()
  ordinary.unmount()

  value.store.setTeamSelection({ projectCreationRequest: 1 })
  const requested = render(<value.Workbench extensions={{ finishWorkCreation: finish }} />)
  expect(screen.getByRole('dialog', { name: en['workbench.newProject'] })).toBeTruthy()
  expect(value.host.space.snapshot(value.spaceId).pages).toEqual(initial.pages)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: en['workbench.newProject'] })).toBeNull()
  expect(finish).toHaveBeenCalledWith(1, true)
  expect(value.host.space.snapshot(value.spaceId).pages).toEqual(initial.pages)
  expect(screen.getByRole('tab', { name: en['teams.tasks'], selected: true })).toBeTruthy()
  requested.unmount()

  render(<value.Workbench extensions={{ finishWorkCreation: finish }} />)
  expect(screen.queryByRole('dialog', { name: en['workbench.newProject'] })).toBeNull()
  act(() => { value.store.setTeamSelection({ projectCreationRequest: 2 }) })
  const sheet = screen.getByRole('dialog', { name: en['workbench.newProject'] })
  fireEvent.change(within(sheet).getByRole('textbox', { name: en['workbench.projectTitle'] }), { target: { value: 'Palette project' } })
  fireEvent.click(within(sheet).getByRole('button', { name: en['work.project.createAction'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: en['workbench.newProject'] })).toBeNull() })
  expect(finish).toHaveBeenCalledWith(2, false)
  expect(value.host.space.listProjects(value.spaceId, 'owner').some(item => item.title === 'Palette project')).toBe(true)
})

it('creates a project without mounts and autosaves its objective through the same durable identity', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  showProjects()
  const count = value.host.space.snapshot(value.spaceId).pages.length
  fireEvent.click(screen.getByRole('button', { name: en['workbench.newProject'] }))
  const dialog = screen.getByRole('dialog', { name: en['workbench.newProject'] })
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.projectTitle'] }), { target: { value: 'Mount-free research' } })
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.projectGoal'] }), { target: { value: 'Assess the evidence' } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['work.project.createAction'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  const created = value.host.space.listProjects(value.spaceId, 'owner').find(project => project.title === 'Mount-free research')!
  expect(created.resourceRefs).toEqual([])
  expect(value.host.space.snapshot(value.spaceId).mounts).toEqual([])
  expect(value.host.space.snapshot(value.spaceId).pages).toHaveLength(count + 1)
  const goal = screen.getByRole('textbox', { name: en['workbench.projectGoal'] })
  fireEvent.change(goal, { target: { value: 'Retain checked observations' } }); fireEvent.blur(goal)
  await waitFor(() => { expect(value.host.space.listProjects(value.spaceId, 'owner').find(project => project.projectId === created.projectId)?.description).toBe('Retain checked observations') })
  await waitFor(() => { expect(value.store.hasUnsavedChanges()).toBe(false) })
})

it('reconfirms a folder binding on the current project revision without creating a duplicate project', async () => {
  const value = await fixture()
  const mount = await value.host.space.attachMount(value.spaceId, 'test-directory', 'Research files', null)
  await value.store.refresh()
  const applyProject = value.host.api.applyProject
  const calls: Parameters<SpaceApi['applyProject']>[0][] = []
  let advanceRevision = true
  value.host.api.applyProject = async (request) => {
    calls.push(request)
    if (request.action === 'bind_resource' && request.projectId !== undefined && advanceRevision) {
      advanceRevision = false
      await value.host.space.applyProject({ spaceId: value.spaceId, actorId: 'owner', projectId: request.projectId,
        action: 'update', requestId: 'concurrent-project-edit', expectedRevision: 1, project: { title: 'Revised research' } })
    }
    return applyProject(request)
  }
  render(<value.Workbench />)
  showProjects()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.newProject'] }))
  const dialog = screen.getByRole('dialog', { name: en['workbench.newProject'] })
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.projectTitle'] }), { target: { value: 'Research project' } })
  fireEvent.change(within(dialog).getByRole('combobox', { name: en['work.project.folder'] }), { target: { value: mount.id } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['work.project.createAction'] }))
  const confirm = await within(dialog).findByRole('button', { name: en['work.project.attachLatest'] }, { timeout: 15000 })
  expect(within(dialog).getByRole('alert').textContent).toContain('Revised research')
  expect(calls.map(request => request.action)).toEqual(['create', 'bind_resource'])
  fireEvent.click(confirm)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() }, { timeout: 15000 })
  expect(calls.map(request => request.action)).toEqual(['create', 'bind_resource', 'bind_resource'])
  expect(calls[1]).toMatchObject({ expectedRevision: 1 })
  expect(calls[2]).toMatchObject({ expectedRevision: 2, projectId: calls[1]?.projectId })
  expect(calls[1]?.requestId).not.toBe(calls[2]?.requestId)
  expect(calls[2]?.resource?.id).toBe(calls[1]?.resource?.id)
  const projects = value.host.space.listProjects(value.spaceId, 'owner')
  expect(projects).toHaveLength(3)
  expect(projects.find(item => item.title === 'Revised research')?.resourceRefs).toMatchObject([{ objectId: mount.id, type: 'mount' }])
})

it('recognizes a retained folder binding after its response was lost', async () => {
  const value = await fixture()
  const mount = await value.host.space.attachMount(value.spaceId, 'test-directory', 'Research files', null)
  await value.store.refresh()
  const applyProject = value.host.api.applyProject
  const bindProject = vi.fn(async (request: Parameters<SpaceApi['applyProject']>[0]) => {
    const result = await applyProject(request)
    if (request.action === 'bind_resource' && result.ok) throw new Error('Lost binding response')
    return result
  })
  value.host.api.applyProject = bindProject
  render(<value.Workbench />)
  showProjects()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.newProject'] }))
  const dialog = screen.getByRole('dialog', { name: en['workbench.newProject'] })
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.projectTitle'] }), { target: { value: 'Research project' } })
  fireEvent.change(within(dialog).getByRole('combobox', { name: en['work.project.folder'] }), { target: { value: mount.id } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['work.project.createAction'] }))
  const retry = await within(dialog).findByRole('button', { name: en['editor.retry'] }, { timeout: 15000 })
  await waitFor(() => { expect(retry).toHaveProperty('disabled', false) }, { timeout: 15000 })
  fireEvent.click(retry)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() }, { timeout: 15000 })
  expect(bindProject.mock.calls.map(([request]) => request.action)).toEqual(['create', 'bind_resource'])
  const project = value.host.space.listProjects(value.spaceId, 'owner').find(item => item.title === 'Research project')
  expect(project?.resourceRefs).toMatchObject([{ objectId: mount.id, type: 'mount' }])
})

it('starts a bound project Agent, opens its native Session and adopts the selected draft rows', async () => {
  const value = await fixture()
  const member = await value.host.space.upsertAgent({ spaceId: value.spaceId, name: 'Planner',
    duty: 'Plan research', instructions: '', modelId: 'provider/model', toolPreset: 'workspace-write',
    mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await value.store.refresh()
  const startProjectPlanning = vi.fn<NonNullable<WorkbenchProps['startProjectPlanning']>>(async (request) => {
    await value.host.space.applyPlan({ ownerPageId: request.projectId, actorId: 'owner', requestId: request.requestId,
      expectedRevision: 0, action: 'create_draft', plan: { goal: 'Analyze research data', phases: [],
        milestones: [{ id: 'measure', title: 'Measure observations', phaseId: null, acceptance: [], taskIds: [] }],
        acceptanceRules: [], taskBlueprints: [
          { id: 'check', title: 'Check the dataset', objective: 'Find missing readings', acceptance: ['Report missing readings'], milestoneId: 'measure' },
          { id: 'summarize', title: 'Summarize assumptions', objective: 'Retain evidence', acceptance: [] },
        ],
      } })
    await value.store.refresh()
    return { sessionId: 'planning-session' }
  })
  const adoptProjectPlan = vi.fn<NonNullable<WorkbenchProps['adoptProjectPlan']>>(async (request) => {
    await value.host.space.applyPlan({ ownerPageId: request.projectId, actorId: 'owner', requestId: request.requestId,
      expectedRevision: request.expectedRevision, action: 'adopt_draft', selection: {
        draftVersion: request.draftVersion, milestoneIds: request.milestoneIds, taskBlueprintIds: request.taskBlueprintIds,
      } })
    await value.store.refresh()
  })
  render(<value.Workbench extensions={{ startProjectPlanning, adoptProjectPlan }} />)
  showProjects()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.newProject'] }))
  const dialog = screen.getByRole('dialog', { name: en['workbench.newProject'] })
  expect(within(dialog).getByRole('switch', { name: en['work.project.autoPlan'] }).getAttribute('aria-checked')).toBe('true')
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.projectTitle'] }), { target: { value: 'Kickoff project' } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['work.project.createAction'] }))
  const session = await screen.findByRole('button', { name: en['work.project.openPlanningSession'] })
  const project = value.host.space.listProjects(value.spaceId, 'owner').find(item => item.title === 'Kickoff project')!
  expect(project.agentBindings.map(binding => binding.agentId)).toContain(member.id)
  expect(startProjectPlanning).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    projectId: project.projectId,
    agentId: member.id,
  }))
  fireEvent.click(session)
  expect(value.openSession).toHaveBeenCalledExactlyOnceWith('planning-session')
  const milestone = screen.getByRole('checkbox', { name: 'Measure observations' })
  const linked = screen.getByRole('checkbox', { name: /Check the dataset/ })
  const standalone = screen.getByRole('checkbox', { name: /Summarize assumptions/ })
  fireEvent.click(milestone)
  expect(linked.matches(':disabled')).toBe(true)
  expect(linked.matches(':checked')).toBe(false)
  expect(standalone.matches(':checked')).toBe(true)
  fireEvent.click(milestone)
  expect(linked.matches(':checked')).toBe(true)
  fireEvent.click(standalone)
  fireEvent.click(screen.getByRole('button', { name: en['work.project.applyPlan'] }))
  await waitFor(() => { expect(value.host.space.structuredPlan(project.projectId, 'owner').activeVersion).toBe(2) })
  const adopted = value.host.space.projectOverview(project.projectId, 'owner')
  expect(adopted.taskIds.map(id => value.host.space.getPage(id)?.title)).toEqual(['Check the dataset'])
  expect(adopted.milestones[0]?.taskIds).toEqual(adopted.taskIds)
  expect(value.host.space.snapshot(value.spaceId).taskMeta.find(task => task.pageId === adopted.taskIds[0]))
    .toMatchObject({ objective: 'Find missing readings', acceptanceCriteria: 'Report missing readings' })
  expect(adoptProjectPlan).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    projectId: project.projectId, expectedRevision: 1, draftVersion: 1, milestoneIds: ['measure'], taskBlueprintIds: ['check'],
  }))
  fireEvent.click(screen.getByRole('button', { name: en['workbench.viewTasks'] }))
  fireEvent.click(within(taskPanel()).getByRole('button', { name: 'Check the dataset' }))
  const milestones = await screen.findByRole('region', { name: en['work.task.projectMilestones'] })
  expect(within(milestones).getByText('Kickoff project')).toBeTruthy()
  expect(within(milestones).getByText('Measure observations')).toBeTruthy()
  expect(within(milestones).getByText(en['work.task.milestoneLinked'])).toBeTruthy()
  expect(within(milestones).queryByRole('button', { name: en['workbench.planEdit'] })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: en['work.page.taskPlanRun'] }))
  const taskPlan = screen.getByRole('region', { name: en['work.task.formalPlan'] })
  expect(within(taskPlan).getByText(en['work.task.noFormalPlan'])).toBeTruthy()
})

it('archives a selected project and restores it through the undo notification', async () => {
  const value = await fixture()
  const archiveProject = vi.fn<NonNullable<WorkbenchProps['archiveProject']>>(async (id, archived) => {
    const current = value.host.space.projectOverview(id, 'owner')
    await value.host.space.applyProject({ spaceId: value.spaceId, actorId: 'owner', projectId: id, requestId: String(archived),
      expectedRevision: current.revision, action: archived ? 'archive' : 'restore' })
    await value.store.refresh()
  })
  value.store.setTeamSelection({ mode: 'projects', projectId: value.project.projectId })
  render(<value.Workbench extensions={{ archiveProject }} />)
  openProject()
  const dialog = projectSettings()
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.archive'] }))
  fireEvent.click(await screen.findByRole('button', { name: en['work.project.undo'] }))
  await waitFor(() => { expect(value.host.space.projectOverview(value.project.projectId, 'owner').status).toBe('active') })
  expect(archiveProject.mock.calls).toEqual([[value.project.projectId, true], [value.project.projectId, false]])
})

it('restores a task on retry while the Space readback is still pending', async () => {
  const value = await fixture()
  const readback = Promise.withResolvers<undefined>()
  const waiting = Promise.withResolvers<undefined>()
  const watchMount = value.host.api.watchMount
  let pauseReadback = false
  value.host.api.watchMount = async (request) => {
    if (pauseReadback) {
      waiting.resolve(undefined)
      await readback.promise
    }
    return watchMount(request)
  }
  const trashTask: NonNullable<WorkbenchProps['trashTask']> = id =>
    value.store.updateTaskLifecycle(id, () => value.host.space.trashPage(id))
  const untrashTask = vi.fn<NonNullable<WorkbenchProps['untrashTask']>>(id =>
    value.store.updateTaskLifecycle(id, () => value.host.space.untrashPage(id)))
    .mockRejectedValueOnce(new Error('Restoring this task failed'))
  const purgeTask = vi.fn<NonNullable<WorkbenchProps['purgeTask']>>(id =>
    value.store.updateTaskLifecycle(id, async () => { await value.host.space.deletePage(id); return null }))
  value.store.setTeamSelection({ mode: 'tasks' })
  render(<value.Workbench extensions={{ trashTask, untrashTask, purgeTask }} />)
  fireEvent.click(within(taskPanel()).getByRole('button', { name: value.task.title }))
  fireEvent.click(screen.getByRole('button', { name: en['work.task.trash'] }))
  fireEvent.click(await screen.findByRole('button', { name: 'Trash (1)' }))
  const trash = screen.getByRole('main')
  expect(within(trash).getByText(value.task.title)).toBeTruthy()
  const restore = within(trash).getByRole('button', { name: en['work.task.restore'] })
  fireEvent.click(restore)
  expect((await within(trash).findByRole('alert')).textContent).toContain('Restoring this task failed')
  expect(restore).toHaveProperty('disabled', false)
  expect(value.host.space.getPage(value.task.id)?.lifecycle).toBe('trashed')
  pauseReadback = true
  try {
    fireEvent.click(restore)
    await waiting.promise
    expect(await within(trash).findByText(en['work.task.trashEmpty'])).toBeTruthy()
    expect(value.host.space.getPage(value.task.id)?.lifecycle).toBe('active')
    expect(purgeTask).not.toHaveBeenCalled()
  } finally {
    pauseReadback = false
    readback.resolve(undefined)
    await act(async () => { await value.store.refresh() })
  }
})

it('drops the inspected task and its expanded neighborhood after trashing from the project graph', async () => {
  const value = await fixture()
  const access = { spaceId: value.spaceId, projectId: value.project.projectId, actorId: 'owner' }
  const graph = value.host.ctx.projectGraph
  const overview = await graph.overview(access)
  const node = overview.nodes.find(item => item.kind === 'task' && item.entityId === value.task.id)
  if (node === undefined) throw new Error('The project graph has no linked task')
  const neighborhood = await graph.expand(access, { focus: node.id, depth: 1, direction: 'both' })
  const details = await graph.inspect(access, { nodeId: node.id })
  const retiredNodeQueries: string[] = []
  let visibleOverview = overview
  const readGraph = vi.fn((url: URL): ResourceSnapshot<ProjectGraphResult> => {
    const expands = url.searchParams.has('focus')
    const inspects = url.searchParams.has('nodeId')
    const page = value.store.getSnapshot().snapshot?.pages.find(item => item.id === value.task.id)
    if ((expands || inspects) && page?.lifecycle === 'trashed') {
      retiredNodeQueries.push(url.href)
      return { status: 'failed', value: undefined,
        failure: new RemoteError('project-graph/failure', 'The graph node is unavailable.', { kind: 'NOT_FOUND' }) }
    }
    return { status: 'live', value: expands ? neighborhood : inspects ? details : visibleOverview, failure: undefined }
  })
  const trashTask: NonNullable<WorkbenchProps['trashTask']> = id =>
    value.store.updateTaskLifecycle(id, () => value.host.space.trashPage(id))
  value.store.setTeamSelection({ mode: 'projects', projectId: value.project.projectId })
  render(<value.Workbench extensions={{ trashTask }} readGraph={readGraph} />)
  openProject()
  fireEvent.click(screen.getByRole('tab', { name: en['work.page.graph'] }))
  const picker = screen.getByRole('combobox', { name: en['projectGraph.items'] })
  fireEvent.change(picker, { target: { value: node.id } })
  fireEvent.click(screen.getByRole('button', { name: en['projectGraph.expand'] }))
  expect(screen.getByRole('button', { name: en['work.graph.collapse'] })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projectMap.openTask'] }))
  const drawer = screen.getByRole('dialog', { name: value.task.title })
  fireEvent.click(within(drawer).getByRole('button', { name: en['work.task.trash'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: value.task.title })).toBeNull() })
  expect(value.host.space.getPage(value.task.id)?.lifecycle).toBe('trashed')
  expect(picker).toHaveProperty('value', '')
  expect(within(picker).queryByRole('option', { name: `${value.task.title} · ${en['projectGraph.kind.task']}` })).toBeNull()
  expect(screen.queryByRole('button', { name: en['work.graph.collapse'] })).toBeNull()
  expect(screen.queryByRole('button', { name: en['reference.retry'] })).toBeNull()
  expect(retiredNodeQueries).toEqual([])
  visibleOverview = await graph.overview(access)
  expect(visibleOverview.nodes.some(item => item.id === node.id)).toBe(false)
  await act(async () => { await value.store.refresh() })
  expect(screen.getByRole('combobox', { name: en['projectGraph.items'] })).toBe(picker)
  await act(async () => {
    await value.host.space.untrashPage(value.task.id)
    visibleOverview = await graph.overview(access)
    await value.store.refresh()
  })
  expect(within(picker).getByRole('option', { name: `${value.task.title} · ${en['projectGraph.kind.task']}` })).toBeTruthy()
  expect(picker).toHaveProperty('value', '')
  expect(screen.queryByRole('button', { name: en['work.graph.collapse'] })).toBeNull()
})

it('retains project edits across navigation and retries an uncertain acknowledgment without duplicating the mutation', async () => {
  const value = await fixture()
  let loseAcknowledgment = true
  const requests: Parameters<SpaceApi['applyProject']>[0][] = []
  const store = new SpaceScreenStore({ ...value.host.api, applyProject: async (request) => {
    requests.push(request)
    const result = await value.host.api.applyProject(request)
    if (loseAcknowledgment) { loseAcknowledgment = false; throw new Error('Connection closed after commit') }
    return result
  } })
  await store.refresh()
  store.editTeamProject(value.project.projectId, { description: 'Persist this edit' })
  expect(await store.saveTeamProject(value.project.projectId)).toBe(false)
  const key = JSON.stringify([value.spaceId, 'owner', value.project.projectId])
  expect(store.getSnapshot().teamProjectDrafts?.[key]).toMatchObject({ status: 'error', fields: { description: 'Persist this edit' } })
  store.setTeamSelection({ projectId: value.other.projectId })
  await store.refresh()
  expect(store.hasUnsavedChanges()).toBe(true)
  expect(await store.saveTeamProject(value.project.projectId)).toBe(true)
  expect(requests).toHaveLength(2)
  expect(requests[1]).toEqual(requests[0])
  expect(value.host.space.listProjects(value.spaceId, 'owner')
    .find(project => project.projectId === value.project.projectId)?.revision).toBe(value.project.revision + 1)
  expect(store.getSnapshot().teamProjectDrafts?.[key]).toBeUndefined()
})

it('edits, activates, and accepts a formal plan without creating task runs or rewriting prior versions', async () => {
  const value = await fixture()
  function Plan() {
    const state = useSyncExternalStore(listener => value.store.subscribe(listener), () => value.store.getSnapshot())
    return <SpaceStructuredPlan ownerPageId={value.project.projectId} defaultGoal="Review measurements" editable t={t}
      actions={createSpaceActions(value.store)}
      state={state.snapshot?.structuredPlans.find(plan => plan.ownerPageId === value.project.projectId)} />
  }
  render(<Plan />)
  fireEvent.click(screen.getByRole('button', { name: /formal plan/u }))
  const dialog = screen.getByRole('dialog', { name: en['workbench.planEdit'] })
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.addPhase'] }))
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.phaseTitle'] }), { target: { value: 'Verify' } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.addMilestone'] }))
  expect(within(dialog).queryByRole('textbox', { name: en['workbench.phaseTitle'] })).toBeNull()
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.milestoneTitle'] }), { target: { value: 'Measurements checked' } })
  fireEvent.click(within(dialog).getByRole('button', { name: /Verify/u }))
  expect(within(dialog).queryByRole('textbox', { name: en['workbench.milestoneTitle'] })).toBeNull()
  expect(within(dialog).getByRole('textbox', { name: en['workbench.phaseTitle'] })).toHaveProperty('value', 'Verify')
  fireEvent.click(within(dialog).getByRole('button', { name: en['workbench.planSave'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(value.host.space.structuredPlan(value.project.projectId, 'owner').activeVersion).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.planActivate'] }))
  await waitFor(() => { expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('0') })
  fireEvent.click(screen.getByRole('button', { name: /Measurements checked/u }))
  fireEvent.click(screen.getByRole('button', { name: en['native.manualAcceptance'] }))
  const acceptance = screen.getByRole('form', { name: en['workbench.acceptMilestone'] })
  fireEvent.change(within(acceptance).getByRole('textbox', { name: en['workbench.acceptBasis'] }), { target: { value: 'Compared the original data' } })
  fireEvent.click(within(acceptance).getByRole('button', { name: en['workbench.acceptMilestone'] }))
  await waitFor(() => { expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1') })
  const plan = value.host.space.structuredPlan(value.project.projectId, 'owner')
  expect(plan.versions).toHaveLength(1)
  expect(plan.milestoneAcceptances[0]?.basis).toBe('Compared the original data')
  expect(value.host.space.snapshot(value.spaceId).runs).toHaveLength(0)
})

it('saves input entered while the acknowledged project revision is still refreshing', async () => {
  const value = await fixture()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const requests: Parameters<SpaceApi['applyProject']>[0][] = []
  let pauseRefresh = false
  const store = new SpaceScreenStore({ ...value.host.api,
    applyProject: async (request) => { requests.push(request); return value.host.api.applyProject(request) },
    snapshot: async (request) => {
      if (pauseRefresh) { pauseRefresh = false; entered.resolve(undefined); await release.promise }
      return value.host.api.snapshot(request)
    },
  })
  await store.refresh()
  pauseRefresh = true
  store.editTeamProject(value.project.projectId, { title: 'Acknowledged title' })
  const write = store.saveTeamProject(value.project.projectId)
  try {
    await entered.promise
    store.editTeamProject(value.project.projectId, { description: 'Newer objective' })
  } finally { release.resolve(undefined) }
  expect(await write).toBe(true)
  expect(requests.map(request => request.expectedRevision)).toEqual([value.project.revision, value.project.revision + 1])
  expect(value.host.space.listProjects(value.spaceId, 'owner').find(project => project.projectId === value.project.projectId))
    .toMatchObject({ title: 'Acknowledged title', description: 'Newer objective' })
})

it('keeps project counts and filtered task groups complete beyond the first five native approval blockers', async () => {
  const value = await fixture()
  await value.host.ctx.plugin(AgentRegistry)
  const member = await value.host.space.upsertAgent({ spaceId: value.spaceId, name: 'Measurements reviewer',
    duty: 'Review measurements', instructions: '', modelId: 'provider/model', toolPreset: 'workspace-write',
    mayOwnTasks: true, avatar: { kind: 'monogram' } })
  const blocked: { taskId: string; session: Session; approvalIds: ReturnType<typeof ApprovalRequestId>[] }[] = []
  for (let index = 0; index < 6; index++) {
    const task = await value.host.space.createPage({ spaceId: value.spaceId, kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', text: '', title: `Approval task ${index}`, assigneeAgentId: member.id })
    await value.host.space.transitionTask(task.page.id, 'queued', 'owner')
    const { run } = await value.host.space.startRun({ taskPageId: task.page.id, ownerPrincipalId: member.id,
      actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write', hold: true })
    const session = Session.create(SessionId(`native-approval-${index}`))
    const approvalIds = [ApprovalRequestId(`approval-${index}`)]
    if (index === 0) approvalIds.push(ApprovalRequestId('second-approval-on-same-task'))
    for (const id of approvalIds) session.append('approval/asked', { id, toolName: 'bash', reason: 'Review the measurement command' })
    // Execution is idle in this fixture; the real registry and Session log supply native approval facts.
    const agent: Agent = { id: session.id, session, ctx: value.host.ctx, options: {}, status: 'idle',
      inbox: { nextTurn: [], nextStep: [] } as never,
      send: () => {}, followup: () => {}, steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
      inject: () => {}, cancel: () => {}, runMaintenance: task => task(new AbortController().signal),
      whenIdle: async () => {},
    }
    Object.assign(agent, { ctx: createScope(value.host.ctx, agent).ctx })
    await value.host.ctx.agents.register(agent)
    await value.host.space.attachRunSession(run.id, String(session.id))
    await value.host.space.activateRun(run.id)
    blocked.push({ taskId: task.page.id, session, approvalIds })
  }
  const overview = value.host.ctx.teamController.overview({ spaceId: value.spaceId, actorId: 'owner' })
  const group = overview.groups.find(group => group.group === 'needsAttention')!
  expect(group.items).toHaveLength(5)
  expect(group.total).toBe(6)
  expect(new Set(overview.attentionTaskIds)).toEqual(new Set(blocked.map(item => item.taskId)))
  const excluded = blocked.find(task => !group.items.some(item => item.id === task.taskId))!
  await value.host.space.relateTask({ taskPageId: excluded.taskId, actorId: 'owner', expectedRevision: 0,
    requestId: 'blocked-project-link', projectIds: [value.project.projectId] })
  await value.store.refresh()
  render(<value.Workbench />)
  openProject()
  const attention = screen.getByRole('region', { name: en['teams.group.needsAttention'] })
  expect(within(attention).getAllByRole('button')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: en['workbench.viewTasks'] }))
  const taskName = value.host.space.getPage(excluded.taskId)!.title
  const attentionGroup = within(taskPanel()).getByRole('region', { name: en['work.page.risk'] })
  expect(within(attentionGroup).getByRole('button', { name: new RegExp(taskName, 'u') })).toBeTruthy()
  for (const id of excluded.approvalIds) excluded.session.append('approval/decided', { id, outcome: 'allowed-once' })
  await act(async () => { await value.store.refresh() })
  const refreshed = value.host.ctx.teamController.overview({ spaceId: value.spaceId, actorId: 'owner' })
  expect(refreshed.attentionTaskIds).not.toContain(excluded.taskId)
  expect(refreshed.attentionTaskIds).toHaveLength(5)
  expect(refreshed.groups.find(group => group.group === 'needsAttention')?.total).toBe(5)
  expect(within(taskPanel()).queryByRole('region', { name: en['work.page.risk'] })).toBeNull()
  openProject()
  expect(screen.queryByRole('region', { name: en['teams.group.needsAttention'] })).toBeNull()
})

it('keeps separate project and task searches while a project opens its scoped task list', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  const taskSearch = screen.getByRole('textbox', { name: en['workbench.searchTasks'] })
  fireEvent.change(taskSearch, { target: { value: 'Independent' } })
  expect(within(taskPanel()).queryByRole('button', { name: 'Shared task' })).toBeNull()
  showProjects()
  const projectSearch = screen.getByRole('textbox', { name: en['workbench.searchProjects'] })
  fireEvent.change(projectSearch, { target: { value: 'Project B' } })
  fireEvent.click(screen.getByRole('button', { name: /^Project B/u }))
  fireEvent.click(screen.getByRole('button', { name: en['workbench.viewTasks'] }))
  expect(screen.getByRole('textbox', { name: en['workbench.searchTasks'] })).toHaveProperty('value', '')
  expect(within(taskPanel()).getByRole('button', { name: 'Shared task' })).toBeTruthy()
  expect(within(taskPanel()).queryByRole('button', { name: 'Independent task' })).toBeNull()
  showProjects()
  expect(screen.getByRole('textbox', { name: en['workbench.searchProjects'] })).toHaveProperty('value', 'Project B')
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  fireEvent.change(screen.getByRole('combobox', { name: en['workbench.projects'] }), { target: { value: '' } })
  expect(within(taskPanel()).getByRole('button', { name: 'Independent task' })).toBeTruthy()
})


it('offers following and pinned discussion context, adds it explicitly, and logs permission-checked contents through normal submission', async () => {
  const value = await fixture()
  const session = Session.create(SessionId('team-context'))
  const committed: SessionEvent<'user/message'>[] = []
  const source = createSpaceReferenceSource({ section: 'Workspace', earlier: 'Earlier', invalid: 'Invalid', nonText: 'Open the source',
    candidates: query => value.host.ctx.spaceController.referenceCandidates({ actorId: 'owner', query }),
    resolve: reference => value.host.ctx.spaceController.resolveContentReference({ actorId: 'owner', reference }),
    open: async () => {}, reportError: (error) => { throw error },
  })
  const controller = new InputTriggerController({ actx: value.host.ctx, sessionId: session.id,
    roster: { all: () => [source], sources: trigger => trigger === '@' ? [source] : [] } })
  const input = new SessionInputShell({ actx: value.host.ctx, inputTriggers: () => controller,
    defaultSink: async (text) => {
      committed.push(session.append('user/message', { id: MessageId('team-context-message'), role: 'user',
        content: [{ type: 'text', text }], source: { kind: 'user' } }, { surfaceOp: 'append' }))
      return { kind: 'success' }
    },
    commandAttachments: { serialize: async () => [], release: () => {}, unsupportedNotice: token => token },
  })
  try {
    input.setDraft('Review this project ')
    value.store.setTeamSelection({ mode: 'projects', projectId: value.project.projectId })
    function Context() {
      return <SpaceTeamContext {...{
        sessionId: session.id, t,
        useSpace: (selector: (state: ReturnType<typeof value.store.getSnapshot>) => object) =>
          selector(useSyncExternalStore(listener => value.store.subscribe(listener), () => value.store.getSnapshot())),
        useTeamAssistant: (selector: (state: { sessionId: string; spaceId: string; actorId: string }) => object) =>
          selector({ sessionId: String(session.id), spaceId: value.spaceId, actorId: 'owner' }),
        addContext: context => insertTeamCollaborationReference(input, context), dismiss: vi.fn(),
      } as Parameters<typeof SpaceTeamContext>[0]} />
    }
    render(<Context />)
    expect(screen.getByText('Project A')).toBeTruthy()
    expect(input.draftSnapshot.references).toHaveLength(0)
    await act(async () => { value.store.setTeamSelection({ projectId: value.other.projectId }) })
    expect(screen.getByText('Project B')).toBeTruthy()
    await act(async () => { value.store.setTeamSelection({ aiBinding: { mode: 'pinned', type: 'project', id: value.other.projectId },
      mode: 'tasks', taskId: value.independent.id }) })
    expect(screen.getByText('Project B')).toBeTruthy()
    expect(screen.getByText(en['workbench.pinned'])).toBeTruthy()
    expect(committed).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: en['workbench.addContext'] }))
    expect(input.draftSnapshot.text.startsWith('Review this project ')).toBe(true)
    expect(input.draftSnapshot.references).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en['workbench.addContext'] }))
    expect(input.draftSnapshot.references).toHaveLength(1)
    expect(committed).toHaveLength(0)
    input.submit()
    await waitFor(() => { expect(committed).toHaveLength(1) })
    const content = committed[0]!.data.content
    expect(content[0]?.type).toBe('text')
    if (content[0]?.type !== 'text') throw new Error('Expected serialized context text')
    expect(content[0].text).toContain('Project B')
    expect(content[0].text).toContain('Current project metadata (separate from document revision)')
    expect(content[0].text).toContain('Publish results')
    const fixedReference = parseWorkspaceReferences(content[0].text)[0]!.ref
    expect(await source.codec!.serialize(fixedReference, AbortSignal.timeout(5000))).not.toContain('Current project metadata')
    expect(value.host.space.snapshot(value.spaceId).runs).toHaveLength(0)
    await act(async () => { value.store.setTeamSelection({ aiBinding: { mode: 'follow' } }) })
    expect(screen.getByText('Independent task')).toBeTruthy()
    expect(teamCollaborationContext({ ...value.store.getSnapshot(), snapshot: null })).toBeNull()
  } finally { input.dispose(); controller.dispose() }
})


it('selects only location metadata for following and pinned project/task assistant conversations', async () => {
  const value = await fixture()
  await value.host.space.relateTask({ taskPageId: value.task.id, actorId: 'owner', requestId: 'primary-project', expectedRevision: 1,
    primaryProjectId: value.project.projectId })
  await value.store.refresh()
  const select = vi.fn(async (request: { sessionId: string; spaceId: string; projectId: string | null; pageId: string | null }) =>
    ({ ok: true as const, value: request }))
  const prepare = (sessionId: string, subagent = false) => selectSpaceConversationContext({ screen: value.store.getSnapshot(),
    sessionId, subagent, surface: 'teams', select, unavailable: 'Selection unavailable' })
  value.store.setTeamSelection({ mode: 'projects', projectId: value.project.projectId })
  await prepare('first-blank-session')
  expect(select).toHaveBeenLastCalledWith({ sessionId: 'first-blank-session', spaceId: value.spaceId,
    projectId: value.project.projectId, pageId: value.project.projectId })
  value.store.setTeamSelection({ projectId: value.other.projectId })
  await prepare('switched-session')
  expect(select).toHaveBeenLastCalledWith({ sessionId: 'switched-session', spaceId: value.spaceId,
    projectId: value.other.projectId, pageId: value.other.projectId })
  value.store.setTeamSelection({ mode: 'tasks', taskId: value.task.id, aiBinding: { mode: 'pinned', type: 'task', id: value.task.id } })
  value.store.setTeamSelection({ taskId: value.independent.id })
  await prepare('switched-session')
  expect(select).toHaveBeenLastCalledWith({ sessionId: 'switched-session', spaceId: value.spaceId,
    projectId: value.project.projectId, pageId: value.task.id })
  expect(Object.keys(select.mock.calls.at(-1)![0]).sort()).toEqual(['pageId', 'projectId', 'sessionId', 'spaceId'])
  expect(value.host.space.snapshot(value.spaceId).runs).toEqual([])
  value.store.setTeamSelection({ aiBinding: { mode: 'follow' } })
  await prepare('switched-session')
  expect(select).toHaveBeenLastCalledWith({ sessionId: 'switched-session', spaceId: value.spaceId,
    projectId: null, pageId: value.independent.id })
  expect(await prepare('child', true)).toBe(false)
  const current = value.store.getSnapshot()
  for (const screen of [{ ...current, actorId: 'another-person' }, { ...current, managedSessionIds: ['managed-task'] }]) {
    expect(await selectSpaceConversationContext({ screen, sessionId: 'managed-task', subagent: false, surface: 'teams',
      select, unavailable: 'Selection unavailable' })).toBe(false)
  }
  expect(select).toHaveBeenCalledTimes(4)
  await expect(selectSpaceConversationContext({ screen: current, sessionId: 'ordinary', subagent: false, surface: 'teams',
    unavailable: 'Selection unavailable', select: async () => ({ ok: false, error: new RemoteError('space/forbidden', 'Current selection was revoked', {}) }) })).rejects.toThrow('Current selection was revoked')
  value.store.setTeamSelection({ aiBinding: { mode: 'pinned', type: 'task', id: 'missing' } })
  await expect(prepare('ordinary')).rejects.toThrow('Selection unavailable')
  expect(select).toHaveBeenCalledTimes(4)
})

it('resolves a visible page through its logical project without reading or sharing page text', async () => {
  const value = await fixture()
  const page = await value.host.space.createPage({ spaceId: value.spaceId, actorId: 'owner', title: 'Private draft',
    kind: 'content', bodyKind: 'prose', parentId: value.project.projectId, mediaType: 'text/plain', text: 'Do not auto-share this text' })
  await value.store.refresh()
  value.store.navigate('page')
  await value.store.selectPage(page.page.id)
  expect(conversationContextLocation(value.store.getSnapshot(), 'space')).toEqual({ spaceId: value.spaceId,
    projectId: value.project.projectId, pageId: page.page.id })
  value.store.navigate('home')
  expect(conversationContextLocation(value.store.getSnapshot(), 'space')).toEqual({ spaceId: value.spaceId, projectId: null, pageId: null })
})


it('leaves unrelated Work conversations alone and retains only the explicit assistant association', () => {
  const location = { spaceId: 'space', actorId: 'owner' }
  const assistant = { ...location, sessionId: 'assistant', surface: 'teams' as const }
  expect(conversationContextSurface(null, null, location, 'unrelated-work')).toBeNull()
  expect(conversationContextSurface(null, assistant, location, 'unrelated-work')).toBeNull()
  expect(conversationContextSurface(null, assistant, location, 'assistant')).toBe('teams')
  expect(conversationContextSurface(null, assistant, { ...location, actorId: 'other-person' }, 'assistant')).toBeNull()
  expect(conversationContextSurface(null, assistant, { ...location, spaceId: 'other-space' }, 'assistant')).toBeNull()
  expect(conversationContextSurface('spaces', null, location, 'visible-assistant')).toBe('space')
  expect(conversationContextSurface('teams', null, location, 'visible-assistant')).toBe('teams')
})

it('hides separate version history and paints each milestone from its own acceptance', async () => {
  const value = await fixture()
  const plan = { goal: 'A long goal shown only for the chosen version', phases: [],
    milestones: Array.from({ length: 9 }, (_, index) => ({ id: `m${index}`, title: `Milestone ${index + 1}`,
      phaseId: null, acceptance: ['Verified source'], taskIds: [] })), acceptanceRules: [], taskBlueprints: [] }
  await value.host.space.applyPlan({ ownerPageId: value.project.projectId, actorId: 'owner', action: 'create_draft',
    expectedRevision: 0, requestId: 'version-one', plan })
  await value.host.space.applyPlan({ ownerPageId: value.project.projectId, actorId: 'owner', action: 'activate',
    expectedRevision: 1, requestId: 'activate-one' })
  await value.host.space.applyPlan({ ownerPageId: value.project.projectId, actorId: 'owner', action: 'create_draft',
    expectedRevision: 2, requestId: 'version-two', plan: { ...plan, goal: 'Updated current goal' } })
  await value.host.space.applyPlan({ ownerPageId: value.project.projectId, actorId: 'owner', action: 'activate',
    expectedRevision: 3, requestId: 'activate-two' })
  await value.host.space.applyPlan({ ownerPageId: value.project.projectId, actorId: 'owner', action: 'accept_milestone',
    expectedRevision: 4, requestId: 'accept-last', milestoneId: 'm8', basis: 'Checked the last milestone independently' })
  render(<SpaceStructuredPlan ownerPageId={value.project.projectId} defaultGoal="Review measurements" editable t={t}
    actions={createSpaceActions(value.store)} state={value.host.space.structuredPlan(value.project.projectId, 'owner')} />)
  const bar = screen.getByRole('progressbar')
  expect(bar.getAttribute('aria-valuemax')).toBe('9')
  expect(bar.children).toHaveLength(9)
  expect(bar.children[0]?.getAttribute('style')).toContain('0%')
  expect(bar.children[8]?.getAttribute('style')).toContain('100%')
  expect(screen.queryByText(plan.goal)).toBeNull()
  expect(screen.queryByRole('button', { name: /Plan versions/u })).toBeNull()
  expect(screen.queryByText('Version 1')).toBeNull()
  expect(screen.getByRole('button', { name: 'Edit formal plan' })).toBeTruthy()
})

it('narrows tasks with built-in view chips, counts each view, and explains an empty view', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  const nav = screen.getByRole('main')
  const views = within(nav).getByRole('radiogroup', { name: en['workbench.views'] })
  const chip = (view: 'all' | 'review' | 'running' | 'done') => within(views).getByRole('radio', { name: new RegExp(`^${en[`work.page.filter.${view}`]}`, 'u') })
  expect(chip('all').getAttribute('aria-checked')).toBe('true')
  expect(chip('all').textContent).toContain('2')
  for (const view of ['review', 'running', 'done'] as const) {
    fireEvent.click(chip(view))
    expect(chip(view).getAttribute('aria-checked')).toBe('true')
    expect(within(nav).getByText(en['workbench.emptyView'])).toBeTruthy()
  }
  fireEvent.click(chip('all'))
  expect(within(nav).getByRole('button', { name: /Independent task/u })).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: en['workbench.searchTasks'] }), { target: { value: 'no such task' } })
  expect(within(nav).getByText(en['workbench.emptyView'])).toBeTruthy()
})

it('focuses task search with the slash key, moves between task rows with arrows, and opens the full page from the sheet', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  const search = screen.getByRole('textbox', { name: en['workbench.searchTasks'] })
  fireEvent.keyDown(document, { key: '/', ctrlKey: true })
  expect(document.activeElement).not.toBe(search)
  fireEvent.keyDown(taskPanel(), { key: '/' })
  expect(document.activeElement).toBe(search)
  const rows = within(taskPanel()).getAllByRole('button', { name: /Shared task|Independent task/u })
  const [first, second] = rows as [HTMLElement, HTMLElement]
  first.focus()
  fireEvent.keyDown(first, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(second)
  fireEvent.keyDown(second, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(first)
  fireEvent.click(first)
  fireEvent.click(screen.getByRole('button', { name: en['teams.openPage'] }))
  expect(value.openPage).toHaveBeenCalled()
})


it('opens the latest conversation of a task from its row and shows a project progress ring', async () => {
  const value = await fixture()
  await value.host.ctx.plugin(AgentRegistry)
  const member = await value.host.space.upsertAgent({ spaceId: value.spaceId, name: 'Row worker', duty: '', instructions: '',
    modelId: 'provider/model', toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'image', blobId: 'row-avatar' } })
  await value.host.space.updatePage(value.independent.id, { assigneeAgentId: member.id })
  await value.host.space.transitionTask(value.independent.id, 'queued', 'owner')
  const { run } = await value.host.space.startRun({ taskPageId: value.independent.id, ownerPrincipalId: member.id,
    actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write', hold: true })
  const sessionId = 'row-session'
  await value.host.space.attachRunSession(run.id, sessionId)
  await value.host.space.activateRun(run.id)
  await value.store.refresh()
  render(<value.Workbench />)
  openProject()
  expect(screen.getByRole('img', { name: /% complete$/u })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projects'] }))
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  fireEvent.click(within(taskPanel()).getByRole('button', { name: 'Independent task' }))
  fireEvent.click(screen.getByRole('tab', { name: en['work.page.taskPlanRun'] }))
  fireEvent.click(within(screen.getByRole('tabpanel', { name: en['work.page.taskPlanRun'] }))
    .getByRole('button', { name: en['session.open'] }))
  expect(value.openSession).toHaveBeenCalledWith(sessionId)
  expect(within(screen.getByRole('region', { name: 'Independent task' })).getAllByText(/./u).length).toBeGreaterThan(0)
})

it('marks pinned and at-risk projects on their cards and keeps arrow keys inert away from list rows', async () => {
  const value = await fixture()
  await value.host.space.applyProject({ spaceId: value.spaceId, actorId: 'owner', action: 'update', requestId: 'risk',
    projectId: value.project.projectId, expectedRevision: value.project.revision, project: { health: 'at_risk' } })
  await value.store.refresh()
  render(<value.Workbench />)
  openProject()
  const settings = projectSettings()
  fireEvent.click(within(settings).getByRole('button', { name: en['workbench.pinProject'] }))
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: en['workbench.projects'] }))
  const card = screen.getByRole('button', { name: /^Project A/u })
  expect(within(card).getByText(en['workbench.health.at_risk'])).toBeTruthy()
  expect(Object.values(value.store.getSnapshot().teamWorkbenches ?? {})[0]?.pinnedProjectIds).toEqual([value.project.projectId])
  fireEvent.keyDown(screen.getByRole('main'), { key: 'ArrowDown' })
  expect(document.activeElement).not.toBe(card)
})

it('lists only the groups that hold tasks in a narrowed view', async () => {
  const value = await fixture()
  const output = await acceptedOutput(value)
  await value.host.space.appendRevision(output.page.id, output.revision.id, { text: 'Unreviewed replacement measurements' })
  const agreement = value.host.space.snapshot(value.spaceId).taskMeta.find(item => item.pageId === value.task.id)!
  await value.host.space.saveTask(value.task.id, agreement.revision, { acceptanceCriteria: 'Also verify the additional measurement requirement' })
  await value.store.refresh()
  await value.store.refresh()
  render(<value.Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  const nav = screen.getByRole('main')
  fireEvent.click(within(nav).getByRole('radio', { name: new RegExp(`^${en['work.page.filter.review']}`, 'u') }))
  expect(within(nav).getByRole('button', { name: /Shared task/u })).toBeTruthy()
  expect(within(nav).queryByRole('button', { name: new RegExp(en['work.page.taskStatus.todo'], 'u') })).toBeNull()
})

it('explains an empty task list and reports a failed load with a retry', async () => {
  const value = await fixture()
  await value.host.space.trashPage(value.task.id)
  await value.host.space.trashPage(value.independent.id)
  await value.store.refresh()
  render(<value.Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  expect(screen.getByText(en['workbench.noTasksYet'])).toBeTruthy()
  expect(screen.getByText(en['workbench.noTasksHint'])).toBeTruthy()
  cleanup()
  const refresh = vi.fn(async () => {})
  const props = { t: (key: SpaceKey) => en[key], actions: { refresh }, navigate: vi.fn(),
    useSpace: (selector: (state: object) => object) => selector({ spaceId: 'space', actorId: 'owner', snapshot: null, status: 'error', error: 'offline',
      teamWorkbenches: {}, avatars: {}, confirmation: null }),
    useTaskPeeks: (selector: (count: number) => boolean) => selector(0),
    useResource: () => ({ status: 'failed', failure: { message: 'Teams offline' } }) } as Parameters<typeof SpaceTeamWorkbench>[0]
  render(<SpaceTeamWorkbench {...props} />)
  expect(screen.getByRole('alert').textContent).toBe('Teams offline')
  fireEvent.click(screen.getByRole('button', { name: en['editor.retry'] }))
  expect(refresh).toHaveBeenCalled()
})

it('opens a real task from the board and returns to the task tab', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: en['view.board'] }))
  const board = screen.getByRole('tabpanel', { name: en['view.board'] })
  fireEvent.click(within(board).getByRole('button', { name: /Shared task/u }))
  expect(screen.getByRole('dialog', { name: 'Shared task' })).toBeTruthy()
  closeTaskSheet('Shared task')
  expect(screen.getByRole('tab', { name: en['teams.tasks'] }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('tabpanel', { name: en['view.board'] })).toBe(board)
})

it('starts an assigned task from the board using current snapshot actions outside the overview page', async () => {
  const value = await fixture()
  const human = await value.host.space.inviteMember(value.spaceId, null, 'Board contributor', 'member', 'qa password')
  const send = await value.host.ctx.teamController.sendMessage({ spaceId: value.spaceId, actorId: 'owner',
    requestId: 'board-start', targetPrincipalId: human.principalId, text: 'Check board totals' })
  expect(await value.store.login('Board contributor', 'qa password')).toBe(true)
  const started = vi.fn(async () => {})
  render(<value.Workbench extensions={{
    humanTask: started,
    useResource: () => ({ status: 'none', value: undefined, failure: undefined }),
  }} />)
  fireEvent.click(screen.getByRole('tab', { name: en['view.board'] }))
  const board = screen.getByRole('tabpanel', { name: en['view.board'] })
  const card = within(board).getByRole('button', { name: 'Check board totals' })
  expect(card.closest('article')?.getAttribute('draggable')).toBe('true')
  fireEvent.keyDown(card, { altKey: true, key: 'ArrowRight' })
  await waitFor(() => { expect(started).toHaveBeenCalledWith(send.taskPageId, 'start') })
})

it('shows task activity as a dated timeline in the peek panel', async () => {
  const value = await fixture()
  await acceptedOutput(value)
  await value.store.refresh()
  render(<value.Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  fireEvent.click(within(taskPanel()).getByRole('button', { name: new RegExp(`^${en['work.page.taskStatus.done']}`, 'u') }))
  fireEvent.click(within(taskPanel()).getByRole('button', { name: 'Shared task' }))
  const peek = screen.getByRole('region', { name: 'Shared task' })
  expect(within(peek).getByText(en['teams.section.evidence'])).toBeTruthy()
  fireEvent.click(within(peek).getByRole('tab', { name: en['work.page.taskHistory'] }))
  expect(within(peek).getByRole('heading', { name: en['teams.section.timeline'] })).toBeTruthy()
  expect(within(peek).getByText(en['teams.timeline.created'])).toBeTruthy()
})

it('keeps the board capacity and editor available when a search hides every task', async () => {
  const value = await fixture()
  const settings = value.store.getSnapshot().snapshot!.space.settings
  await value.host.space.updateSettings(value.spaceId, settings.revision, {
    boardWipLimits: { todo: 1, active: null, review: null, done: null },
  })
  await value.store.refresh()
  render(<value.Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: en['view.board'] }))
  const lane = screen.getByRole('region', { name: en['work.page.taskStatus.todo'] })
  fireEvent.change(screen.getByRole('textbox', { name: en['workbench.searchTasks'] }), { target: { value: 'no matching task' } })

  expect(within(lane).queryByRole('button', { name: 'Shared task' })).toBeNull()
  expect(within(lane).getByText('2/1')).toBeTruthy()
  expect(lane.getAttribute('data-over-limit')).toBe('true')
  fireEvent.click(within(lane).getByRole('button', {
    name: t('work.page.boardLimit', { title: en['work.page.taskStatus.todo'] }),
  }))
  expect(within(lane).getByRole<HTMLInputElement>('spinbutton').value).toBe('1')
})

it('edits project team and objective links and a task assignee in place through the ledger', async () => {
  const value = await fixture()
  // Stand-ins for the optional organization and objective services that confirm new links.
  value.host.ctx.provide('org', { circle: (id: string) => id === 'circle:research' ? {} : undefined } as never)
  value.host.ctx.provide('objectives', { objective: (id: string) => id === 'objective:grow' ? {} : undefined } as never)
  const loadProjectLinks: NonNullable<WorkbenchProps['loadProjectLinks']> = async () => ({
    teams: { state: 'ready', items: [{ id: 'circle:research' as ProjectTeamId, label: 'Research circle' }] },
    objectives: { state: 'ready', items: [{ id: 'objective:grow' as ProjectObjectiveId, label: 'Grow coverage' }] },
  })
  value.store.setTeamSelection({ mode: 'projects', projectId: value.project.projectId })
  render(<value.Workbench extensions={{ loadProjectLinks }} />)
  fireEvent.click(screen.getByText(en['work.links.edit']))
  fireEvent.change(await screen.findByRole('combobox', { name: en['work.links.team'] }), { target: { value: 'circle:research' } })
  await waitFor(() => { expect(value.host.space.projectOverview(value.project.projectId, 'owner').teamId).toBe('circle:research') })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Grow coverage' }))
  await waitFor(() => {
    expect(value.host.space.projectOverview(value.project.projectId, 'owner').objectiveIds).toEqual(['objective:grow'])
  })
  const person = await value.host.space.inviteMember(value.spaceId, null, 'Grace', 'owner', 'password-grace')
  await value.store.refresh()
  act(() => { value.store.setTeamSelection({ mode: 'tasks', projectId: null, taskId: value.task.id }) })
  fireEvent.click(await screen.findByRole('button', { name: en['task.assignee'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Grace' }))
  await waitFor(() => {
    expect(value.host.space.snapshot(value.spaceId, person.principalId).taskMeta
      .find(meta => meta.pageId === value.task.id)?.ownerPrincipalId).toBe(person.principalId)
  })
})

it('shows a task as a full page under its breadcrumb path and returns through it', async () => {
  const value = await fixture()
  value.store.setTeamSelection({ mode: 'tasks', taskId: value.task.id })
  render(<value.Workbench />)
  expect(screen.getByRole('region', { name: value.task.title })).toBeTruthy()
  expect(screen.queryByRole('tab', { name: en['teams.tasks'] })).toBeNull()
  fireEvent.click(within(screen.getByRole('navigation', { name: 'breadcrumbs' })).getByRole('button', { name: en['teams.panel'] }))
  expect(screen.getByRole('tab', { name: en['teams.tasks'] })).toBeTruthy()
  act(() => { value.store.setTeamSelection({ taskId: 'missing-task' }) })
  expect(screen.getByText(en['work.task.unavailable'])).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['work.task.back'] }))
  expect(screen.getByRole('tab', { name: en['teams.tasks'] })).toBeTruthy()
})

it('retries or discards a refused project link from both the project page and its settings', async () => {
  const value = await fixture()
  const refused = vi.fn<SpaceApi['applyProject']>(async () => ({ ok: false,
    error: new RemoteError('space-project-link/unknown', 'Unknown link', { link: 'team', linkId: 'removed-team' }) }))
  value.host.api.applyProject = refused
  const message = t('work.links.unknownTeam', { id: 'removed-team' })
  render(<value.Workbench />)
  openProject()
  for (const surface of ['page', 'settings'] as const) {
    value.store.editTeamProject(value.project.projectId, { description: `Linked from ${surface}` })
    await act(async () => { await value.store.saveTeamProject(value.project.projectId) })
    const scope = surface === 'settings' ? within(projectSettings()) : screen
    const alert = scope.getAllByRole('alert').find(item => item.textContent.includes(message))!
    const calls = refused.mock.calls.length
    await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: en['workbench.retrySave'] })) })
    expect(refused).toHaveBeenCalledTimes(calls + 1)
    const retried = scope.getAllByRole('alert').find(item => item.textContent.includes(message))!
    fireEvent.click(within(retried).getByRole('button', { name: en['project.discard'] }))
    expect(screen.queryByText(message, { exact: false })).toBeNull()
  }
})

it('explains an unrelated refusal of a project save on its page and in its settings', async () => {
  const value = await fixture()
  value.host.api.applyProject = vi.fn<SpaceApi['applyProject']>(async () => ({ ok: false,
    error: new RemoteError('space/forbidden', 'Project saves are paused', {}) }))
  render(<value.Workbench />)
  openProject()
  for (const surface of ['page', 'settings'] as const) {
    value.store.editTeamProject(value.project.projectId, { description: `Paused from ${surface}` })
    await act(async () => { await value.store.saveTeamProject(value.project.projectId) })
    const scope = surface === 'settings' ? within(projectSettings()) : screen
    const alert = scope.getAllByRole('alert').find(item => item.textContent.includes('Project saves are paused'))!
    fireEvent.click(within(alert).getByRole('button', { name: en['project.discard'] }))
    expect(screen.queryByText('Project saves are paused', { exact: false })).toBeNull()
  }
})

it('shows a refused link in the new project form', async () => {
  const value = await fixture()
  value.host.api.applyProject = async () => ({ ok: false,
    error: new RemoteError('space-project-link/unverifiable', 'Unchecked link', { link: 'objective', linkId: 'goal-9' }) })
  render(<value.Workbench />)
  showProjects()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.newProject'] }))
  await act(async () => { await value.store.applyTeamProject({ spaceId: value.spaceId, requestId: 'refused-create',
    action: 'create', project: { title: 'Linked project', description: '' } }) })
  expect(screen.getByRole('dialog').textContent).toContain(t('work.links.uncheckedObjective', { id: 'goal-9' }))
})

it('undoes a trashed task from its notice, reports a refused undo, and expires the notice', async () => {
  const value = await fixture()
  const restore = vi.fn<NonNullable<WorkbenchProps['untrashTask']>>(async () => { throw new Error('The task was purged') })
  const notice = { id: value.independent.id, title: 'Independent task' }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    value.store.setTeamSelection({ trashedTaskNotice: notice })
    render(<value.Workbench extensions={{ untrashTask: restore, peekTask: undefined }} />)
    const undo = (): HTMLElement => screen.getByRole('button', { name: en['work.project.undo'] })
    await act(async () => { fireEvent.click(undo()) })
    expect(screen.getByText('The task was purged')).toBeTruthy()
    restore.mockImplementationOnce(async () => { throw 'offline' })
    await act(async () => { fireEvent.click(undo()) })
    expect(screen.getByText('offline')).toBeTruthy()
    const pending = Promise.withResolvers<undefined>()
    restore.mockImplementationOnce(() => pending.promise)
    fireEvent.click(undo())
    fireEvent.click(undo())
    expect(restore).toHaveBeenCalledTimes(3)
    await act(async () => { pending.resolve(undefined); await pending.promise })
    const key = JSON.stringify([value.spaceId, 'owner'])
    expect(value.store.getSnapshot().teamWorkbenches?.[key]).toMatchObject({ taskId: value.independent.id, trashedTaskNotice: null })
    act(() => { value.store.setTeamSelection({ taskId: null, trashedTaskNotice: notice }) })
    await act(async () => { vi.advanceTimersByTime(8000) })
    expect(screen.queryByRole('button', { name: en['work.project.undo'] })).toBeNull()
  } finally { vi.useRealTimers() }
})

it('creates a project with the chosen owning team and objective', async () => {
  const value = await fixture()
  const applied = vi.spyOn(value.host.api, 'applyProject')
  render(<value.Workbench extensions={{ loadProjectLinks: async () => ({
    teams: { state: 'ready', items: [{ id: 'platform' as ProjectTeamId, label: 'Platform' }] },
    objectives: { state: 'ready', items: [{ id: 'ship' as ProjectObjectiveId, label: 'Ship' }] },
  }) }} />)
  showProjects()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.newProject'] }))
  const dialog = within(screen.getByRole('dialog', { name: en['workbench.newProject'] }))
  fireEvent.change(dialog.getByPlaceholderText(en['work.project.titlePlaceholder']), { target: { value: 'Linked work' } })
  fireEvent.change(await dialog.findByRole('combobox', { name: en['work.links.team'] }), { target: { value: 'platform' } })
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Ship' }))
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: en['work.project.createAction'] })) })
  await waitFor(() => { expect(applied).toHaveBeenCalled() })
  expect(applied.mock.calls[0]?.[0].project).toMatchObject({ title: 'Linked work', teamId: 'platform', objectiveIds: ['ship'] })
})

it('withholds a task page while its access is rechecked and restores it afterwards', async () => {
  const value = await fixture()
  value.store.setTeamSelection({ mode: 'tasks', taskId: value.task.id })
  render(<value.Workbench />)
  expect(await screen.findByRole('button', { name: en['task.assignee'] })).toBeTruthy()
  act(() => { value.store.invalidateReferenceAccess('member') })
  expect(value.store.getSnapshot().accessStale).toBe(true)
  expect(screen.queryByRole('button', { name: en['task.assignee'] })).toBeNull()
  await act(async () => { await value.store.refresh() })
  expect(await screen.findByRole('button', { name: en['task.assignee'] })).toBeTruthy()
})

it('creates a task from the inline row of a project-scoped list and clears an empty view from its notice', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  act(() => { value.store.setTeamSelection({ taskProjectFilterId: value.project.projectId }) })
  const input = await screen.findByRole('textbox', { name: en['work.list.createLabel'] })
  fireEvent.change(input, { target: { value: 'Inline task' } })
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
  await waitFor(() => { expect(value.store.getSnapshot().snapshot!.pages.some(page => page.title === 'Inline task')).toBe(true) })
  fireEvent.change(screen.getByRole('textbox', { name: en['workbench.searchTasks'] }), { target: { value: 'no such task' } })
  fireEvent.click(await screen.findByRole('button', { name: en['workbench.clearFilter'] }))
  expect(await screen.findByRole('button', { name: /Inline task/u })).toBeTruthy()
})

it('filters projects with chips and returns to the list from the workload view', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: en['workbench.projects'] }))
  fireEvent.click(await screen.findByRole('radio', { name: new RegExp(`^${en['work.page.projectFilter.risk']}`, 'u') }))
  expect(screen.getByRole('radio', { name: new RegExp(`^${en['work.page.projectFilter.risk']}`, 'u'), checked: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  fireEvent.click(await screen.findByRole('tab', { name: en['work.page.workload'] }))
  const person = document.querySelector<HTMLElement>('button[class*="loadRow"], button[class*="compactLoad"]')
  expect(person).not.toBeNull()
  fireEvent.click(person!)
  expect(screen.getByRole('tab', { name: en['work.page.list'], selected: true })).toBeTruthy()
})
