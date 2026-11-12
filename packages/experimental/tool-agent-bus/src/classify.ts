/**
 * Autonomy class of a bus tool call.
 * @module @moonweaveai/dsh-experimental-tool-agent-bus/classify
 */

import type { ActionClassification, ClassifierCall } from '@moonweaveai/dsh-experimental-autonomy'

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
