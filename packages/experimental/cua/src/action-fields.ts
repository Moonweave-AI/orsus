/**
 * Values every computer-action provider derives from a tool call before the before-action policy runs.
 * @module @moonweaveai/orsus-cua/action-fields
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { CuaActionIntentSchema } from './protocol.ts'
import type { CuaActionIntent, CuaBeforeAction, CuaPointerModifier } from './types.ts'

/**
 * Read the resident bound to an agent from the optional `residentBindings` service.
 * @param ctx - context that may provide the service.
 * @param agent - calling agent.
 * @returns bound resident id, or `undefined` when unbound or the service is absent.
 */
export function boundResidentOfAgent(ctx: Context, agent: Agent): string | undefined {
  const bindings: unknown = ctx.get('residentBindings' as string)
  if (typeof bindings !== 'object' || bindings === null || !('boundResidentId' in bindings) || typeof bindings.boundResidentId !== 'function') {
    return undefined
  }
  const bound = (bindings.boundResidentId as (sessionId: Agent['id']) => unknown)(agent.id)
  return typeof bound === 'string' && bound.length > 0 ? bound : undefined
}

/**
 * Policy-input fields the caller declared in an action's raw arguments.
 * @param params - raw tool-call arguments.
 * @param fallbackIntent - intent used when the arguments carry no valid one.
 * @returns the declared intent, key, and pointer modifiers that are present.
 */
export function declaredActionFields(
  params: Readonly<Record<string, unknown>>,
  fallbackIntent?: CuaActionIntent,
): Pick<CuaBeforeAction, 'declaredIntent' | 'key' | 'modifiers'> {
  const parsed = CuaActionIntentSchema.safeParse(params.intent)
  const declaredIntent = parsed.success ? parsed.data : fallbackIntent
  const modifiers = Array.isArray(params.modifiers)
    ? params.modifiers as readonly CuaPointerModifier[]
    : undefined
  return {
    ...(declaredIntent === undefined ? {} : { declaredIntent }),
    ...(typeof params.key === 'string' ? { key: params.key } : {}),
    ...(modifiers === undefined ? {} : { modifiers }),
  }
}

/**
 * Point an action lands on: explicit coordinates, else the center of the matched element.
 * @param params - raw tool-call arguments.
 * @param bounds - matched element bounds, when an element was matched.
 * @returns the `[x, y]` point, or `undefined` when neither source gives one.
 */
export function cuaActionPoint(
  params: Readonly<Record<string, unknown>>,
  bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | undefined,
): readonly [number, number] | undefined {
  if (typeof params.x === 'number' && typeof params.y === 'number') return [params.x, params.y]
  if (bounds === undefined) return undefined
  return [Math.round(bounds.x + bounds.width / 2), Math.round(bounds.y + bounds.height / 2)]
}

/**
 * Identity fields of one before-action request: the calling agent, its bound resident, and the last frame shown to it.
 * @param agent - calling agent.
 * @param residentId - resident bound to the agent, when the provider applies resident policy.
 * @param frameAttachmentId - attachment id of the last captured frame, when one exists.
 * @returns the identity fields that are present.
 */
export function cuaCallerFields(
  agent: Agent,
  residentId: string | undefined,
  frameAttachmentId: string | undefined,
): Pick<CuaBeforeAction, 'session' | 'agent' | 'residentId' | 'frameAttachmentId'> {
  return {
    session: agent.id,
    agent,
    ...(residentId === undefined ? {} : { residentId }),
    ...(frameAttachmentId === undefined ? {} : { frameAttachmentId }),
  }
}
