/**
 * The `reportPresence` action: the member's own window tells the interrupt gate whether they are typing, idle or away.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/presence-action
 */

import type { Context } from '@moonweaveai/cordis'
import type { ActionPlan, WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { memberActions } from '../member-domain.ts'
import { HOME_KIND } from './entity.ts'

/** The part of the optional `intervention` service that takes a presence report. */
interface PresenceGateLike {
  reportPresence(telemetry: {
    readonly human: string
    readonly state: 'active' | 'idle' | 'away' | 'focus' | 'dnd' | 'unknown'
    readonly idleSeconds?: number
    readonly windowVisible?: boolean
    readonly windowFocused?: boolean
    readonly typing?: boolean
    readonly fullscreen?: boolean
    readonly activeApp?: string
    readonly source?: 'browser' | 'electron' | 'manual' | 'os'
  }): { readonly state: string; readonly idleSeconds: number }
}

/**
 * Register `reportPresence` for the signed-in member. Without an intervention service the report is accepted and dropped.
 * @param ctx - Host context that may hold the intervention service.
 * @param define - registers a member action.
 * @param target - the caller's Home entity.
 * @returns the disposer of the registration.
 */
export function presenceReportAction(
  ctx: Context,
  define: ReturnType<typeof memberActions>,
  target: (actor: WorkspaceActor) => ActionPlan['target'],
): () => void {
  const sk = ctx.workspaceDomain.schemaKit
  const input = sk.object({
    state: sk.enum(['active', 'idle', 'away', 'focus', 'dnd', 'busy', 'unknown'] as const),
    idleSeconds: sk.optional(sk.number({ min: 0 })),
    windowVisible: sk.optional(sk.boolean()),
    windowFocused: sk.optional(sk.boolean()),
    typing: sk.optional(sk.boolean()),
    fullscreen: sk.optional(sk.boolean()),
    activeApp: sk.optional(sk.string({ max: 200 })),
    source: sk.optional(sk.enum(['browser', 'electron-power-monitor', 'manual', 'os'] as const)),
  })
  return define('reportPresence', 'Report live browser or desktop presence to the interrupt gate.', HOME_KIND, input, (value, actor) => ({
    target: target(actor),
    text: { key: 'home.presence-reported' },
    // A ping describes the caller's own window: no activity row, and a read-only member may send it.
    silent: true,
    apply: () => Promise.resolve().then(() => {
      const gate = (ctx as { get(name: 'intervention'): PresenceGateLike | undefined }).get('intervention')
      const snapshot = gate?.reportPresence({
        human: actor.id,
        state: value.state === 'busy' ? 'focus' : value.state,
        ...(value.idleSeconds === undefined ? {} : { idleSeconds: value.idleSeconds }),
        ...(value.windowVisible === undefined ? {} : { windowVisible: value.windowVisible }),
        ...(value.windowFocused === undefined ? {} : { windowFocused: value.windowFocused }),
        ...(value.typing === undefined ? {} : { typing: value.typing }),
        ...(value.fullscreen === undefined ? {} : { fullscreen: value.fullscreen }),
        ...(value.activeApp === undefined ? {} : { activeApp: value.activeApp }),
        ...(value.source === undefined ? {} : { source: value.source === 'electron-power-monitor' ? 'electron' as const : value.source }),
      })
      return { value: snapshot === undefined
        ? { recorded: false } : { state: snapshot.state, idleSeconds: snapshot.idleSeconds }, patches: [] }
    }),
  }))
}
