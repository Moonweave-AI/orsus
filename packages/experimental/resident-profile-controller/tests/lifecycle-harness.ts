/** Real organization composition for agent management tests, with calls made through the Gateway. */

import { expect, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Gateway from '@moonweaveai/cantilune-api-gateway'
import RemoteAccess from '@moonweaveai/cantilune-api-remote-access'
import * as Connection from '@moonweaveai/cantilune-client-connection'
import { Config as BusConfig, createAgentBusPlugin } from '@moonweaveai/cantilune-experimental-agent-bus'
import { Config as BudgetConfig, createBudgetPlugin } from '@moonweaveai/cantilune-experimental-budget'
import { Config as DutyConfig, createDutyPlugin } from '@moonweaveai/cantilune-experimental-duty'
import { Config as InboxConfig, createHumanInboxPlugin } from '@moonweaveai/cantilune-experimental-human-inbox'
import { Config as OrgConfig, createOrgPlugin, RoleId } from '@moonweaveai/cantilune-experimental-org'
import { ResidentId, TopicKey } from '@moonweaveai/cantilune-experimental-resident'
import * as SpacePeerAuth from '@moonweaveai/cantilune-experimental-space-peer-auth'
import { spacePeerBindRoute, spacePeerProofHeader } from '@moonweaveai/cantilune-experimental-space-peer-auth/src/protocol.ts'
import * as ToolMemory from '@moonweaveai/cantilune-experimental-tool-memory'
import * as workforcePlugin from '@moonweaveai/cantilune-experimental-workforce'
import Space from '@moonweaveai/cantilune-space'
import TokenMeter from '@moonweaveai/cantilune-token-meter'
import * as ToolTodo from '@moonweaveai/cantilune-tool-todo'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { InMemoryMemory } from '../../memory/tests/in-memory-memory.ts'
import { bootHost, type Disk } from '../../resident/tests/threads-fixtures.ts'
import ResidentProfileController from '../src/index.ts'
import type { ConfigInput } from '../src/config.ts'
import type { CreateAgentRequest } from '../src/types.ts'

export const TODO = '@moonweaveai/cantilune-tool-todo'
export const MEMORY = '@moonweaveai/cantilune-experimental-tool-memory'
export const MCP = 'mcp:github'

type Failure = { readonly code: string; readonly message: string; readonly details?: unknown }
type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Failure }

export function plainTool(name: string): ToolDefinition {
  return {
    name, description: name, parameters: {},
    output: { schema: { type: 'string' }, render: () => [] },
    execute: () => Promise.resolve('ok'),
  }
}

/** Provider of the MCP-style and unattested tools, attesting as the MCP client does. */
const hostTools = {
  name: 'test-host-tools',
  inject: ['tools'],
  apply(ctx: Context) {
    const mcp = plainTool('mcp_github_create_issue')
    ctx.tools.register(mcp)
    ctx.tools.attestEffect(mcp, { plugin: MCP, effect: 'write' })
    const own = plainTool('resident_charter')
    ctx.tools.register(own)
    ctx.tools.attestEffect(own, { plugin: '@moonweaveai/cantilune-experimental-tool-resident', effect: 'read', intrinsic: true })
    ctx.tools.register(plainTool('unattested_probe'))
  },
}

export interface Identity {
  readonly spaceId: string
  readonly owner: { readonly principalId: string; readonly token: string }
  readonly member: { readonly principalId: string; readonly token: string }
}

export interface BootOptions {
  readonly identity?: Identity | undefined
  readonly start?: Date
  readonly controller?: ConfigInput
  readonly budget?: boolean
  readonly maxResidents?: number
}

export async function boot(disk: Disk, options: BootOptions = {}) {
  const { identity: spaceMedia, start, budget = true, maxResidents } = options
  const holder: { identity?: Identity } = spaceMedia === undefined ? {} : { identity: spaceMedia }
  const host = await bootHost(disk, {
    presets: ['resident'],
    ...maxResidents === undefined ? {} : { config: { maxResidents } },
    ...start === undefined ? {} : { start },
    // The controller's own resolvers judge approvals, as in the shipped composition.
    charterResolver: {},
    setup: async (ctx) => {
      await ctx.plugin(Space)
    },
  })
  const { ctx, clock } = host
  let identity = holder.identity
  if (identity === undefined) {
    const { id: spaceId } = await ctx.spaceRegistry.createSpace('Organization')
    const invite = async (name: string, role: 'member') => {
      const invited = await ctx.spaceRegistry.inviteMember(spaceId, null, name, role, `pw-${name}`)
      const login = await ctx.spaceRegistry.login(spaceId, invited.name, `pw-${name}`)
      return { principalId: invited.principalId, token: login.token }
    }
    const owner = await invite('Olive', 'member')
    await ctx.spaceRegistry.setMember(spaceId, owner.principalId, 'owner')
    identity = { spaceId, owner, member: await invite('Mallory', 'member') }
  }
  await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
  await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: identity.owner.principalId }))
  await ctx.plugin(createAgentBusPlugin({ clock }), BusConfig({}))
  await ctx.plugin((scope) => { new InMemoryMemory(scope, () => clock.now()) })
  const duty = await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: 'mock/mock' }))
  await ctx.plugin(TokenMeter)
  if (budget) await ctx.plugin(createBudgetPlugin({ clock }), BudgetConfig({}))
  const credentials = new MemoryCredentials(ctx, { VAULT_API: 'secret' })
  const workforce = await ctx.plugin(workforcePlugin, {})
  await vi.waitFor(() => { expect(ctx.get('residentRevocation')).toBeDefined() })
  await ctx.plugin(ToolMemory, ToolMemory.Config({}))
  await ctx.plugin(ToolTodo, ToolTodo.Config({ allowParallelInProgress: false }))
  await ctx.plugin(hostTools)
  await ctx.plugin(Connection)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(Gateway)
  await ctx.plugin(SpacePeerAuth)
  const controller = await ctx.plugin(ResidentProfileController, options.controller ?? {})

  const shared = ctx.connection.createSharedFetchHandler('/api')
  const rpcFetch = async (path: string, init: RequestInit) =>
    shared.fetch(new Request(new URL(path, 'http://worker.test'), init), ctx.connection.browserPeer)
  const bind = async (token: string) => {
    const response = await rpcFetch(spacePeerBindRoute, { method: 'POST', headers: { authorization: `Bearer ${token}` } })
    return (await response.json() as { proof: string }).proof
  }
  const proofs = { owner: await bind(identity.owner.token), member: await bind(identity.member.token) }

  const call = async <T>(method: string, request?: unknown, as: keyof typeof proofs = 'owner'): Promise<Result<T>> => {
    const response = await rpcFetch(`/api/residentProfile/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [spacePeerProofHeader]: proofs[as] },
      body: JSON.stringify({
        type: 'client-request', rpcId: 'rpc-1', method: `residentProfile/${method}`,
        payload: { args: request === undefined ? {} : { request } },
      }),
    })
    return (await response.json() as { result: Result<T> }).result
  }
  const must = async <T>(method: string, request?: unknown, as: keyof typeof proofs = 'owner'): Promise<T> => {
    const result = await call<T>(method, request, as)
    if (!result.ok) throw new Error(`${method} failed: ${result.error.code} ${result.error.message}`)
    return result.value
  }
  const refusal = async (method: string, request?: unknown, as: keyof typeof proofs = 'owner') => {
    const result = await call(method, request, as)
    if (result.ok) throw new Error(`${method} unexpectedly succeeded: ${JSON.stringify(result.value)}`)
    return result.error
  }
  const creation = (overrides: Partial<CreateAgentRequest> = {}): CreateAgentRequest => ({
    requestId: 'create-1', name: 'Nova', model: 'mock/mock', systemPrompt: 'Research the market.',
    pluginPermissions: { [TODO]: 'write', [MEMORY]: 'read' }, ...overrides,
  })
  const vacantRole = async (name = 'Analyst') => {
    const circle = await ctx.org.createCircle({ name: `${name} circle`, purpose: 'Research', domains: ['research'] })
    const role = await ctx.org.createRole({ circleId: circle.id, name, purpose: 'Analyze', accountabilities: ['Report'] })
    return { circleId: circle.id, roleId: role.id }
  }
  const openAssignment = (roleId: string) =>
    ctx.org.assignments(RoleId(roleId)).find(assignment => assignment.until === undefined)
  /** Archive and restore end organization assignments, which must end strictly after they start. */
  const tick = async () => { await clock.advance(1_000) }
  /** Whether any admission gate still lets the resident open a thread. */
  const admits = async (id: string) => await ctx.residents.openThread(ResidentId(id), TopicKey('main'))
    .then(() => true, () => false)
  return {
    ...host, identity, credentials, controller, workforce, duty,
    call, must, refusal, creation, vacantRole, openAssignment, admits, tick,
  }
}
