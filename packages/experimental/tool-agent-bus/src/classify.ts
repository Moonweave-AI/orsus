/**
 * Autonomy class of a bus tool call.
 * @module @moonweaveai/orsus-experimental-tool-agent-bus/classify
 */

import type { ActionClassification, ClassifierCall } from '@moonweaveai/orsus-experimental-autonomy'
import type { ResultCall, SinkCall, SinkClass, TaintLevel } from '@moonweaveai/orsus-experimental-taint'

function field(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  if (!Object.hasOwn(value, key)) return undefined
  return Reflect.get(value, key)
}

/**
 * Classify a bus tool call. Reads are `read`. A send to a human is `message-human`;
 * a send to an agent or circle is `message-agent`. Other tools are left to the next classifier.
 * @param call - tool name and parsed arguments.
 * @returns a classification, or `undefined` when this package does not own the call.
 */
export function classifyBusCall(call: ClassifierCall): ActionClassification | undefined {
  if (call.toolName === 'bus_thread_read' || call.toolName === 'bus_list_threads') {
    return { kind: 'class', actionClass: 'read' }
  }
  if (call.toolName !== 'bus_send') return undefined
  const kind = field(field(call.input, 'to'), 'kind')
  if (kind === 'human') return { kind: 'class', actionClass: 'message-human' }
  if (kind === 'agent' || kind === 'circle') return { kind: 'class', actionClass: 'message-agent' }
  return undefined
}

/**
 * Sink class of a bus call under taint: every send reaches another resident, a human, or a circle; reads are routine.
 * @param call - tool name and arguments.
 * @returns `external-send` for `bus_send`, `routine` for bus read tools, otherwise undefined.
 */
export function classifyBusSink(call: Pick<SinkCall, 'toolName'>): SinkClass | 'routine' | undefined {
  if (call.toolName === 'bus_send') return 'external-send'
  if (call.toolName === 'bus_thread_read' || call.toolName === 'bus_list_threads') return 'routine'
  return undefined
}

/**
 * Trust of a bus read result. A thread read is as trusted as its least trusted envelope, and an envelope without a
 * stamp is `untrusted`; a thread list carries topics the senders chose, so it is `untrusted`.
 * @param call - the finished call.
 * @returns the label, or undefined for another tool or a failed call.
 */
export function labelBusResult(call: Pick<ResultCall, 'toolName' | 'isError' | 'value'>): TaintLevel | undefined {
  if (call.isError) return undefined
  if (call.toolName === 'bus_list_threads') return 'untrusted'
  if (call.toolName !== 'bus_thread_read') return undefined
  const envelopes = field(call.value, 'envelopes')
  if (!Array.isArray(envelopes)) return 'untrusted'
  const stamped: unknown[] = envelopes
  // An empty thread still returns its topic, which the sender who opened it chose.
  return stamped.length > 0 && stamped.every(envelope => field(envelope, 'trust') === 'internal') ? 'internal' : 'untrusted'
}
