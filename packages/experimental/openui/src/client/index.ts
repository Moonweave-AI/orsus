/**
 * Browser entry: draws `openui` fences of assistant answers and gives their text form to copied messages.
 * @module @moonweaveai/orsus-experimental-openui/client
 */

import { createElement } from 'react'
import type { ReactNode } from 'react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type { PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-chat/client'
import { FENCE_LANGS } from '../schema.ts'
import { InterfaceBlock } from './InterfaceBlock.tsx'
import { en, NS, zh, type OpenUiKey } from './locales.ts'
import { readableBlock } from './readable.ts'

export { InterfaceBlock } from './InterfaceBlock.tsx'
export type { InterfaceBlockProps } from './InterfaceBlock.tsx'
export { readableBlock } from './readable.ts'
export { outcomeOf } from './actions.ts'
export type { Outcome } from './actions.ts'
export type { OpenUiKey, Translate } from './locales.ts'

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap { openui: OpenUiKey }
}

/** Services the browser half waits for. */
export const inject = ['slots', 'locale']

type FenceProps = PropsRuntime<'conversation.chat.fence'> & PropsLocale<typeof NS>

function Fence({ code, lang, streaming, closed, t }: FenceProps): ReactNode {
  return createElement(InterfaceBlock, { code, lang, streaming, closed, t })
}

/**
 * Register the fence renderer, the copied-text form, and the dictionaries.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'openui: dictionaries')
  ctx.provide('chatFenceText', {
    readable: (lang: string, code: string) => (FENCE_LANGS.has(lang) ? readableBlock(code) : undefined),
  })
  for (const lang of FENCE_LANGS) {
    ctx.slots.inject('conversation.chat.fence', () => ctx.slots.register(
      { name: 'conversation.chat.fence', key: lang, locale: NS }, Fence))
  }
}
