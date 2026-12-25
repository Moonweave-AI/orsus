/**
 * The `a2a-call` executor. A run passes the action's resident as `actor` into `ctx.a2aPeers`.
 * This package does not depend on the A2A package: the client is read from the context at call time.
 * @module @moonweaveai/orsus-experimental-automations/a2a-call
 */

import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { AutomationServiceUnavailable } from './errors.ts'
import type { ExternalAction, ExternalContext, ExternalExecutor } from './types.ts'

/** Message fields an `a2a-call` sends. */
export interface A2aPeerMessage {
  readonly text: string
  readonly taskId?: string | undefined
  readonly contextId?: string | undefined
}

/** The slice of `ctx.a2aPeers` an automation run calls. */
export interface A2aCallClient {
  /**
   * Send one message to a configured peer.
   * @param peer - peer name from the action.
   * @param message - text and optional continuation.
   * @param options - the resident the run is acting as, and the signal that aborts the peer request.
   * @returns the peer task id.
   */
  sendMessage(
    peer: string,
    message: A2aPeerMessage,
    options: { readonly actor: ResidentId; readonly signal: AbortSignal },
  ): Promise<{ readonly task: { readonly id: string } }>
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

function taskIdOf(value: unknown): string {
  if (typeof value !== 'object' || value === null || !('task' in value)) {
    throw new Error('the A2A client returned no task')
  }
  const task = value.task
  const id = typeof task === 'object' && task !== null && 'id' in task ? task.id : undefined
  if (typeof id !== 'string' || id.length === 0) throw new Error('the A2A client returned no task id')
  return id
}

/**
 * Read `ctx.a2aPeers` when it exposes `sendMessage`. Anything else is treated as absent.
 * @param value - the value of `ctx.get('a2aPeers')`.
 * @returns the client, or undefined.
 */
export function readA2aCallClient(value: unknown): A2aCallClient | undefined {
  if (typeof value !== 'object' || value === null || !('sendMessage' in value)) return undefined
  if (typeof value.sendMessage !== 'function') return undefined
  const send = value.sendMessage
  return {
    async sendMessage(peer, message, options) {
      const result: unknown = await send.call(value, peer, message, options)
      return { task: { id: taskIdOf(result) } }
    },
  }
}

async function executeA2aCall(action: ExternalAction, context: ExternalContext, lookup: () => unknown): Promise<string> {
  if (action.kind !== 'a2a-call') throw new Error(`expected an a2a-call action, received '${action.kind}'`)
  const actor = context.actor
  if (actor === undefined) throw new Error('a2a-call requires the acting resident')
  const client = readA2aCallClient(lookup())
  if (client === undefined) throw new AutomationServiceUnavailable(action.kind, 'a2aPeers')
  if (isAborted(context.signal)) throw new Error('the A2A call was aborted; the remote outcome is uncertain')
  const message: A2aPeerMessage = {
    text: action.text,
    ...(action.taskId === undefined ? {} : { taskId: action.taskId }),
    ...(action.contextId === undefined ? {} : { contextId: action.contextId }),
  }
  const result = await client.sendMessage(action.peer, message, { actor, signal: context.signal })
  if (isAborted(context.signal)) throw new Error('the A2A call was aborted; the remote outcome is uncertain')
  return result.task.id
}

/**
 * Build the executor the plugin registers for `a2a-call`.
 * The lookup uses the current client for rule saves and peer calls.
 * @param lookup - reads the current `ctx.a2aPeers` value.
 * @returns the executor.
 */
export function createA2aCallExecutor(lookup: () => unknown): ExternalExecutor {
  return {
    missingService: () => readA2aCallClient(lookup()) === undefined ? 'a2aPeers' : undefined,
    run(action, context) {
      const work = executeA2aCall(action, context, lookup)
      void work.catch((error: unknown) => {
        // A timeout may record the receipt before this call settles; the rejection must not surface later.
        void error
      })
      return work
    },
  }
}
