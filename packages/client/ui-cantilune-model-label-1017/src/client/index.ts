/** Temporary 1017 badge for the two official Cantilune model routes. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-locale/client'
import type {} from '@moonweaveai/cantilune-client-ui-model-selection/client'
import type {} from '@moonweaveai/cantilune-client-ui-renderer/client'
import { CantiluneModelLabel } from './CantiluneModelLabel.tsx'
import { en, zh, type LabelKey } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The temporary model release badge. */
    'cantilune-model-label-1017': LabelKey
  }
}

/** Required services: model-label registration and localized badge text. */
export const inject = ['slots', 'locale']

/**
 * Decorate existing model labels while their declaring slot is mounted.
 * @param ctx - Client plugin context owning the dictionaries and registration.
 */
export function apply(ctx: Context): void {
  const namespace = 'cantilune-model-label-1017'
  ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'cantilune-model-label-1017: dictionaries')
  ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
    name: 'conversation.input.model.label', locale: namespace,
  }, CantiluneModelLabel))
}
