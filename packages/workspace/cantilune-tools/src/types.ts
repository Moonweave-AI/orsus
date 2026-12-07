/** Trusted operations consumed by the scoped Cantilune native tools. @module dsh-cantilune-tools/types */

import type { ToolRunContext, InferArgs } from '@moonweaveai/cantilune-tools'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { parameters } from './parameters.ts'

/** Semantic operation names; there is no generic operation dispatcher. */
export type CantiluneOperation = keyof typeof parameters

/** Arguments validated from model JSON before the trusted operation executes. */
export type CantiluneArguments<K extends CantiluneOperation> = InferArgs<(typeof parameters)[K]>

/** Trusted runtime identity of the actual logged tool call; never accepted from model arguments. */
export type CantiluneCallContext = Pick<ToolRunContext, 'callId' | 'name' | 'agent'>

/**
 * Authenticated operations close over the calling Session's principal, work set,
 * and execution references. Implementations recheck current ACLs, compare revisions,
 * and retain durable request identities before mutation. They throw domain failures;
 * the native tool registry records them as failed calls. Results retain the owning
 * domain's JSON fields rather than encoding a second serialized result in a string.
 * Actual read tools also receive their trusted logged call identity for evidence association.
 */
export type CantiluneExecution = {
  [K in CantiluneOperation]: (args: CantiluneArguments<K>, signal: AbortSignal, call?: CantiluneCallContext) => Promise<JsonValue>
}

/** Independently selectable preset capabilities. */
export type CantiluneToolGroup = 'space' | 'content' | 'work' | 'agency'
