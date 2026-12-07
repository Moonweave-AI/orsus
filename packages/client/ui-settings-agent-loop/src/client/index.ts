/**
 * The agent loop's settings section, browser half: the parallel tool-call cap
 * over the `agent-loop` namespace the loop registers. The section registers
 * into `settings.section` while the Host serves that namespace, so a
 * deployment that exposes no agent-loop settings shows no trace of it.
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/cantilune-client-locale/client'
// Type-only: the ctx.configForms Context merge and settings.section slot.
import type {} from '@moonweaveai/cantilune-client-ui-settings/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import { AgentLoopCard } from './AgentLoopCard.tsx'
import { AGENT_LOOP_NS, AgentLoopCardController } from './agent-loop-card-controller.ts'
import { en, zh, type AgentLoopSettingsLocaleKey } from './locales.ts'

export type { AgentLoopCardProps } from './AgentLoopCard.tsx'
export type { AgentLoopCardFace, AgentLoopCardState, AgentLoopSettings } from './agent-loop-card-controller.ts'
export type { AgentLoopSettingsLocaleKey } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Agent loop settings page copy. */
    'settings.agentLoop': AgentLoopSettingsLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.agentLoop'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Mount the agent loop's settings section while the Host serves its namespace.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-agent-loop: dictionaries')
  const card = new AgentLoopCardController(ctx.configForms.get(AGENT_LOOP_NS))
  ctx.effect(() => () => { card.dispose() }, 'ui-settings-agent-loop: form subscription')
  ctx.effect(() => ctx.configForms.whileServed([AGENT_LOOP_NS], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'agent-loop', order: 30, label: () => t('title'), locale: NS, inject: () => card.inject(),
  }, AgentLoopCard))), 'ui-settings-agent-loop: section')
}
