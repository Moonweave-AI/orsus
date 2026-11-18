// @vitest-environment jsdom
/** Logical projects and task navigation reuse real ledger objects and native execution facts. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createScope } from '@moonweaveai/dsh-scope'
import AgentRegistry, { type Agent } from '@moonweaveai/dsh-agent'
import { Session, SessionId } from '@moonweaveai/dsh-session'
import type { SessionEvent } from '@moonweaveai/dsh-session/types'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { ApprovalRequestId } from '@moonweaveai/dsh-user-approval/types'
import { MessageId } from '@moonweaveai/dsh-llm/brand'
import { InputTriggerController } from '@moonweaveai/dsh-client-ui-input-trigger/client'
import { SessionInputShell } from '@moonweaveai/dsh-client-ui-conversation/src/client/input/facade.ts'
import { SpaceTeamWorkbench } from '../src/client/SpaceTeamWorkbench.tsx'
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
  function Workbench() {
    const props = {
      t, actions: createSpaceActions(store), openTeamCollaboration, openPage, openSession, openContentReference,
      navigate: vi.fn(), humanTask: vi.fn(),
      useSpace: (selector: (state: ReturnType<typeof store.getSnapshot>) => object) =>
        selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())),
      useResource: (address: string) => {
        const url = new URL(address)
        if (url.pathname === '/task') return { status: 'live', value: { kind: 'task', value: host.ctx.teamController.task({
          spaceId, actorId: 'owner', pageId: url.searchParams.get('pageId')! }).task } }
        if (url.pathname === '/activity') return { status: 'live', value: { kind: 'activity', value: host.ctx.teamController.activity({ spaceId, actorId: 'owner' }) } }
        if (url.pathname === '/verification-targets') return { status: 'live', value: { kind: 'verification-targets', value: host.space.verificationTargets(project.projectId, 'owner') } }
        return { status: 'live', value: { kind: 'overview',
          value: host.ctx.teamController.overview({ spaceId, actorId: 'owner' }),
        } }
      },
    } as Parameters<typeof SpaceTeamWorkbench>[0]
    return <SpaceTeamWorkbench {...props} />
  }
  return { host, store, spaceId, project, other, task: task.page, independent: independent.page,
    openTeamCollaboration, openPage, openSession, openContentReference, Workbench }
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

it('names unassessed project health separately from a completed task acceptance', async () => {
  const value = await fixture()
  await acceptedOutput(value)
  await value.store.refresh()
  render(<value.Workbench />)
  const health = screen.getByRole('group', { name: en['workbench.projectHealth'] })
  expect(value.host.space.getPage(value.task.id)?.status).toBe('done')
  const completed = screen.getByText(en['workbench.completedThisWeek']).closest('span')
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
  const people = screen.getByRole('region', { name: en['workbench.peopleAgents'] })
  expect(within(people).getByText('Human collaborator')).toBeTruthy()
  expect(within(people).getByText('Current researcher')).toBeTruthy()
  expect({
    people: screen.getByText('2 participants').textContent,
    humans: screen.getByText('1 human participants').textContent,
    agents: screen.getByText('1 AI participants').textContent,
    actualAgentRole: within(people).getByText('Task assignee · Task executor').textContent,
    humanRole: within(people).getByText('Task collaborator').textContent,
  }).toMatchInlineSnapshot(`
    {
      "actualAgentRole": "Task assignee · Task executor",
      "agents": "1 AI participants",
      "humanRole": "Task collaborator",
      "humans": "1 human participants",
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
  await waitFor(() => { expect(screen.getByRole('button', { name: /^Evidence checked ·/u })).toBeTruthy() })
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
  expect(screen.getByText('1 / 1 milestones accepted')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^Evidence checked ·/u }))
  await act(async () => {
    await value.host.space.appendRevision(output.page.id, output.revision.id, { text: 'Revised measurement data' })
    await value.store.refresh()
  })
  expect(screen.getByText('1 / 1 milestones accepted')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^Evidence checked ·/u }))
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
  const nav = screen.getByRole('complementary', { name: en['workbench.mode'] })
  const count = () => within(nav).getByRole('button', { name: /Project A/u }).textContent
  expect(count()).toContain('2 need attention')
  expect(within(screen.getByRole('region', { name: en['teams.group.needsAttention'] })).getAllByRole('button')).toHaveLength(2)
  await act(async () => {
    await value.host.space.setRunPhase(run.id, 'waiting', 'Waiting for input', null)
    await value.store.refresh()
  })
  expect(new Set(value.host.space.projectOverview(value.project.projectId, 'owner').attentionTaskIds))
    .toEqual(new Set([value.task.id, value.independent.id]))
  expect(count()).toContain('2 need attention')
  await act(async () => {
    session.append('approval/decided', { id: approvalId, outcome: 'allowed-once' })
    await value.host.space.setRunPhase(run.id, 'running', 'Continuing', null)
    await value.store.refresh()
  })
  expect(count()).toContain('1 need attention')
})

it('restores independent selections, filters shared tasks once, and keeps pinned collaboration stable across navigation and background refresh', async () => {
  const value = await fixture()
  const view = render(<value.Workbench />)
  const nav = screen.getByRole('complementary', { name: en['workbench.mode'] })
  expect(within(screen.getByRole('tablist', { name: en['workbench.mode'] })).getByRole('tab', { name: en['workbench.overview'] }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('textbox', { name: en['workbench.projectTitle'] })).toHaveProperty('value', 'Project A')
  fireEvent.click(within(nav).getByRole('button', { name: /Project B/u }))
  fireEvent.click(screen.getByRole('button', { name: en['workbench.pin'] }))
  fireEvent.click(screen.getByRole('button', { name: en['workbench.viewTasks'] }))
  expect(within(nav).queryByRole('button', { name: /Independent task/u })).toBeNull()
  expect(within(nav).getAllByRole('button', { name: /Shared task/u })).toHaveLength(1)
  expect(screen.getByRole('region', { name: 'Shared task' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.clearFilter'] }))
  fireEvent.click(within(nav).getByRole('button', { name: /Independent task/u }))
  expect(screen.getByRole('region', { name: 'Independent task' })).toBeTruthy()
  expect(within(screen.getByLabelText(en['workbench.scope'])).getByText('Project B')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('tablist', { name: en['workbench.mode'] })).getByRole('tab', { name: en['workbench.overview'] }))
  expect(screen.getByRole('textbox', { name: en['workbench.projectTitle'] })).toHaveProperty('value', 'Project B')
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  expect(screen.getByRole('region', { name: 'Independent task' })).toBeTruthy()
  await act(async () => { await value.host.space.recordTeamActivity(value.spaceId, 'owner', 'edit', value.project.projectId, 'Background update'); await value.store.refresh() })
  expect(screen.getByRole('region', { name: 'Independent task' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.openAI'] }))
  expect(value.openTeamCollaboration).toHaveBeenCalledWith(undefined)
  expect(value.host.space.snapshot(value.spaceId).runs).toHaveLength(0)
  view.unmount()
  render(<value.Workbench />)
  expect(screen.getByRole('tab', { name: en['teams.tasks'] }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('region', { name: 'Independent task' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.unpin'] }))
  expect(within(screen.getByLabelText(en['workbench.scope'])).getByText('Independent task')).toBeTruthy()
})

it('creates a project without mounts and autosaves its objective through the same durable identity', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  const count = value.host.space.snapshot(value.spaceId).pages.length
  fireEvent.click(screen.getByRole('button', { name: en['workbench.newProject'] }))
  const dialog = screen.getByRole('dialog', { name: en['workbench.newProject'] })
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.projectTitle'] }), { target: { value: 'Mount-free research' } })
  fireEvent.change(within(dialog).getByRole('textbox', { name: en['workbench.projectGoal'] }), { target: { value: 'Assess the evidence' } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['create.action'] }))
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
  const nav = screen.getByRole('complementary', { name: en['workbench.mode'] })
  expect(within(nav).getByRole('button', { name: /Project A/u }).textContent).toContain('1 need attention')
  const completed = screen.getByText(en['workbench.completedThisWeek']).closest('span')!
  const metrics = within(completed.parentElement!)
  expect(metrics.getByText('6')).toBeTruthy()
  expect(completed.querySelector('strong')?.textContent).toBe('0')
  expect(screen.getByText('6 running · 6 need attention')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['workbench.viewTasks'] }))
  const taskName = value.host.space.getPage(excluded.taskId)!.title
  const attentionGroup = within(nav).getByRole('button', { name: /Needs attention/u }).closest('section')!
  expect(within(attentionGroup).getByRole('button', { name: new RegExp(taskName, 'u') })).toBeTruthy()
  for (const id of excluded.approvalIds) excluded.session.append('approval/decided', { id, outcome: 'allowed-once' })
  await act(async () => { await value.store.refresh() })
  const refreshed = value.host.ctx.teamController.overview({ spaceId: value.spaceId, actorId: 'owner' })
  expect(refreshed.attentionTaskIds).not.toContain(excluded.taskId)
  expect(refreshed.attentionTaskIds).toHaveLength(5)
  expect(refreshed.groups.find(group => group.group === 'needsAttention')?.total).toBe(5)
  expect(within(nav).getByRole('button', { name: /Needs attention/u }).textContent).toContain('0')
  fireEvent.click(within(screen.getByRole('tablist', { name: en['workbench.mode'] })).getByRole('tab', { name: en['workbench.overview'] }))
  expect(within(nav).getByRole('button', { name: /Project A/u }).textContent).toContain('0 need attention')
})

it('keeps mode-specific searches and selections while manual task navigation clears project filtering', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  const nav = screen.getByRole('complementary', { name: en['workbench.mode'] })
  fireEvent.change(screen.getByRole('textbox', { name: en['workbench.searchProjects'] }), { target: { value: 'Project B' } })
  fireEvent.click(within(nav).getByRole('button', { name: /Project B/u }))
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  fireEvent.change(screen.getByRole('textbox', { name: en['workbench.searchTasks'] }), { target: { value: 'Independent' } })
  fireEvent.click(within(nav).getByRole('button', { name: /Independent task/u }))
  fireEvent.click(within(screen.getByRole('tablist', { name: en['workbench.mode'] })).getByRole('tab', { name: en['workbench.overview'] }))
  expect(screen.getByRole('textbox', { name: en['workbench.searchProjects'] })).toHaveProperty('value', 'Project B')
  expect(screen.getByRole('textbox', { name: en['workbench.projectTitle'] })).toHaveProperty('value', 'Project B')
  fireEvent.click(screen.getByRole('button', { name: en['workbench.viewTasks'] }))
  expect(screen.getByRole('textbox', { name: en['workbench.searchTasks'] })).toHaveProperty('value', '')
  expect(within(nav).getByRole('button', { name: /Shared task/u })).toBeTruthy()
  expect(within(nav).queryByRole('button', { name: /Independent task/u })).toBeNull()
  fireEvent.click(within(screen.getByRole('tablist', { name: en['workbench.mode'] })).getByRole('tab', { name: en['workbench.overview'] }))
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  expect(screen.queryByRole('button', { name: en['workbench.clearFilter'] })).toBeNull()
  expect(within(nav).getByRole('button', { name: /Independent task/u })).toBeTruthy()
  expect(screen.getByRole('region', { name: 'Shared task' })).toBeTruthy()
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
  const nav = screen.getByRole('complementary', { name: en['workbench.mode'] })
  const views = within(nav).getByRole('group', { name: en['workbench.views'] })
  const chip = (view: 'all' | 'attention' | 'running' | 'done') => within(views).getByRole('button', { name: new RegExp(`^${en[`workbench.view.${view}`]}`, 'u') })
  expect(chip('all').getAttribute('aria-pressed')).toBe('true')
  expect(chip('all').textContent).toContain('2')
  for (const view of ['attention', 'running', 'done'] as const) {
    fireEvent.click(chip(view))
    expect(chip(view).getAttribute('aria-pressed')).toBe('true')
    expect(within(nav).getByText(en['workbench.emptyView'])).toBeTruthy()
  }
  fireEvent.click(chip('all'))
  expect(within(nav).getByRole('button', { name: /Independent task/u })).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: en['workbench.searchTasks'] }), { target: { value: 'no such task' } })
  expect(within(nav).getByText(en['workbench.emptyView'])).toBeTruthy()
})

it('focuses search with the slash key, moves between rows with arrows, and offers row quick actions', async () => {
  const value = await fixture()
  render(<value.Workbench />)
  const search = screen.getByRole('textbox', { name: en['workbench.searchProjects'] })
  fireEvent.keyDown(screen.getByRole('complementary', { name: en['workbench.mode'] }), { key: '/', ctrlKey: true })
  expect(document.activeElement).not.toBe(search)
  fireEvent.keyDown(screen.getByRole('complementary', { name: en['workbench.mode'] }), { key: '/' })
  expect(document.activeElement).toBe(search)
  fireEvent.keyDown(search, { key: '/' })
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  const nav = screen.getByRole('complementary', { name: en['workbench.mode'] })
  const [first, second] = within(nav).getAllByRole('button', { name: /Shared task|Independent task/u }) as [HTMLElement, HTMLElement]
  first.focus()
  fireEvent.keyDown(first, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(second)
  fireEvent.keyDown(second, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(second)
  fireEvent.keyDown(second, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, { key: 'Home' })
  fireEvent.keyDown(search, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(first)
  fireEvent.click(within(nav).getAllByRole('button', { name: en['teams.openPage'] })[0]!)
  expect(value.openPage).toHaveBeenCalled()
  expect(within(nav).queryByRole('button', { name: en['teams.openConversation'] })).toBeNull()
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
  expect(screen.getByRole('img', { name: /% complete$/u })).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  const nav = screen.getByRole('complementary', { name: en['workbench.mode'] })
  fireEvent.click(within(nav).getAllByRole('button', { name: en['teams.openConversation'] })[0]!)
  expect(value.openSession).toHaveBeenCalledWith(sessionId)
  fireEvent.click(within(nav).getByRole('button', { name: /Independent task/u }))
  expect(within(screen.getByRole('region', { name: 'Independent task' })).getAllByText(/./u).length).toBeGreaterThan(0)
})

it('marks pinned and at-risk projects on their cards and keeps arrow keys inert away from list rows', async () => {
  const value = await fixture()
  await value.host.space.applyProject({ spaceId: value.spaceId, actorId: 'owner', action: 'update', requestId: 'risk',
    projectId: value.project.projectId, expectedRevision: value.project.revision, project: { health: 'at_risk' } })
  await value.store.refresh()
  render(<value.Workbench />)
  const nav = screen.getByRole('complementary', { name: en['workbench.mode'] })
  fireEvent.click(screen.getByRole('button', { name: en['workbench.pinProject'] }))
  const card = within(nav).getByRole('button', { name: /Project A/u })
  expect(card.getAttribute('data-health')).toBe('at_risk')
  expect(card.querySelector('[data-state="warning"]')).toBeTruthy()
  expect(within(card).getByText(en['workbench.health.at_risk'])).toBeTruthy()
  fireEvent.keyDown(within(nav).getByRole('tabpanel'), { key: 'ArrowDown' })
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
  const nav = screen.getByRole('complementary', { name: en['workbench.mode'] })
  fireEvent.click(within(nav).getByRole('button', { name: new RegExp(`^${en['workbench.view.attention']}`, 'u') }))
  expect(within(nav).getByRole('button', { name: /Shared task/u })).toBeTruthy()
  expect(within(nav).queryByRole('button', { name: new RegExp(en['teams.group.notStarted'], 'u') })).toBeNull()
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
  expect(screen.getByRole('tab', { name: en['teams.tasks'] }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('region', { name: 'Shared task' })).toBeTruthy()
})

it('shows task activity as a dated timeline in the peek panel', async () => {
  const value = await fixture()
  await acceptedOutput(value)
  await value.store.refresh()
  render(<value.Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: en['teams.tasks'] }))
  const peek = screen.getByRole('region', { name: 'Shared task' })
  expect(within(peek).getByText(en['teams.section.evidence'])).toBeTruthy()
  fireEvent.click(within(peek).getByRole('tab', { name: en['teams.peek.activity'] }))
  expect(within(peek).getByRole('heading', { name: en['teams.section.timeline'] })).toBeTruthy()
  expect(within(peek).getByText(en['teams.timeline.created'])).toBeTruthy()
  expect(within(peek).getAllByText(/Project A/u).length).toBeGreaterThan(0)
})
