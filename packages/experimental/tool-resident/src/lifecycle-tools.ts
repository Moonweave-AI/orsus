/**
 * `agent_create`, `agent_configure`, `agent_retire`, and `agent_restore`: thin model-tool wrappers over
 * `ctx.agentLifecycle`. Each is classified `workforce`, so the autonomy gate asks a member at L2 and lets the call
 * run at L3. The service keeps the result inside the calling agent's own permissions.
 * @module @moonweaveai/cantilune-experimental-tool-resident/src/lifecycle-tools
 */

import type { Context } from '@moonweaveai/cordis'
import type { AgentPluginPermission } from '@moonweaveai/cantilune-experimental-resident-profile-controller'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/cantilune-tools'
import { LIFECYCLE_OUTPUT, LIFECYCLE_PARAMETERS } from './schemas.ts'

/** JSON value carried in a tool result. */
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

/** Names of the lifecycle tools. */
export const LIFECYCLE_TOOL_NAMES = ['agent_create', 'agent_configure', 'agent_retire', 'agent_restore'] as const

interface PluginEntry { readonly id: string; readonly permission: AgentPluginPermission }

function callerOf(ctx: Context, exec: ToolRunContext): ResidentId {
  if (exec.agent === undefined) throw new Error('Agent lifecycle tools require a calling Agent.')
  exec.signal.throwIfAborted()
  return ctx.residentCharters.charterForSession(exec.agent.session.id).residentId
}

/**
 * Turn the model's plugin list into the permission map the service takes.
 * @param plugins - entries naming a plugin id and a permission, each plugin once.
 * @returns the map.
 */
function permissionsOf(plugins: readonly PluginEntry[]): Record<string, AgentPluginPermission> {
  const map: Record<string, AgentPluginPermission> = {}
  for (const { id, permission } of plugins) {
    if (Object.hasOwn(map, id)) throw new Error(`plugin '${id}' is listed twice; list each plugin once`)
    map[id] = permission
  }
  return map
}

/**
 * Copy a service result into the tool's JSON result.
 * @param value - plain result object from `ctx.agentLifecycle`.
 * @returns the same data as mutable JSON.
 */
function json(value: object): Record<string, JsonValue> {
  return JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>
}

const render = (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }]

/**
 * Build the lifecycle tools.
 * @param ctx - context with the resident charter service and `agentLifecycle`.
 * @returns the four tool definitions.
 */
export function createLifecycleTools(ctx: Context): readonly Readonly<ToolDefinition>[] {
  const create = defineTool({
    name: 'agent_create',
    description: 'Create an agent. Its plugin permissions may not exceed your own, and it starts with the deployment\'s default autonomy and budget. Retry a failed call with the same requestId and fields.',
    parameters: LIFECYCLE_PARAMETERS.create,
    output: { schema: LIFECYCLE_OUTPUT, render },
    async execute(args, exec) {
      const result = await ctx.agentLifecycle.create(callerOf(ctx, exec), {
        requestId: args.requestId, name: args.name, model: args.model, systemPrompt: args.systemPrompt,
        pluginPermissions: permissionsOf(args.plugins),
      })
      return json(result)
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: `Create agent ${args.name}` }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Created agent' },
  })
  const configure = defineTool({
    name: 'agent_configure',
    description: 'Change an agent\'s name, model, system prompt, or plugin permissions at the revision you read. New permissions may not exceed your own; a plugin list replaces the whole selection.',
    parameters: LIFECYCLE_PARAMETERS.configure,
    output: { schema: LIFECYCLE_OUTPUT, render },
    async execute(args, exec) {
      const result = await ctx.agentLifecycle.configure(callerOf(ctx, exec), {
        residentId: args.residentId, expectedRevision: args.expectedRevision,
        ...args.name === undefined ? {} : { name: args.name },
        ...args.model === undefined ? {} : { model: args.model },
        ...args.systemPrompt === undefined ? {} : { systemPrompt: args.systemPrompt },
        ...args.plugins === undefined ? {} : { pluginPermissions: permissionsOf(args.plugins) },
      })
      return json(result)
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Configure agent' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Configured agent' },
  })
  const retire = defineTool({
    name: 'agent_retire',
    description: 'Archive another agent. The result lists what was revoked, handed over, or paused. You cannot retire yourself or an agent that holds more than you do.',
    parameters: LIFECYCLE_PARAMETERS.retire,
    output: { schema: LIFECYCLE_OUTPUT, render },
    async execute(args, exec) {
      return json(await ctx.agentLifecycle.retire(callerOf(ctx, exec), args.residentId))
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Retire agent' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Retired agent' },
  })
  const restore = defineTool({
    name: 'agent_restore',
    description: 'Restore an archived agent. The result lists what must be granted again or resumed; nothing comes back by itself.',
    parameters: LIFECYCLE_PARAMETERS.restore,
    output: { schema: LIFECYCLE_OUTPUT, render },
    async execute(args, exec) {
      return json(await ctx.agentLifecycle.restore(callerOf(ctx, exec), args.residentId))
    },
    presentCall: () => ({ card: 'generic', kind: 'other', title: 'Restore agent' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Restored agent' },
  })
  return [create, configure, retire, restore]
}
