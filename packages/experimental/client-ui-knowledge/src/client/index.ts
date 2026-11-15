/** Browser entry: the `@` question mode in the command palette. */

import type { Context } from '@moonweaveai/cordis'
import { createElement } from 'react'
import type {} from '@moonweaveai/dsh-api-gateway/client'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-command-palette/client'
import { QuestionMode } from './QuestionMode.tsx'
import { en, NS, zh } from './locales.ts'
import './port.ts'

/** Locale, the command palette, and the knowledge Remote port. */
export const inject = ['locale', 'commandPalette', 'remote.knowledgePage']

/**
 * Register the knowledge dictionaries and the `@` palette mode.
 * @param ctx - browser context with locale, `commandPalette`, and `remote.knowledgePage`.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-knowledge: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.commandPalette.registerMode({
    id: 'knowledge-question',
    prefix: '@',
    render: ({ text }) => createElement(QuestionMode, { text, port: ctx.remote.knowledgePage, t }),
  }), 'client-ui-knowledge: question mode')
}
