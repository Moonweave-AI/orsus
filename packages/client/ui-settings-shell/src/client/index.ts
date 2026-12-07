/**
 * The shell executor's settings section, browser half: the command timeout and
 * the per-stream output cap over the `shell` namespace the executor
 * registers. The section registers into `settings.section` while the Host
 * serves that namespace, so a deployment without a local shell executor shows
 * no trace of it.
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/cantilune-client-locale/client'
// Type-only: the ctx.configForms Context merge and settings.section slot.
import type {} from '@moonweaveai/cantilune-client-ui-settings/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import { ShellCard } from './ShellCard.tsx'
import { BASH_NS, PWSH_NS, ShellCardController } from './shell-card-controller.ts'
import { en, zh, type ShellSettingsLocaleKey } from './locales.ts'

export type { ShellCardProps } from './ShellCard.tsx'
export type { ShellCardFace, ShellCardState, ShellSettings } from './shell-card-controller.ts'
export type { ShellSettingsLocaleKey } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Shell settings page copy. */
    'settings.shell': ShellSettingsLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.shell'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Mount the shell settings section while the Host serves its namespace.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-shell: dictionaries')
  // The base bundle composes exactly one shell executor per platform; the section binds the served one.
  const bash = new ShellCardController(ctx.configForms.get(BASH_NS))
  const pwsh = new ShellCardController(ctx.configForms.get(PWSH_NS))
  ctx.effect(() => () => { bash.dispose(); pwsh.dispose() }, 'ui-settings-shell: form subscriptions')
  ctx.effect(() => ctx.configForms.whileServed([BASH_NS, PWSH_NS], (served) => {
    const executor = served.has(PWSH_NS) ? 'pwsh' : 'bash'
    const controller = executor === 'pwsh' ? pwsh : bash
    return ctx.slots.inject('settings.section', () => ctx.slots.register({
      name: 'settings.section', id: 'shell', order: 31, label: () => t('title'), locale: NS,
      inject: () => ({ ...controller.inject(), executor } as const),
    }, ShellCard))
  }), 'ui-settings-shell: section')
}
