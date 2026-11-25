/**
 * The shell executor's settings page, browser half: the command timeout and
 * the per-stream output cap over the `shell` namespace the executor
 * registers. The page registers into the Plugins page's `plugins.item` slot
 * while the Host serves that namespace, so a deployment without a local shell
 * executor shows no trace of it.
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/dsh-client-locale/client'
// Type-only: the ctx.configForms Context merge. Cross-plugin collaboration
// goes through the service, never a value import (client bundle purity gate).
import type {} from '@moonweaveai/dsh-client-ui-settings/client'
// Type-only: the Plugins page's SlotMap merge (the 'plugins.item' entry).
import type {} from '@moonweaveai/dsh-client-ui-plugin-manager/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import { ShellCard } from './ShellCard.tsx'
import { BASH_NS, PWSH_NS, ShellCardController } from './shell-card-controller.ts'
import { en, zh, type ShellSettingsLocaleKey } from './locales.ts'

export type { ShellCardProps } from './ShellCard.tsx'
export type { ShellCardFace, ShellCardState, ShellSettings } from './shell-card-controller.ts'
export type { ShellSettingsLocaleKey } from './locales.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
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
 * Mount the shell settings page while the Host serves its namespace.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-shell: dictionaries')
  // The base bundle composes exactly one shell executor per platform; the page binds the served one.
  const bash = new ShellCardController(ctx.configForms.get(BASH_NS))
  const pwsh = new ShellCardController(ctx.configForms.get(PWSH_NS))
  ctx.effect(() => () => { bash.dispose(); pwsh.dispose() }, 'ui-settings-shell: form subscriptions')
  ctx.effect(() => ctx.configForms.whileServed([BASH_NS, PWSH_NS], (served) => {
    const executor = served.has(PWSH_NS) ? 'pwsh' : 'bash'
    const controller = executor === 'pwsh' ? pwsh : bash
    const options = {
      id: 'shell', label: () => t('title'), locale: NS,
      inject: () => ({ ...controller.inject(), executor } as const),
    } as const
    const removePage = ctx.slots.inject('plugins.item', () => ctx.slots.register({
      name: 'plugins.item', ...options, order: 40,
    }, ShellCard))
    const removeTab = ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
      name: 'settings.plugins.tab', ...options, order: 0,
    }, ShellCard))
    return () => { removeTab(); removePage() }
  }), 'ui-settings-shell: pages')
}
