/** Browser entry: the `@` question mode in the command palette. */

import type { Context } from '@moonweaveai/cordis'
import { createElement, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import remote from '@moonweaveai/dsh-experimental-client-ui-knowledge/remote'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-command-palette/client'
import { QuestionMode, type KnowledgeTranslate } from './QuestionMode.tsx'
import { en, NS, zh } from './locales.ts'
import type { KnowledgePort } from './port.ts'

/** Locale, the command palette, and the knowledge Remote port. */
export const inject = ['locale', 'commandPalette', 'remote', 'uiSpaceMemberAccess']

/**
 * Register the knowledge dictionaries and the `@` palette mode.
 * @param ctx - browser context with locale, `commandPalette`, and `remote.knowledgePage`.
 */
export async function apply(ctx: Context): Promise<void> {
  const unmount = await ctx.remote.$mount(remote)
  ctx.effect(() => unmount, 'client-ui-knowledge: Remote contribution')
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-knowledge: dictionaries')
  const t = ctx.locale.bind(NS)
  await ctx.inject(['remote.knowledgePage'], (scope) => {
    const port = scope.remote.knowledgePage
    return scope.effect(() => ctx.commandPalette.registerMode({
      id: 'knowledge-question',
      prefix: '@',
      render: ({ text }) => createElement(AuthorizedQuestionMode, { text, ctx, port, t }),
    }), 'client-ui-knowledge: question mode')
  }).await()
}

function AuthorizedQuestionMode({ text, ctx, port, t }: {
  readonly text: string
  readonly ctx: Context
  readonly port: KnowledgePort
  readonly t: KnowledgeTranslate
}): ReactElement {
  const access = useSyncExternalStore(ctx.uiSpaceMemberAccess.subscribe, ctx.uiSpaceMemberAccess.getSnapshot)
  if (access.signal === undefined || access.signal.aborted) {
    return createElement('p', { role: 'status' }, t('error.unauthenticated'))
  }
  return createElement(QuestionMode, { key: access.revision, text, port, t, scope: access.signal })
}
