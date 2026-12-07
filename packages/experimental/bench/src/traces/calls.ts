/**
 * Tool-call view of a Session log: pairs each `tool/call` with its `tool/result` and canonicalizes arguments so
 * graders compare calls by meaning instead of by spelling.
 * @module @moonweaveai/cantilune-experimental-bench/traces/calls
 */

import type { SessionEvent } from '@moonweaveai/cantilune-session'

/** One model tool call of a Session with its outcome. */
export interface CallRecord {
  /** Tool call id. */
  readonly callId: string
  /** Tool name. */
  readonly name: string
  /** Arguments parsed from the model's JSON, or the raw string when it is not JSON. */
  readonly args: unknown
  /** Canonical text of the arguments: sorted keys, no whitespace. */
  readonly argsKey: string
  /** `seq` of the `tool/call` event. */
  readonly callSeq: number
  /** The call's `tool/result`; `undefined` while the call has none. */
  readonly result?: CallResult | undefined
}

/** The `tool/result` of one call. */
export interface CallResult {
  /** `seq` of the `tool/result` event. */
  readonly seq: number
  /** Epoch milliseconds of the event. */
  readonly time: number
  /** Whether the call failed. */
  readonly isError: boolean
  /** Error code the result carried. */
  readonly errorCode?: string | undefined
  /** Text blocks of the result, joined. */
  readonly text: string
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(item => canonical(item)).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * Parse model-produced argument text.
 * @param raw - the `arguments` string of a `tool/call` event.
 * @returns the parsed value and its canonical text; a non-JSON string stays itself.
 */
export function parseArguments(raw: string): { readonly args: unknown; readonly key: string } {
  let parsed: Json
  try {
    parsed = JSON.parse(raw) as Json
  } catch (notJson: unknown) {
    // Models emit arguments that are not JSON; the raw text then identifies the call.
    void notJson
    return { args: raw, key: raw }
  }
  return { args: parsed, key: canonical(parsed) }
}

/**
 * Pair the tool calls of a Session log with their results.
 * @param events - the raw event log in `seq` order.
 * @returns calls in `seq` order of the `tool/call` event.
 */
export function callRecords(events: readonly SessionEvent[]): CallRecord[] {
  const calls = new Map<string, CallRecord>()
  for (const event of events) {
    if (event.type === 'tool/call') {
      const { args, key } = parseArguments(event.data.arguments)
      calls.set(event.data.callId, { callId: event.data.callId, name: event.data.name, args, argsKey: key, callSeq: event.seq })
    } else if (event.type === 'tool/result') {
      const { message } = event.data
      const call = calls.get(message.toolCallId)
      if (call === undefined) continue
      const text = message.content.flatMap(block => (block.type === 'text' ? [block.text] : [])).join('')
      calls.set(call.callId, {
        ...call,
        result: { seq: event.seq, time: event.time, isError: message.isError === true, errorCode: event.data.error?.code, text },
      })
    }
  }
  return [...calls.values()]
}
