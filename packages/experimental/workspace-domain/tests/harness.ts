/** In-memory host for workspace-domain tests: real Space ledger and storage domain, fake inbox and residents. */

import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import type { HumanInboxItem, InboxChange, InboxApproverPolicy, InboxChangeListener, NewInboxItem } from '@moonweaveai/orsus-experimental-human-inbox/types'
import { z } from 'zod'
import * as plugin from '../src/index.ts'
import { WorkspaceActionForbidden, WorkspaceActionInvalid, EntityId, type ActionDefinition, type WorkspaceActor, type WorkspaceChange, type WorkspaceDomainService } from '../src/index.ts'

/** Fake `ctx.humanInbox`: stores posted items and lets a test settle them. */
export class FakeInbox {
  readonly items: HumanInboxItem[] = []
  readonly listeners = new Set<InboxChangeListener>()
  failPost: Error | undefined

  post(item: NewInboxItem): Promise<HumanInboxItem> {
    if (this.failPost !== undefined) return Promise.reject(this.failPost)
    const stored = { ...item, id: `item-${this.items.length + 1}`, state: 'open', createdAt: 1, basis: item.basis ?? {}, section: item.section ?? item.kind } as HumanInboxItem
    this.items.push(stored)
    return Promise.resolve(stored)
  }

  get(id: string): HumanInboxItem | undefined {
    return this.items.find(item => item.id === id)
  }

  readonly policies: InboxApproverPolicy[] = []
  registerApproverPolicy(policy: InboxApproverPolicy): () => void {
    this.policies.push(policy)
    return () => { this.policies.splice(this.policies.indexOf(policy), 1) }
  }
  onChange(listener: InboxChangeListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Settle an item the way the inbox does and notify observers. */
  settle(index: number, state: HumanInboxItem['state'], by: { kind: 'human'; principal: string } | { kind: 'agent'; resident: string } | undefined, type: InboxChange['type'] = 'decided'): void {
    const item = { ...this.items[index]!, state, ...by === undefined ? {} : { decision: { verdict: state === 'approved' ? 'approved' : 'rejected', by, at: 2 } } } as HumanInboxItem
    this.items[index] = item
    for (const listener of this.listeners) listener({ type, item })
  }
}

export interface Resident {
  state: 'active' | 'archived'
  charter: { personaPage: { spaceId: string }; autonomy: Record<string, number> }
}

const note = z.object({ id: z.string().min(1), text: z.string() })

/** Host plus the people and agents most tests need. */
export async function setup() {
  // Ledger rows sort by millisecond, so every row gets its own tick.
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
  const inbox = new FakeInbox()
  const residents = new Map<string, Resident>()
  const resident = (id: string, state: Resident['state'] = 'active', level = 2, spaceId = space.id): void => {
    residents.set(id, { state, charter: { personaPage: { spaceId }, autonomy: { 'write-domain': level, workforce: level } } })
  }
  resident('ask')
  resident('full', 'active', 3)
  resident('capped', 'active', 4)
  resident('gone', 'archived')
  resident('abroad', 'active', 2, other.id)
  ctx.provide('humanInbox', inbox as never)
  ctx.provide('residents', { get: (id: string) => residents.get(id) } as never)
  ctx.provide('autonomyCaps', { capOf: (id: string) => id === 'capped' ? { level: 1 } : undefined } as never)
  ctx.provide('verifiedSpaceMember', (peer: { member?: { spaceId: string; principalId: string } }) => peer.member as never)
  let invocation: { peer: object } | undefined
  ctx.root.accessor('invocation', { get: () => invocation })
  const mount = () => ctx.plugin(plugin, plugin.Config({ approvalTtlMinutes: 60, activityPageSize: 3, activityScanLimit: 10 }))
  let mounted = await mount()
  const domain: WorkspaceDomainService = ctx.workspaceDomain
  const changes: WorkspaceChange[] = []
  domain.watch(change => changes.push(change))
  const human = (principal: string, spaceId = space.id): WorkspaceActor => ({ kind: 'human', id: principal, spaceId })
  const agent = (id: string, spaceId = space.id): WorkspaceActor => ({ kind: 'agent', id, spaceId })
  return {
    ctx, registry, space, owner, member, guest, stranger, other, inbox, residents, resident, domain, changes, human, agent,
    setInvocation: (value: typeof invocation) => { invocation = value },
    /** Unmount and mount the plugin over the same storage, as a Host restart does. */
    restart: async (): Promise<WorkspaceDomainService> => {
      await mounted.dispose()
      mounted = await mount()
      return ctx.workspaceDomain
    },
  }
}

export type Host = Awaited<ReturnType<typeof setup>>

/** An in-memory `note` kind with routine, sensitive, never, and binding actions for authority tests. */
export function registerNotes(host: Host, actions: { applyFails?: () => never | undefined } = {}) {
  const notes = new Map<string, { text: string; rev: number }>()
  const used = new Set<string>()
  /** Member whose stored allowance covers `note.cap` calls, when a test sets one. */
  const allowance: { by?: string } = {}
  const entity = (id: string) => ({ id: EntityId(id), rev: notes.get(id)!.rev, text: notes.get(id)!.text })
  const adapter = {
    list: () => ({ items: [...notes.keys()].map(entity), nextCursor: null }),
    get: (id: string) => notes.has(id) ? entity(id) : undefined,
  }
  const put = (id: string, text: string) => {
    const rev = (notes.get(id)?.rev ?? 0) + 1
    notes.set(id, { text, rev })
    return { value: { id, rev }, patches: [{ kind: 'note', id: EntityId(id), rev, op: 'put' as const }] }
  }
  const dispose = [
    host.domain.registerKind('note', adapter),
    host.domain.registerAction('note.write', {
      authority: 'routine', input: note,
      plan: (input) => {
        const before = notes.get(input.id)?.text
        return {
          target: { kind: 'note', id: EntityId(input.id), label: input.id }, text: { key: 'note.written' },
          apply: () => { actions.applyFails?.(); return Promise.resolve(put(input.id, input.text)) },
          inverse: () => before === undefined ? { action: 'note.drop', input: { id: input.id } } : { action: 'note.write', input: { id: input.id, text: before } },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof note>, { id: string; rev: number }>),
    host.domain.registerAction('note.drop', {
      authority: 'sensitive', input: z.object({ id: z.string() }),
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id) }, text: { key: 'note.dropped', params: { id: input.id } },
        ask: { key: 'note.drop-ask', params: { id: input.id } }, consequence: { key: 'note.drop-consequence' },
        bindings: used.has(input.id) ? [{ kind: 'run', id: EntityId('run-1'), why: 'run' }] : [],
        apply: () => {
          const rev = (notes.get(input.id)?.rev ?? 0) + 1
          notes.delete(input.id)
          return Promise.resolve({ value: null, patches: [{ kind: 'note', id: EntityId(input.id), rev, op: 'drop' as const }] })
        },
      }),
    }),
    host.domain.registerAction('note.raise', {
      authority: 'routine', input: z.object({ id: z.string(), to: z.enum(['routine', 'sensitive', 'never']) }),
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id), label: input.id }, text: { key: 'note.raised' }, authority: input.to,
        apply: () => Promise.resolve({ value: null, patches: [] }),
      }),
    }),
    host.domain.registerAction('note.touch', {
      authority: 'routine', input: z.object({ id: z.string() }),
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id), label: input.id }, text: { key: 'note.touched' },
        bindings: used.has(input.id) ? [{ kind: 'run', id: EntityId('run-1'), why: 'run' }] : [],
        apply: () => Promise.resolve({ value: null, patches: [] }),
      }),
    }),
    host.domain.registerAction('note.forbid', {
      authority: 'routine', input: z.object({}),
      plan: (_input, actor) => ({
        target: { kind: 'note', id: EntityId('f') }, text: { key: 'note.forbidden' },
        ...actor.kind === 'agent' ? { forbid: { key: 'note.agents-cannot' } } : {},
        apply: () => Promise.resolve({ value: null, patches: [] }),
      }),
    }),
    host.domain.registerAction('note.invite', {
      authority: 'routine', input: z.object({ person: z.string() }),
      plan: input => ({
        target: { kind: 'note', id: EntityId('i') }, text: { key: 'note.invited' }, sensitive: input.person === 'human',
        apply: () => Promise.resolve({ value: null, patches: [] }),
      }),
    }),
    host.domain.registerAction('note.view', {
      authority: 'routine', input: z.object({ id: z.string() }),
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id) }, text: { key: 'note.viewed' }, silent: true,
        inverse: () => ({ action: 'note.touch', input: { id: input.id } }),
        apply: () => Promise.resolve({ value: input.id, patches: [] }),
      }),
    }),
    host.domain.registerAction('note.cap', {
      authority: 'sensitive', input: z.object({ id: z.string() }),
      plan: input => ({
        target: { kind: 'note', id: EntityId(input.id) }, text: { key: 'note.capped' }, capability: 'note-cap',
        apply: () => Promise.resolve({ value: input.id, patches: [] }),
      }),
      preapproval: () => Promise.resolve(allowance.by),
    }),
    host.domain.registerKind('soft', { list: () => ({ items: [], nextCursor: null }), get: id => ({ id, rev: 2 }) }),
    host.domain.registerAction('soft.archive', {
      authority: 'routine', input: z.object({}),
      plan: () => ({
        target: { kind: 'soft', id: EntityId('s') }, text: { key: 'soft.archived' },
        apply: () => Promise.resolve({ value: null, patches: [{ kind: 'soft', id: EntityId('s'), rev: 2, op: 'drop' as const }] }),
        inverse: () => ({ action: 'note.touch', input: { id: 's' } }),
      }),
    }),
    host.domain.registerAction('ghost.make', {
      authority: 'routine', input: z.object({}),
      plan: () => ({
        target: { kind: 'ghost', id: EntityId('g') }, text: { key: 'ghost.made' },
        apply: () => Promise.resolve({ value: null, patches: [{ kind: 'ghost', id: EntityId('g'), rev: 1, op: 'put' as const }] }),
      }),
    }),
    host.domain.registerAction('note.nuke', {
      authority: 'never', input: z.object({}), plan: () => ({
        target: { kind: 'note', id: EntityId('all') }, text: { key: 'note.nuked' }, apply: () => Promise.resolve({ value: null, patches: [] }),
      }),
    }),
    host.domain.registerAction('note.bad', {
      authority: 'routine', input: z.object({ mode: z.enum(['plan-invalid', 'plan-forbidden', 'plan-throws', 'apply-invalid', 'apply-throws']) }),
      plan: (input) => {
        if (input.mode === 'plan-invalid') throw new WorkspaceActionInvalid({ key: 'note.bad-plan' })
        if (input.mode === 'plan-forbidden') {
          throw new WorkspaceActionForbidden({ key: 'note.barred' }, { kind: 'note', id: EntityId('bad'), label: 'Bad' }, { key: 'note.tried-bad' })
        }
        if (input.mode === 'plan-throws') throw new Error('plan exploded')
        return {
          target: { kind: 'note', id: EntityId('bad') }, text: { key: 'note.bad' },
          apply: () => Promise.reject(input.mode === 'apply-invalid' ? new WorkspaceActionInvalid({ key: 'note.bad-apply' }) : new Error('apply exploded')),
        }
      },
    }),
  ]
  return { notes, used, allowance, dispose: () => { for (const d of dispose) d() } }
}
