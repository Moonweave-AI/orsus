/** Test host: tool runtime, a bound resident with a Space, the ledger workspace double, and optional services. */

import { onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SessionStore, { Session, SessionId } from '@moonweaveai/orsus-session'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import ToolRuntime, { type ToolDefinition, type ToolExecutionResult } from '@moonweaveai/orsus-tools'
import type { AutonomyService, ToolClassifier } from '@moonweaveai/orsus-experimental-autonomy'
import type { AgendaProvider } from '@moonweaveai/orsus-experimental-duty'
import type { HeartbeatService } from '@moonweaveai/orsus-experimental-heartbeat'
import type { ResidentBindingService, ResidentRoleTitleSource, ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type SpaceRegistry from '@moonweaveai/orsus-space'
import type { WorkspaceDomainService } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { SkillRegistration, SkillRegistry } from '@moonweaveai/orsus-skill'
import * as PackLife from '../src/index.ts'
import { FakeWorkspace } from './workspace-fake.ts'

/** A running host. */
export interface Host {
  readonly ctx: Context
  readonly workspace: FakeWorkspace
  readonly agent: Agent
  /** Classifiers registered on the autonomy double. */
  readonly classifiers: ToolClassifier[]
  /** Agenda providers registered on the heartbeat double, by class. */
  readonly agendas: Map<string, AgendaProvider>
  /** Skills registered on the skill double. */
  readonly skills: SkillRegistration[]
  /** Role title sources registered on the resident double. */
  readonly roleTitleSources: ResidentRoleTitleSource[]
  /** Names of the fake page tools that actually ran. */
  readonly clicks: string[]
  /** Text of every approval request raised. */
  readonly approvals: string[]
  run(name: string, args?: unknown, agent?: Agent | null): Promise<ToolExecutionResult>
}

/** Optional services to mount before the pack. */
export interface HostOptions {
  readonly heartbeat?: boolean
  readonly autonomy?: boolean
  readonly skills?: boolean
  readonly config?: PackLife.ConfigInput
  readonly timeZone?: string
  /** Mount the approval service and answer each request with allowed-once. */
  readonly approve?: boolean
  /** Leave the session unbound to a resident, so the actor is the Space owner. */
  readonly human?: boolean
  /** Give the bound resident no Space on its persona page. */
  readonly noPersonaSpace?: boolean
  /** Optional charter role assigned to the bound resident. */
  readonly residentRole?: { readonly title: string; readonly roleId?: string }
}

/**
 * Boot a host and mount the pack.
 * @param options - optional services and pack configuration.
 * @returns the host.
 */
export async function boot(options: HostOptions = {}): Promise<Host> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, { mode: 'native' })
  const workspace = new FakeWorkspace()
  const bindings: ResidentBindingService = { boundResidentId: () => ResidentId('res-1') }
  if (options.human !== true) ctx.provide('residentBindings', bindings)
  const registry: Pick<SpaceRegistry, 'listSpaces' | 'getSpace' | 'getPrincipal' | 'hasLeftSpace' | 'listMembers' | 'getSessionWorkSet' | 'getAccountScope'> = {
    listSpaces: () => [{ id: 'space-1', archived: false } as ReturnType<SpaceRegistry['listSpaces']>[number]],
    getSpace: () => undefined,
    getPrincipal: id => id === 'owner-1' ? { id, kind: 'local-user' } as ReturnType<SpaceRegistry['getPrincipal']> : undefined,
    listMembers: () => [{ principalId: 'owner-1', role: 'owner', status: 'active' } as ReturnType<SpaceRegistry['listMembers']>[number]],
    getSessionWorkSet: () => undefined,
    hasLeftSpace: () => false,
    getAccountScope: () => ({ mode: 'unrestricted' }),
  }
  ctx.provide('spaceRegistry', registry as SpaceRegistry)
  const roleTitleSources: ResidentRoleTitleSource[] = []
  const residents: Pick<ResidentService, 'get' | 'registerRoleTitles'> = {
    get: () => options.noPersonaSpace === true
      ? undefined
      : ({
        charter: {
          personaPage: { spaceId: 'space-1', pageId: 'p' },
          ...options.residentRole === undefined ? {} : { role: options.residentRole },
        },
      } as ReturnType<ResidentService['get']>),
    registerRoleTitles: (source) => {
      roleTitleSources.push(source)
      return () => {
        const idx = roleTitleSources.indexOf(source)
        if (idx >= 0) roleTitleSources.splice(idx, 1)
      }
    },
  }
  ctx.provide('residents', residents as ResidentService)
  ctx.provide('workspaceDomain', workspace.port as WorkspaceDomainService)
  const classifiers: ToolClassifier[] = []
  const agendas = new Map<string, AgendaProvider>()
  const skills: SkillRegistration[] = []
  if (options.heartbeat === true) {
    const heartbeat: Pick<HeartbeatService, 'registerAgenda' | 'spec'> = {
      registerAgenda: (kind, provider) => { agendas.set(kind, provider); return () => { agendas.delete(kind) } },
      spec: () => options.timeZone === undefined ? undefined : { timeZone: options.timeZone } as ReturnType<HeartbeatService['spec']>,
    }
    ctx.provide('heartbeat', heartbeat as HeartbeatService)
  }
  if (options.autonomy === true) {
    const autonomy: Pick<AutonomyService, 'registerClassifier'> = {
      registerClassifier: (classifier) => {
        classifiers.push(classifier)
        return () => { classifiers.splice(classifiers.indexOf(classifier), 1) }
      },
    }
    ctx.provide('autonomy', autonomy as AutonomyService)
  }
  if (options.skills === true) {
    const registry: Pick<SkillRegistry, 'register'> = {
      register: (skill: SkillRegistration) => { skills.push(skill); return () => { skills.splice(skills.indexOf(skill), 1) } },
    }
    ctx.provide('skills', registry as SkillRegistry)
  }
  const clicks: string[] = []
  const approvals: string[] = []
  if (options.approve === true) {
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    ctx.on('approval/request', (request): Promise<'allowed-once'> => { approvals.push(JSON.stringify(request)); return Promise.resolve('allowed-once') }, { prepend: true })
  }
  for (const name of ['browser_click', 'browser_snapshot']) {
    const tool: ToolDefinition = {
      name, description: name, parameters: { selector: { type: 'string' }, element: { type: 'string' }, url: { type: 'string' } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => { clicks.push(name); return Promise.resolve(`ran:${name}`) },
    }
    ctx.tools.register(tool)
  }
  await ctx.plugin(PackLife, PackLife.Config(options.config ?? {}))
  const session = Session.create(SessionId('s1'))
  session.append('turn/start', { turn: 1 })
  const agent: Pick<Agent, 'id' | 'session'> = { id: session.id, session }
  let n = 0
  return {
    ctx, workspace, agent: agent as Agent, classifiers, agendas, skills, roleTitleSources, clicks, approvals,
    run: (name, args = {}, who = agent as Agent | null) => ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId(`c${String(++n)}`), name, arguments: args, ...who === null ? {} : { agent: who },
    }),
  }
}

/**
 * First text block of a tool result.
 * @param result - the result.
 * @returns its text, or an empty string.
 */
export function textOf(result: ToolExecutionResult): string {
  const block = result.content[0]
  return block?.type === 'text' ? block.text : ''
}
