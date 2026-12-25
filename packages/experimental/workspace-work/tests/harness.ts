/** In-memory host for work-area tests: real Space ledger, storage domain, workspace domain, and work plugin. */

import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import type { HumanInboxItem, InboxChangeListener, NewInboxItem } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { ActResult, WorkspaceActor, WorkspaceChange } from '@moonweaveai/orsus-experimental-workspace-domain'
import * as work from '../src/index.ts'
import type { AutomationsServicePort, HostAutomationRuleView, HostAutomationRun } from '../src/automations.ts'
import type { WorkDomain } from '../src/kernel.ts'

/** Options controlling optional Host services mounted by {@link setup}. */
export interface SetupOptions {
  /** Mount the default in-memory `ctx.automations` bridge stub (defaults to `true`). */
  readonly automations?: boolean
}

function createMemoryAutomations(): AutomationsServicePort {
  const rules = new Map<string, HostAutomationRuleView>()
  const runsList: HostAutomationRun[] = []
  const runListeners = new Set<(change: { readonly runId: string; readonly ruleId: string }) => void>()
  let ruleSeq = 0
  let runSeq = 0
  const requireRule = (id: string): HostAutomationRuleView => {
    const rule = rules.get(id)
    if (rule === undefined) throw new Error(`rule ${id} not found`)
    return rule
  }
  return {
    create(input) {
      ruleSeq += 1
      const id = `rule-${ruleSeq}`
      const now = Date.now()
      const rule: HostAutomationRuleView = {
        id,
        scopePage: input.scopePage,
        authorizer: input.authorizer,
        name: input.name,
        trigger: input.trigger,
        conditions: input.conditions ?? { kind: 'all', of: [] },
        actions: [...input.actions],
        enabled: input.enabled ?? false,
        revision: 1,
        ...(input.overlap === undefined ? {} : { overlap: input.overlap }),
        ...(input.project === undefined ? {} : { project: input.project }),
        ...(input.notify === undefined ? {} : { notify: input.notify }),
        createdAt: now,
        updatedAt: now,
      }
      rules.set(id, rule)
      return Promise.resolve(rule)
    },
    update(id, patch) {
      const before = requireRule(id)
      const { project: priorProject, notify: priorNotify, ...rest } = before
      const next: HostAutomationRuleView = {
        ...rest,
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.trigger === undefined ? {} : { trigger: patch.trigger }),
        ...(patch.conditions === undefined ? {} : { conditions: patch.conditions }),
        ...(patch.actions === undefined ? {} : { actions: [...patch.actions] }),
        ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
        ...(patch.overlap === undefined ? {} : { overlap: patch.overlap }),
        ...(patch.project === null
          ? {}
          : patch.project === undefined
            ? (priorProject === undefined ? {} : { project: priorProject })
            : { project: patch.project }),
        ...(patch.notify === null
          ? {}
          : patch.notify === undefined
            ? (priorNotify === undefined ? {} : { notify: priorNotify })
            : { notify: patch.notify }),
        revision: before.revision + 1,
        updatedAt: Date.now(),
      }
      rules.set(id, next)
      return Promise.resolve(next)
    },
    remove(id) {
      rules.delete(id)
      return Promise.resolve()
    },
    get: id => rules.get(id),
    list: scopePage => [...rules.values()].filter(rule => scopePage === undefined || rule.scopePage === scopePage),
    previewRunNow(id) {
      const rule = requireRule(id)
      return {
        revision: rule.revision,
        wouldRun: rule.actions.map(action => typeof action['kind'] === 'string' ? action['kind'] : 'action'),
        needsApproval: false,
        disabled: !rule.enabled,
      }
    },
    runNow(id, editor) {
      const rule = requireRule(id)
      runSeq += 1
      const startedAt = Date.now()
      const run: HostAutomationRun = {
        id: `run-${runSeq}`,
        ruleId: id,
        ruleRevision: rule.revision,
        eventId: `manual-${runSeq}`,
        eventKind: typeof rule.trigger['kind'] === 'string' ? rule.trigger['kind'] : 'webhook',
        startedAt,
        finishedAt: startedAt,
        outcome: 'succeeded',
        manualBy: editor.principal,
        receipts: rule.actions.map((action, index) => ({
          index,
          kind: typeof action['kind'] === 'string' ? action['kind'] : 'action',
          status: 'done',
        })),
      }
      runsList.unshift(run)
      for (const listener of runListeners) listener({ runId: run.id, ruleId: id })
      return Promise.resolve(run)
    },
    dryRun: () => Promise.resolve({ actions: [] }),
    webhookSecret: () => Promise.resolve(undefined),
    test(id, event) {
      const rule = requireRule(id)
      return {
        matched: rule.trigger['kind'] === event.kind,
        conditionsPassed: true,
        wouldRun: rule.actions.map(action => typeof action['kind'] === 'string' ? action['kind'] : 'action'),
        needsApproval: false,
      }
    },
    runs(query) {
      const filtered = runsList.filter(run => query?.ruleId === undefined || run.ruleId === query.ruleId)
      return query?.limit === undefined ? filtered : filtered.slice(0, query.limit)
    },
    onRun(listener) {
      runListeners.add(listener)
      return () => { runListeners.delete(listener) }
    },
  }
}

class FakeInbox {
  readonly items: HumanInboxItem[] = []
  readonly listeners = new Set<InboxChangeListener>()

  post(item: NewInboxItem): Promise<HumanInboxItem> {
    const stored = { ...item, id: `item-${this.items.length + 1}`, state: 'open', createdAt: 1, basis: item.basis ?? {}, section: item.section ?? item.kind } as HumanInboxItem
    this.items.push(stored)
    return Promise.resolve(stored)
  }

  registerApproverPolicy(): () => void {
    return () => {}
  }

  onChange(listener: InboxChangeListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

/**
 * Read the engine a test host mounted.
 * @param ctx - the test host.
 * @returns the engine.
 */
export function automationsOf(ctx: Context): AutomationsServicePort {
  const engine = ctx.get('automations' as string) as AutomationsServicePort | undefined
  if (engine === undefined) throw new Error('no automations engine is mounted')
  return engine
}

/** Host, one Space with an owner, a member, and a guest, and a second Space. */
export async function setup(options: SetupOptions = {}) {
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
  const guest = (await registry.inviteMember(space.id, owner, 'Gus', 'guest', 'password-gus')).principalId
  const other = await registry.createSpace('Other')
  const stranger = (await registry.inviteMember(other.id, null, 'Sam', 'owner', 'password-sam')).principalId
  const inbox = new FakeInbox()
  const residents = new Map<string, { state: 'active' | 'archived'; charter: { personaPage: { spaceId: string }; autonomy: Record<string, number> } }>()
  const resident = (id: string, level: number): void => {
    residents.set(id, { state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { 'write-domain': level, task: level, workforce: level } } })
  }
  resident('ask', 2)
  resident('full', 3)
  ctx.provide('humanInbox', inbox as never)
  ctx.provide('residents', { get: (id: string) => residents.get(id) } as never)
  ctx.provide('autonomyCaps', { capOf: () => undefined } as never)
  ctx.provide('verifiedSpaceMember', ((peer: { member?: unknown }) => peer.member) as never)
  if (options.automations !== false) {
    ctx.provide('automations' as never, createMemoryAutomations() as never)
  }
  ctx.root.accessor('invocation', { get: () => undefined })
  await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 500 }))
  let workDomain: WorkDomain | undefined
  const openDomain = ctx.storageDomain.open.bind(ctx.storageDomain)
  ctx.storageDomain.open = async (...args) => {
    const opened = await openDomain(...args)
    if (args[0].name === work.workDomainSpec.name) workDomain = opened as never
    return opened
  }
  try {
    await ctx.plugin(work, work.Config({}))
  } finally {
    ctx.storageDomain.open = openDomain
  }
  if (workDomain === undefined) throw new Error('workspace-work did not open its storage domain')
  const changes: WorkspaceChange[] = []
  ctx.workspaceDomain.watch(change => changes.push(change))
  const human = (principal: string, spaceId = space.id): WorkspaceActor => ({ kind: 'human', id: principal, spaceId })
  const agent = (id: string): WorkspaceActor => ({ kind: 'agent', id, spaceId: space.id })
  return { ctx, domain: ctx.workspaceDomain, workDomain, registry, space, owner, guest, other, stranger, inbox, changes, human, agent }
}

export type Host = Awaited<ReturnType<typeof setup>>

/** Assert an applied result and return it. */
export function ok(result: ActResult): Extract<ActResult, { ok: true }> {
  if (!result.ok) throw new Error(`expected ok, got ${result.status}: ${result.reason.key}`)
  return result
}

/** The failure of a result that did not apply. */
export function failed(result: ActResult): Exclude<ActResult, { ok: true }> {
  if (result.ok) throw new Error('expected a failure')
  return result
}
