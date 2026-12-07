/**
 * The web-search settings section, browser half. It edits the SearXNG instance
 * origin in the `web-search-searxng` namespace and registers into
 * `settings.section` while the Host serves that namespace.
 */

// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@moonweaveai/cantilune-client-locale/client'
// Type-only: the ctx.configForms Context merge and settings.section slot.
import type {} from '@moonweaveai/cantilune-client-ui-settings/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import { WebSearchCard } from './WebSearchCard.tsx'
import { WEB_SEARCH_NS, WebSearchCardController } from './web-search-card-controller.ts'
import { en, zh, type WebSearchSettingsLocaleKey } from './locales.ts'

export type { WebSearchCardProps } from './WebSearchCard.tsx'
export type { WebSearchCardFace, WebSearchCardState, WebSearchSettings } from './web-search-card-controller.ts'
export type { WebSearchSettingsLocaleKey } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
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
 * Mount the web-search settings section while the Host serves its namespace.
 * @param ctx - the browser plugin context.
 */
export function apply(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-web-search: dictionaries')
  const card = new WebSearchCardController(ctx.configForms.get(WEB_SEARCH_NS))
  ctx.effect(() => () => { card.dispose() }, 'ui-settings-web-search: form subscription')
  ctx.effect(() => ctx.configForms.whileServed([WEB_SEARCH_NS], () => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'web-search', order: 32, label: () => t('title'), locale: NS, inject: () => card.inject(),
  }, WebSearchCard))), 'ui-settings-web-search: section')
}
