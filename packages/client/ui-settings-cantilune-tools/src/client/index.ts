/** Four official Plugins cards backed by the Host's actual native tool-group entries. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import type {} from '@moonweaveai/dsh-client-ui-plugin-manager/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import { NativeToolCard, NativeToolsTab } from './NativeToolCard.tsx'
import type { NativeToolCardFace } from './NativeToolCard.tsx'
import { GROUPS, NativePluginInventoryController } from './inventory.ts'
import { en, zh } from './locales.ts'
import type { NativePluginLocaleKey } from './locales.ts'

export type { NativeToolCardProps, NativeToolCardFace } from './NativeToolCard.tsx'
export type { NativePluginLocaleKey } from './locales.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Native Cantilune plugin descriptions and current Host lifecycle copy. */
    'settings.cantiluneTools': NativePluginLocaleKey
  }
}

/** Owned dictionary namespace. */
export const NS = 'settings.cantiluneTools'
/** Services read by the Client contribution. */
export const inject = ['slots', 'locale', 'remote', 'remote.pluginInventory']

/**
 * Register four native group pages in the existing Official Plugins list.
 * @param ctx - Client registration owner and authenticated inventory Remote.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-settings-cantilune-tools: dictionaries')
  const t = ctx.locale.bind(NS)
  const controller = new NativePluginInventoryController(async () => {
    const result = await ctx.remote.pluginInventory.list()
    if (!result.ok) throw new Error('the Host plugin inventory is unavailable')
    return result.value
  })
  ctx.effect(() => () => { controller.dispose() }, 'ui-settings-cantilune-tools: inventory')
  const reload = () => { void controller.reload() }
  ctx.effect(() => {
    const disposers = [ctx.remote.$on('plugin-manager/changed', reload), ctx.on('connection/reset', reload)]
    reload()
    return () => { for (const dispose of disposers) dispose() }
  }, 'ui-settings-cantilune-tools: invalidations')
  ctx.slots.inject('plugins.item', function* () {
    for (const [index, group] of GROUPS.entries()) yield ctx.slots.register({
      name: 'plugins.item', id: `cantilune-${group}`, order: 80 + index, label: () => t(`${group}.title`), locale: NS,
      inject: (): NativeToolCardFace => ({ group, hooks: { nativePlugins: controller.state }, reload }),
    }, NativeToolCard)
  })
  ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
    name: 'settings.plugins.tab', id: 'tools', order: 4, label: () => t('tools'), locale: NS,
    inject: () => ({ hooks: { nativePlugins: controller.state }, reload }),
  }, NativeToolsTab))
}
