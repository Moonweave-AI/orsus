/** In-memory Host for the goals domain: real Space ledger, objectives engine, and workspace domain with a fake inbox and residents. */
import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as objectives from '@moonweaveai/orsus-experimental-objectives'
import * as workspace from '@moonweaveai/orsus-experimental-workspace-domain'
import type { ActResult, WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { GoalsDomain } from '../src/goals/domain.ts'
import type { GoalFields } from '../src/goals/entity.ts'

/** Fake `ctx.humanInbox`: stores posted items and lets a test settle them. */
export class FakeInbox {
  readonly items: { id: string; basis: { trigger?: string }; section: string }[] = []
  readonly listeners = new Set<(change: unknown) => void>()

  post(item: { basis?: { trigger?: string }; section?: string; kind: string }): Promise<{ id: string }> {
    const stored = { ...item, id: `item-${this.items.length + 1}`, state: 'open', createdAt: 1, basis: item.basis ?? {}, section: item.section ?? item.kind }
    this.items.push(stored)
    return Promise.resolve(stored)
  }

  onChange(listener: (change: unknown) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  registerApproverPolicy(): () => void {
    return () => {}
  }
}

/** Boot a Host with one Space, three people, two agents, and two projects. */
export async function boot(options: { readonly bind?: boolean } = {}) {
  vi.useFakeTimers({ toFake: ['Date'] })
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const record = registry.recordActivity.bind(registry)
  vi.spyOn(registry, 'recordActivity').mockImplementation((entry) => {
    vi.advanceTimersByTime(5)
    return record(entry)
  })
  const space = await registry.createSpace('Org')
  const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const member = (await registry.inviteMember(space.id, owner, 'Bo', 'member', 'password-bo')).principalId
  const guest = (await registry.inviteMember(space.id, owner, 'Gus', 'guest', 'password-gus')).principalId
  const other = await registry.createSpace('Other')
  const stranger = (await registry.inviteMember(other.id, null, 'Sam', 'owner', 'password-sam')).principalId
  const project = async (title: string, spaceId = space.id, actorId = owner) => (await registry.createPage({
    spaceId, actorId, title, kind: 'organization', organizationRole: 'project', bodyKind: 'prose', mediaType: 'text/plain', text: '',
  })).page.id
  const atlas = await project('Atlas')
  const beacon = await project('Beacon')
  const foreign = await project('Foreign', other.id, stranger)
  const residents = new Map<string, { id: string; name: string; state: 'active' | 'archived'; charter: { personaPage: { spaceId: string }; autonomy: Record<string, number> } }>()
  const resident = (id: string, state: 'active' | 'archived' = 'active', level = 2, spaceId = space.id): void => {
    residents.set(id, { id, name: id, state, charter: { personaPage: { spaceId }, autonomy: { 'write-domain': level } } })
  }
  resident('scout')
  resident('full', 'active', 3)
  resident('gone', 'archived')
  resident('abroad', 'active', 2, other.id)
  const inbox = new FakeInbox()
  ctx.provide('humanInbox', inbox as never)
  ctx.provide('residents', { get: (id: string) => residents.get(id), list: () => [...residents.values()] } as never)
  ctx.provide('verifiedSpaceMember', (() => undefined) as never)
  ctx.root.accessor('invocation', { get: () => undefined })
  await ctx.plugin(objectives)
  await ctx.plugin(workspace, workspace.Config({ approvalTtlMinutes: 60 }))
  await ctx.plugin(GoalsDomain, { spaceId: options.bind === false ? 'unbound' : space.id })
  const domain = ctx.workspaceDomain
  const human = (principal: string, spaceId = space.id): WorkspaceActor => ({ kind: 'human', id: principal, spaceId })
  const agent = (id: string, spaceId = space.id): WorkspaceActor => ({ kind: 'agent', id, spaceId })
  const act = (name: string, input: unknown, actor: WorkspaceActor, force = false): Promise<ActResult> =>
    domain.act(name, input, actor, { force })
  const goal = (id: string, actor: WorkspaceActor = human(owner)): (GoalFields & { id: string; rev: number }) | undefined =>
    domain.get('goal', workspace.EntityId(id), actor) as never
  return {
    ctx, registry, space, owner, member, guest, stranger, other, atlas, beacon, foreign, inbox, resident, domain, human, agent, act, goal,
  }
}

/** The value of an applied result, or a thrown description of the failure. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names the value type the action returns
export function applied<T>(
  result: ActResult,
): { value: T; id: string; undo: NonNullable<Extract<ActResult, { ok: true }>['undo']> | undefined } {
  if (!result.ok) throw new Error(`expected ok, got ${result.status}: ${result.reason.key}`)
  return { value: result.value as T, id: result.id, undo: result.undo }
}

/**
 * Make the Space report these tasks to the shared-task-rate resolver: one done and one open task that every member reads.
 * @param h - booted Host.
 * @returns the spy that decides whether a member can read a task revision.
 */
export function stubTasks(h: Awaited<ReturnType<typeof boot>>) {
  const page = (id: string, status: string, over: Record<string, unknown> = {}) => ({
    id, kind: 'task', lifecycle: 'active', status, parentId: null, spaceId: h.space.id, aclMode: 'inherit', headRevisionId: 'r', ...over,
  })
  vi.spyOn(h.registry, 'listPages').mockReturnValue([
    page('t1', 'done'), page('t2', 'open'), page('t3', 'cancelled'), page('t4', 'open', { lifecycle: 'trashed' }),
    page('t5', 'open', { kind: 'note' }), page('t6', 'open', { status: null }), page('t7', 'open', { aclMode: 'private' }),
  ] as never)
  vi.spyOn(h.registry, 'pageAudience').mockReturnValue('space')
  vi.spyOn(h.registry, 'getSpace').mockReturnValue({ settings: { memberCanReadInherited: true } } as never)
  return vi.spyOn(h.registry, 'resolveReadableRevision').mockReturnValue('r' as never)
}
