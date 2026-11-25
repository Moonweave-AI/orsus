/**
 * The web-search settings page, browser half. It edits the SearXNG instance
 * origin in the `web-search-searxng` namespace and registers into the Plugins
 * page's `plugins.item` slot while the Host serves that namespace.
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
import { WebSearchCard } from './WebSearchCard.tsx'
import { WEB_SEARCH_NS, WebSearchCardController } from './web-search-card-controller.ts'
import { en, zh, type WebSearchSettingsLocaleKey } from './locales.ts'

export type { WebSearchCardProps } from './WebSearchCard.tsx'
export type { WebSearchCardFace, WebSearchCardState, WebSearchSettings } from './web-search-card-controller.ts'
export type { WebSearchSettingsLocaleKey } from './locales.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Web-search settings page copy. */
    'settings.webSearch': WebSearchSettingsLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.webSearch'

/** Required services (cordis fiber inject). */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Mount the web-search settings page while the Host serves its namespace.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-web-search: dictionaries')
  const card = new WebSearchCardController(ctx.configForms.get(WEB_SEARCH_NS))
  ctx.effect(() => () => { card.dispose() }, 'ui-settings-web-search: form subscription')
  ctx.effect(() => ctx.configForms.whileServed([WEB_SEARCH_NS], () => {
    const options = { id: 'web-search', label: () => t('title'), locale: NS, inject: () => card.inject() } as const
    const removePage = ctx.slots.inject('plugins.item', () => ctx.slots.register({
      name: 'plugins.item', ...options, order: 20,
    }, WebSearchCard))
    const removeTab = ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
      name: 'settings.plugins.tab', ...options, order: 3,
    }, WebSearchCard))
    return () => { removeTab(); removePage() }
  }), 'ui-settings-web-search: pages')
}
