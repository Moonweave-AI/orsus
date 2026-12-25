/** Trusted operations consumed by the scoped Orsus native tools. @module orsus-workspace-tools/types */

import type { ToolRunContext, InferArgs } from '@moonweaveai/orsus-tools'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { parameters } from './parameters.ts'

/** Semantic operation names; there is no generic operation dispatcher. */
export type OrsusOperation = keyof typeof parameters

/** Arguments validated from model JSON before the trusted operation executes. */
export type OrsusArguments<K extends OrsusOperation> = InferArgs<(typeof parameters)[K]>

/** Trusted runtime identity of the actual logged tool call; never accepted from model arguments. */
export type OrsusCallContext = Pick<ToolRunContext, 'callId' | 'name' | 'agent'>

/**
 * Authenticated operations close over the calling Session's principal, work set,
 * and execution references. Implementations recheck current ACLs, compare revisions,
 * and retain durable request identities before mutation. They throw domain failures;
 * the native tool registry records them as failed calls. Results retain the owning
 * domain's JSON fields rather than encoding a second serialized result in a string.
 * Actual read tools also receive their trusted logged call identity for evidence association.
 */
export type OrsusExecution = {
  [K in OrsusOperation]: (args: OrsusArguments<K>, signal: AbortSignal, call?: OrsusCallContext) => Promise<JsonValue>
}

/** Independently selectable preset capabilities. */
export type OrsusToolGroup = 'space' | 'content' | 'work' | 'agency'
