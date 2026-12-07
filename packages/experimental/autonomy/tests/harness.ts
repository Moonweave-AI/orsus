/** Test host: tool registry, fake resident charters and worktree, and the autonomy plugin. */

import { onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import SessionStore, { Session, SessionId } from '@moonweaveai/cantilune-session'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime, { type Config as ToolConfig, type ToolDefinition, type ToolExecutionResult } from '@moonweaveai/cantilune-tools'
import type WorkingDirectoryService from '@moonweaveai/cantilune-working-directory'
import {
  CharterApprovalRejected, ResidentSessionUnbound, ResidentToolPolicySeat,
  type Charter, type ResidentBindingService, type ResidentCharterService, type ResidentControlService, type ResidentService,
} from '@moonweaveai/cantilune-experimental-resident'
import { DutyId, ResidentId, type ActionClass, type AutonomyLevel, type ResidentView } from '@moonweaveai/cantilune-experimental-resident/types'
import * as Autonomy from '../src/index.ts'

export { DutyId, ResidentId }
export const WORKTREE = '/work/tree'

/** A charter whose matrix is L4 everywhere except the given classes. */
export function charter(levels: Partial<Record<ActionClass, AutonomyLevel>> = {}, residentId = 'ada'): Charter {
  const all: Record<ActionClass, AutonomyLevel> = {
    'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 4,
    'external-send': 2, 'merge-deploy': 2, 'spend': 2, 'workforce': 1,
  }
  return {
    residentId: ResidentId(residentId), revision: 1, role: { title: 'Analyst' }, purpose: 'test',
    domains: [], accountabilities: [], duties: [], autonomy: { ...all, ...levels },
    budget: {}, scopes: [], escalation: [], quietHours: [], presetId: 'p',
    personaPage: { spaceId: 's', pageId: 'p' }, kpis: [],
  }
}

/** An Agent handle with the members autonomy reads. */
export function agentOf(id: string, ctx?: Context): Agent {
  const session = ctx === undefined ? Session.create(SessionId(id)) : ctx.sessions.create(SessionId(id))
  const handle: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
  return handle as Agent
}

/** Resident owners a test controls: live resident views and the principals that count as persona-page editors. */
export interface CapOwners {
  readonly residents: Map<string, ResidentView>
  readonly editors: Set<string>
}

/**
 * Provide storage and the Resident services that Autonomy caps need, backed by test-controlled state.
 * @param ctx - context to provide the services on.
 * @param media - durable storage shared by successive hosts of one test.
 * @returns the live resident views and the editor principals.
 */
export async function mountCapOwners(ctx: Context, media = new MemoryStorageMedia()): Promise<CapOwners> {
  if (ctx.get('storageDomain') === undefined) await mountMemoryStorageDomain(ctx, { media })
  const residents = new Map<string, ResidentView>()
  const editors = new Set<string>(['editor'])
  if (ctx.get('residents') === undefined) ctx.provide('residents', { get: id => residents.get(id) } as ResidentService)
  const controls: Pick<ResidentControlService, 'verifyEditor'> = {
    verifyEditor: (_id, approval) => editors.has(approval.principal)
      ? Promise.resolve()
      : Promise.reject(new CharterApprovalRejected(approval.principal, 'not-an-editor')),
  }
  ctx.provide('residentControls', controls as ResidentControlService)
  return { residents, editors }
}

/**
 * A live resident view for tests.
 * @param id - resident id.
 * @param state - lifecycle state.
 * @returns the view.
 */
export function residentView(id: string, state: ResidentView['state'] = 'active'): ResidentView {
  return { id: ResidentId(id), name: id, state, charterRevision: 1, charter: charter({}, id), createdAt: 0 }
}

export interface Host {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly owners: CapOwners
  /** The mounted autonomy plugin. */
  readonly plugin: { dispose(): unknown }
  readonly service: Autonomy.AutonomyService
  readonly calls: string[]
  readonly charters: Map<string, Charter>
  readonly bindings: Map<string, ResidentId>
  bind(agent: Agent, charter: Charter): void
  run(agent: Agent | undefined, name: string, args?: unknown): Promise<ToolExecutionResult>
}

/** Install the same fallback seat as an opted-in Resident plugin. */
export function mountPolicySeat(ctx: Context, bindings: ResidentBindingService): void {
  const seat = new ResidentToolPolicySeat(bindings, id => ctx.sessions.get(id))
  ctx.effect(function* () {
    yield ctx.tools.guardBody(seat.guard)
    yield seat.activate()
  })
  ctx.provide('residentToolPolicy', seat)
}

/** Boot a host with tools that record each real execution in `calls`. */
export async function boot(config: Autonomy.ConfigInput = {}, extraTools: readonly string[] = [], mode: ToolConfig['mode'] = 'native', prepare?: (ctx: Context) => Promise<void>, media?: MemoryStorageMedia): Promise<Host> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SessionStore)
  const calls: string[] = []
  const charters = new Map<string, Charter>()
  const bindings = new Map<string, ResidentId>()
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, { mode })
  const service: Pick<ResidentCharterService, 'charterForSession'> = {
    charterForSession(session) {
      const found = charters.get(session)
      if (found === undefined) throw new ResidentSessionUnbound(session)
      return found
    },
  }
  ctx.provide('residentCharters', service as ResidentCharterService)
  const residentBindings: ResidentBindingService = { boundResidentId: session => bindings.get(session) }
  ctx.provide('residentBindings', residentBindings)
  mountPolicySeat(ctx, residentBindings)
  const directory: Pick<WorkingDirectoryService, 'get' | 'ensure'> = { get: () => WORKTREE, ensure: () => Promise.resolve(WORKTREE) }
  ctx.provide('workingDirectory', directory as WorkingDirectoryService)
  const clock = createFakeClock(new Date('2026-11-13T09:00:00.000Z'))
  await prepare?.(ctx)
  const owners = await mountCapOwners(ctx, media)
  const plugin = await ctx.plugin(Autonomy.createAutonomyPlugin({ clock }), Autonomy.Config(config))
  for (const name of ['write', 'edit', 'str_replace_editor', 'bash', 'pwsh', 'read', 'web_fetch', 'todo_write', 'mcp_send', 'mail', ...extraTools]) {
    const tool: ToolDefinition = {
      name, description: name, parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => { calls.push(name); return Promise.resolve(`ran:${name}`) },
    }
    ctx.tools.register(tool)
  }
  let n = 0
  return {
    ctx, clock, owners, plugin, service: ctx.autonomy, calls, charters, bindings,
    bind(agent, charter) {
      bindings.set(agent.id, charter.residentId)
      charters.set(agent.id, charter)
      owners.residents.set(charter.residentId, residentView(charter.residentId))
    },
    run: (agent, name, args = {}) => ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId(`c${++n}`), name, arguments: args, ...agent ? { agent } : {},
    }),
  }
}

/** Capture a turn that the test expects to be open. */
export function turnToken(service: Autonomy.AutonomyService, session: Session): Autonomy.AutonomyTurnToken {
  const token = service.turnToken(session)
  if (token === undefined) throw new Error('test needs an open autonomy turn')
  return token
}

/** First text block of a result. */
export function textOf(result: ToolExecutionResult): string {
  const block = result.content[0]
  return block?.type === 'text' ? block.text : ''
}
