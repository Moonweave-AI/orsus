/** Real environment service, bindings, and tool registry with fake providers, shared by the tool tests. */

import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  Config as EnvironmentConfig, createEnvironmentPlugin, EnvironmentBindingConfig, EnvironmentBindings,
  type EnvironmentBindingConfig as BindingConfigType,
} from '@moonweaveai/cantilune-experimental-environment'
import type { EgressService } from '@moonweaveai/cantilune-experimental-environment-egress'
import type {} from '@moonweaveai/cantilune-user-approval'
import type { Session, SessionEvent, SessionId } from '@moonweaveai/cantilune-session'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime, { type ToolDefinition, type ToolRunContext } from '@moonweaveai/cantilune-tools'
import { createFakeProvider, provideBindingServices, type FakeProviderHarness } from '../../environment/tests/support.ts'
import * as plugin from '../src/index.ts'

export const IMAGE = `cantilune/env-core@sha256:${'a'.repeat(64)}`
export const OTHER_IMAGE = `cantilune/env-gpu@sha256:${'c'.repeat(64)}`

/** Builds a test double that implements only the members a test reads. */
export function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

/** An Agent double with a session header and a settable status. */
export function fakeAgent(id: string, status: 'idle' | 'running' = 'idle'): { agent: Agent; setStatus: (next: 'idle' | 'running') => void } {
  let current = status
  const session = fakeOf<Session>({
    id,
    header: { id, cwd: '/work/project-a', isSeeded: false },
    append: () => {},
    snapshotEvents: () => [],
  })
  return { agent: { id: id as SessionId, session, get status() { return current } } as Agent, setStatus: (next) => { current = next } }
}

export interface Harness {
  readonly ctx: Context
  readonly docker: FakeProviderHarness
  readonly bindings: EnvironmentBindings
  readonly agents: Map<string, Agent>
  /** The registered `environment` tool. */
  tool(): ToolDefinition
  /** Run the tool body for one Agent. */
  run(agent: Agent, args: object, signal?: AbortSignal, callId?: string): Promise<{ [key: string]: unknown }>
  /** Log the approval audit pair the approval service writes for one call. */
  approve(agent: Agent, callId?: string, origin?: { by?: string; source?: 'inbox' | 'policy' }): void
  bind(agent: Agent, mode?: 'own' | 'project' | 'host' | 'ephemeral', residentId?: string): Promise<void>
  dispose(): Promise<void>
}

/**
 * Boot the environment service with a fake `docker` provider, the binding row, the tool registry, and this plugin.
 * @param options - plugin config and whether to skip loading this plugin.
 * @returns the harness.
 */
export async function boot(options: { config?: Partial<plugin.Config>; mount?: boolean; image?: string } = {}): Promise<Harness> {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-12-04T08:00:00.000Z'))
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(createEnvironmentPlugin({ clock, hostWorkspacePath: () => '/work' }), EnvironmentConfig({ defaultImage: options.image ?? IMAGE, providers: ['docker'] }))
  const docker = createFakeProvider({ kind: 'docker', reconfigure: true })
  ctx.environments.registerProvider(docker.provider)
  const agents = new Map<string, Agent>()
  ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => agents.get(id) }))
  provideBindingServices(ctx)
  const mode: BindingConfigType['mode'] = 'none'
  await ctx.plugin(EnvironmentBindings, EnvironmentBindingConfig({ mode }))
  if (options.mount !== false) await ctx.plugin(plugin, plugin.Config(options.config ?? {}))
  const harness: Harness = {
    ctx, docker, bindings: ctx.environmentBindings, agents,
    tool: () => ctx.tools.get('environment')!,
    run: async (agent, args, signal = new AbortController().signal, callId = 'call-1') => {
      const exec = fakeOf<ToolRunContext>({ agent, signal, callId })
      return await harness.tool().execute(args, exec) as { [key: string]: unknown }
    },
    approve: (agent, callId = 'call-1', origin = { by: 'alice', source: 'inbox' }) => {
      const id = `approval-${callId}`
      ctx.emit('session/event', agent.session, fakeOf<SessionEvent>({ type: 'approval/asked', data: { id, toolName: 'environment', callId } }))
      ctx.emit('session/event', agent.session, fakeOf<SessionEvent>({ type: 'approval/decided', data: { id, outcome: 'allowed-once', ...origin } }))
    },
    bind: async (agent, bindMode = 'own', residentId) => {
      agents.set(agent.id, agent)
      await ctx.environmentBindings.bind(agent, { mode: bindMode }, { source: 'command', residentId })
    },
    dispose: () => ctx.fiber.dispose(),
  }
  return harness
}

/**
 * Provide an egress double that keeps one policy per environment.
 * @param ctx - Host context.
 * @param options - starting allow list, or `none` for an environment without a stored policy.
 * @returns the recorded widenings.
 */
export function provideEgress(ctx: Context, options: { allow?: string[]; none?: boolean } = {}) {
  const widenings: {
    id: string
    revision: number
    domains: readonly string[] | undefined
    approvedBy: string
    reason: string | undefined
  }[] = []
  let policy = { posture: 'balanced' as const, allow: options.allow ?? [], deny: [] as string[], revision: 1 }
  const egress = fakeOf<EgressService>({
    getPolicy: () => options.none === true ? undefined : policy,
    widenPolicy: (
      id: string, revision: number, widening: { allowDomains?: readonly string[]; approvedBy: { id: string }; reason?: string },
    ) => {
      widenings.push({ id, revision, domains: widening.allowDomains, approvedBy: widening.approvedBy.id, reason: widening.reason })
      policy = { ...policy, allow: [...policy.allow, ...widening.allowDomains ?? []], revision: revision + 1 }
      return Promise.resolve(policy)
    },
  })
  ctx.provide('egress', egress)
  return { widenings }
}
