/**
 * Wake of the Session whose call an approved inbox continuation admits.
 * @module @moonweaveai/cantilune-experimental-autonomy/continuation-wake
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import type { HumanInboxItem, HumanInboxService } from '@moonweaveai/cantilune-experimental-human-inbox'
import { continuationStateOf } from '@moonweaveai/cantilune-experimental-human-inbox'

interface SessionProjectionsTurnFace {
  stateOf?(session: Agent['session'], key: 'turnBoundary'): {
    readonly openTurnStartSeq: number | null
  } | undefined
}

/** Settings of {@link createContinuationWaker}. */
export interface ContinuationWakerOptions {
  /** Epoch milliseconds now; a continuation stops being woken once it is consumed or its grant has lapsed. */
  readonly now: () => number
}

/** Wakes the Session that made a suspended call once a human approved it. */
export interface ContinuationWaker {
  /**
   * Wake the Session of an approved continuation item with an instruction to repeat the call. A Session that is
   * running a turn is woken when it next goes idle, for as long as the continuation can still admit the call.
   * Only the originating Session is woken: its approval admits calls of that Session alone.
   * @param item - the approved approval item that carries a continuation and its tool call.
   * @returns after the first attempt; a busy Session is retried later.
   */
  wake(item: HumanInboxItem): Promise<void>
  /** Stop retrying; a Session still busy is not woken afterwards. */
  dispose(): void
}

/** The held call of an inbox item. */
type ToolCallOf = NonNullable<HumanInboxItem['toolCall']>

/**
 * Create the waker of approved continuations.
 * @param ctx - Host context holding `agents`, `residents`, and the `agent/status` events.
 * @param inbox - the inbox that holds the continuation, read again before each retry.
 * @param options - clock.
 * @returns the waker; dispose it when the plugin stops.
 */
export function createContinuationWaker(
  ctx: Context, inbox: Pick<HumanInboxService, 'get'>, options: ContinuationWakerOptions,
): ContinuationWaker {
  /** Approved items whose Session was busy, by inbox item id; one Session may have several. */
  const waiting = new Map<HumanInboxItem['id'], HumanInboxItem>()
  const openTurns = new WeakMap<Agent['session'], boolean>()
  const stopTurnWatch = ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') openTurns.set(session, true)
    else if (event.type === 'turn/end') openTurns.set(session, false)
  })

  function hasOpenTurn(session: Agent['session']): boolean {
    const projections = (ctx as Context & {
      get(key: 'sessionProjections'): SessionProjectionsTurnFace | undefined
    }).get('sessionProjections')
    const boundary = projections?.stateOf?.(session, 'turnBoundary')
    if (boundary !== undefined) return boundary.openTurnStartSeq !== null
    return openTurns.get(session) === true
  }

  /** The originating Session as a live Agent, reopening its resident thread when it is not live. */
  async function originOf(item: HumanInboxItem, sessionId: ToolCallOf['sessionId']): Promise<Agent | undefined> {
    if (item.from.kind !== 'agent') return undefined
    const live = ctx.get('agents')?.get(sessionId)
    if (live !== undefined) return live
    const residents = ctx.get('residents')
    const thread = residents?.threads(item.from.resident).find(candidate => candidate.sessionId === sessionId)
    return thread === undefined ? undefined : await residents?.openThread(item.from.resident, thread.topicKey)
  }

  /** Whether the item's continuation can still admit the call. */
  function stillReady(item: HumanInboxItem): boolean {
    const current = inbox.get(item.id)
    return current !== undefined && continuationStateOf(current, options.now()) === 'ready'
  }

  async function attempt(item: HumanInboxItem): Promise<void> {
    const call = item.toolCall
    if (call === undefined) return
    if (!stillReady(item)) {
      waiting.delete(item.id)
      return
    }
    const agent = await originOf(item, call.sessionId)
    if (agent === undefined) {
      waiting.delete(item.id)
      return
    }
    if (agent.status !== 'idle' || hasOpenTurn(agent.session)) {
      waiting.set(item.id, item)
      return
    }
    waiting.delete(item.id)
    agent.followup(createUserMessage({
      content: [{
        type: 'text',
        text: `The user approved "${item.title}" (inbox item ${item.id}). Repeat the approved '${call.toolName}' call with exactly `
          + 'the same arguments; it runs once. Continue the interrupted task now.',
      }],
      source: { kind: 'inbox_decision', itemId: item.id, verdict: 'approved' },
    }))
  }

  const stopWatching = ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    for (const item of [...waiting.values()]) {
      if (item.toolCall?.sessionId !== agent.id) continue
      attempt(item).catch((error: unknown) => {
        ctx.logger.warn(`autonomy: waking the suspended activation of '${item.id}' after it went idle failed: ${String(error)}`)
      })
    }
  })
  return {
    wake: attempt,
    dispose() {
      stopWatching()
      stopTurnWatch()
      waiting.clear()
    },
  }
}
