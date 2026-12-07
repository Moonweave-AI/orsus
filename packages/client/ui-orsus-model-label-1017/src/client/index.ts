/** Temporary 1017 badge for the two official Orsus model routes. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-model-selection/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import { OrsusModelLabel } from './OrsusModelLabel.tsx'
import { en, zh, type LabelKey } from './locales.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The temporary model release badge. */
    'orsus-model-label-1017': LabelKey
  }
}

/** Required services: model-label registration and localized badge text. */
export const inject = ['slots', 'locale']

/**
 * Decorate existing model labels while their declaring slot is mounted.
 * @param ctx - Client plugin context owning the dictionaries and registration.
 */
export function apply(ctx: Context): void {
  const namespace = 'orsus-model-label-1017'
  ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'orsus-model-label-1017: dictionaries')
  ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
    name: 'conversation.input.model.label', locale: namespace,
  }, OrsusModelLabel))
}
