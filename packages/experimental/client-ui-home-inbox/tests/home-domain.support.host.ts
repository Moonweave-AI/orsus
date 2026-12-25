/** In-memory Host for the Home kind: real Space registry, workspace domain, member preferences, and block storage with a fake inbox. */
import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { isInboxDeferred, inboxSnoozedUntil, type HumanInboxItem, type InboxPage, type InboxPageResult } from '@moonweaveai/orsus-experimental-human-inbox'
import { apply as mountPreferences } from '@moonweaveai/orsus-member-preferences'
import SpaceRegistry, { type SpaceSnapshot } from '@moonweaveai/orsus-space'
import * as workspace from '@moonweaveai/orsus-experimental-workspace-domain'
import type { ActResult, WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { HomeDomain, type HomeDomainConfig } from '../src/home/domain.ts'
import type { HomeFields } from '../src/home/entity.ts'
import { homeChecklistDomain } from '../src/home/storage.ts'

/** Fake `ctx.humanInbox`: serves stored items and records snooze and wake calls. */
export class FakeInbox {
  readonly items: HumanInboxItem[] = []
  readonly calls: { readonly op: 'snooze' | 'setLater'; readonly id: string; readonly arg: unknown }[] = []

  list(principal: string, _section: string | undefined, page: InboxPage): InboxPageResult {
    const matching = this.items.filter(item => item.to.includes(principal as never)
      && (page.states === undefined || page.states.includes(item.state)))
    return { items: matching.slice(page.offset ?? 0, (page.offset ?? 0) + page.limit), total: matching.length }
  }

  onChange(_listener: (change: unknown) => void): () => void {
    return () => undefined
  }

  registerApproverPolicy(): () => void {
    return () => undefined
  }

  get(id: string): HumanInboxItem | undefined {
    return this.items.find(item => item.id === id)
  }

  snooze(id: string, until: number): Promise<HumanInboxItem> {
    this.calls.push({ op: 'snooze', id, arg: until })
    return Promise.resolve(this.get(id) as HumanInboxItem)
  }

  setLater(id: string, later: boolean): Promise<HumanInboxItem> {
    this.calls.push({ op: 'setLater', id, arg: later })
    return Promise.resolve(this.get(id) as HumanInboxItem)
  }
}

export const NOW = new Date('2026-11-12T15:00:00.000Z')

/** Inbox item addressed to `to`. */
export function item(id: string, to: string, patch: Partial<HumanInboxItem> = {}): HumanInboxItem {
  return {
    id, kind: 'approval', to: [to], from: { kind: 'agent', resident: 'scout' }, title: `Item ${id}`, body: `Body ${id}`,
    basis: {}, section: 'approval', state: 'open', createdAt: NOW.getTime() - 1000, ...patch,
  } as HumanInboxItem
}

/** Boot a Host with one Space, two members, a project, a resident, and the Home kind. */
export async function boot(config: Partial<HomeDomainConfig> = {}, options: { readonly preferences?: boolean } = {}) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx)
  if (options.preferences !== false) await mountPreferences(ctx)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const space = await registry.createSpace('Org')
  const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const member = (await registry.inviteMember(space.id, owner, 'Bo', 'member', 'password-bo')).principalId
  const project = (await registry.applyProject({ spaceId: space.id, actorId: owner, action: 'create', requestId: 'atlas', project: { title: 'Atlas' } })).projectId
  const agentId = (await registry.upsertAgent({
    spaceId: space.id, name: 'Scout', duty: '', instructions: '', modelId: 'orsus/default', toolPreset: 'read', mayOwnTasks: true,
    avatar: { kind: 'monogram' }, shareLevel: 'interact',
  })).id
  const inbox = new FakeInbox()
  ctx.provide('humanInbox', inbox as never)
  const residents = [{ id: 'scout', name: 'Scout', state: 'active', charter: { role: { title: 'Analyst' }, personaPage: { spaceId: space.id } } }]
  ctx.provide('residents', { get: (id: string) => residents.find(row => row.id === id), list: () => residents } as never)
  await ctx.plugin(workspace, workspace.Config({ approvalTtlMinutes: 60 }))
  const mapKind = (kind: string): string => {
    if (kind === 'brief' || kind === 'reminder' || kind === 'assignment') return 'info'
    if (kind === 'draft' || kind === 'requisition' || kind === 'proposal') return 'decision'
    if (kind === 'alert') return 'failure'
    return kind
  }
  const mapStatus = (state: string): string => (state === 'approved' ? 'allowed' : state === 'rejected' ? 'denied' : state === 'done' ? 'resolved' : state === 'expired' ? 'withdrawn' : 'open')
  ctx.workspaceDomain.registerKind('inbox', {
    list(filter, actor) {
      if (actor.kind !== 'human') return { items: [], nextCursor: null }
      const now = Date.now()
      const all = inbox.items
        .filter(row => row.to.includes(actor.id as never))
        .toSorted((a, b) => a.id.localeCompare(b.id))
      const after = filter.cursor
      const rest = after === undefined ? all : all.filter(row => row.id > after)
      const slice = rest.slice(0, filter.limit ?? rest.length)
      const last = slice.at(-1)
      return {
        items: slice.map((row) => {
          const snoozed = inboxSnoozedUntil(row, actor.id, now)
          return {
            id: workspace.EntityId(row.id),
            rev: 1,
            kind: mapKind(row.kind),
            agent: row.from.kind === 'agent' ? row.from.resident : row.from.principal,
            title: row.title,
            body: row.body,
            ...(row.wording === undefined ? {} : { wording: JSON.parse(JSON.stringify(row.wording)) as JsonValue }),
            status: mapStatus(row.state),
            at: row.createdAt,
            later: isInboxDeferred(row, actor.id, now),
            ...(snoozed === undefined ? {} : { snoozedUntil: snoozed }),
            ...(row.risk === undefined ? {} : { risk: { level: row.risk.level } }),
            ...(row.toolCall === undefined
              ? {}
              : { toolCall: { toolName: row.toolCall.toolName, sessionId: row.toolCall.sessionId } }),
            ...(row.basis.trigger?.startsWith('chat:') === true ? { channelId: row.basis.trigger.slice('chat:'.length) } : {}),
            section: row.section,
            ...(row as { readonly entity?: Readonly<Record<string, unknown>> }).entity,
          }
        }),
        nextCursor: last !== undefined && slice.length < rest.length ? last.id : null,
      }
    },
    get() { return undefined },
  })
  const blocks: Array<{
    readonly id: string
    readonly title: string
    readonly day: number
    readonly from: number
    readonly to: number
    readonly who?: string
    readonly state?: string
    readonly spaceId?: string
  }> = []
  ctx.workspaceDomain.registerKind('block', {
    list(_filter, actor) {
      if (actor.kind !== 'human') return { items: [], nextCursor: null }
      const matching = blocks.filter(row => (row.spaceId === undefined || row.spaceId === actor.spaceId)
        && (row.who === undefined || row.who === actor.id))
      return {
        items: matching.map(row => ({
          id: workspace.EntityId(row.id),
          rev: 1,
          title: row.title,
          day: row.day,
          from: row.from,
          to: row.to,
          ...(row.who === undefined ? {} : { who: row.who }),
          ...(row.state === undefined ? {} : { state: row.state }),
        })),
        nextCursor: null,
      }
    },
    get() { return undefined },
  })
  const checklists = await ctx.storageDomain.open(homeChecklistDomain)
  const homeFork = await ctx.plugin(HomeDomain, {
    awaitingLimit: 4, dueTaskLimit: 20, awayRunLimit: 5, inboxScanLimit: 500, inboxProjectTitle: 'Inbox', ...config, checklists,
  })
  const domain = ctx.workspaceDomain
  const human = (principal: string): WorkspaceActor => ({ kind: 'human', id: principal, spaceId: space.id })
  const agent = (id: string): WorkspaceActor => ({ kind: 'agent', id, spaceId: space.id })
  const act = (name: string, input: unknown, actor: WorkspaceActor): Promise<ActResult> => domain.act(name, input, actor)
  const home = (actor: WorkspaceActor): (HomeFields & { id: string; rev: number }) | undefined =>
    domain.get('home', workspace.EntityId(actor.id), actor) as never
  return {
    ctx, registry, space, agentId, owner, member, project, inbox, blocks, checklists, domain, human, agent, act, home, residents,
    dispose: () => homeFork.dispose(),
  }
}

/** The value of an applied result, or a thrown description of the failure. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the caller names the value type the action returns
export function applied<T>(result: ActResult): { value: T; id: string; undo: NonNullable<Extract<ActResult, { ok: true }>['undo']> | undefined } {
  if (!result.ok) throw new Error(`expected ok, got ${result.status}: ${result.reason.key} ${JSON.stringify(result.reason.params)}`)
  return { value: result.value as T, id: result.id, undo: result.undo }
}

/**
 * Make the Space report extra or changed snapshot fields on top of its real state.
 * @param h - booted Host.
 * @param change - fields to replace, given the real snapshot.
 */
export function patchSnapshot(h: Awaited<ReturnType<typeof boot>>, change: (real: SpaceSnapshot) => Partial<SpaceSnapshot>): void {
  const real = h.registry.snapshot.bind(h.registry)
  vi.spyOn(h.registry, 'snapshot').mockImplementation((...args) => {
    const snapshot = real(...args)
    return { ...snapshot, ...change(snapshot) }
  })
}
