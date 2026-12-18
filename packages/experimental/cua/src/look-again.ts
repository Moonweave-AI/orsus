/** Refusal of the remaining pointer and keyboard input of a model reply after one of its `cua` calls fails. @module */

import { NativeError } from './native-client.ts'
import { cuaMethodEffect } from './protocol.ts'

/**
 * Model-visible guidance for sending several `cua` calls in one reply under {@link CuaLookAgainGate}. Every `cua` tool
 * whose execute runs through the gate includes it in its operating guidance.
 */
export const CUA_BURST_GUIDANCE = 'cua calls run one at a time in the order sent. When the next steps are predictable, such as clicking a field, typing and pressing Return, send them as several cua calls in one reply and end with a screenshot, instead of one reply per step. When a cua call fails, the pointer and keyboard input after it in the same reply is refused with LOOK_AGAIN_REQUIRED; read the results and decide again.'

/**
 * Per-Agent gate around one `cua` tool's calls. The calls of one model reply run in order before the model sees any
 * result, so input after a failed call would act on a screen the model has not seen. Within a reply that
 * {@link startReply} opened, a failed model-direct call of any method except `metadata` methods blocks the Agent; while
 * blocked, model-direct `pointer-move` and `input` methods are refused before dispatch. The next {@link startReply}
 * unblocks it; the owning plugin calls it when the Agent's model reply starts. `run_code` sub-dispatches, whose program
 * reads each result before its next call, and calls made outside an opened reply are never blocked and never block.
 * The gate's owner is the plugin instance that registers the tool.
 */
export class CuaLookAgainGate {
  private readonly replies = new WeakMap<object, { failed: boolean }>()

  /**
   * Run one `cua` call through the gate.
   * @param agent - Agent that issued the call.
   * @param args - model tool arguments.
   * @param nested - whether the call is a `run_code` sub-dispatch (its execution has a `parent`).
   * @param execute - dispatches the call.
   * @returns the call's result.
   * @throws NativeError `LOOK_AGAIN_REQUIRED` for a model-direct `pointer-move` or `input` method while the Agent's
   *   reply is blocked, without dispatching it; otherwise the call's own failure.
   */
  async run<T>(agent: object, args: unknown, nested: boolean, execute: () => Promise<T>): Promise<T> {
    const reply = nested ? undefined : this.replies.get(agent)
    const method = typeof args === 'object' && args !== null && 'method' in args ? args.method : undefined
    const effect = cuaMethodEffect(method)
    if ((effect === 'input' || effect === 'pointer-move') && reply?.failed === true) {
      throw new NativeError(
        'LOOK_AGAIN_REQUIRED',
        'An earlier cua call in this reply failed, so this input was not sent. Read the results, look at the screen again if needed, and decide the next input.',
      )
    }
    try {
      return await execute()
    } catch (error) {
      if (reply !== undefined && effect !== 'metadata') reply.failed = true
      throw error
    }
  }

  /**
   * Open a new model reply for an Agent, which also ends the block of its previous reply.
   * @param agent - Agent whose reply starts.
   */
  startReply(agent: object): void {
    this.replies.set(agent, { failed: false })
  }
}
