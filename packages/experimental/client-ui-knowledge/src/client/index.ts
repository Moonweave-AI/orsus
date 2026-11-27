/** Browser entry for the knowledge tab in the command palette. */

import type { Context } from '@moonweaveai/cordis'
import { useCallback, createElement, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import remote from '@moonweaveai/dsh-experimental-client-ui-knowledge/remote'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { PaletteModeView } from '@moonweaveai/dsh-experimental-client-ui-command-palette/client'
import { SessionId, SessionSeq } from '@moonweaveai/dsh-session/types'
import { QuestionMode, type KnowledgeTranslate } from './QuestionMode.tsx'
import { en, NS, zh } from './locales.ts'
import { QuestionThread } from './question-thread.ts'

/** Locale, the command palette, authorized navigation, and the knowledge Remote. */
export const inject = ['locale', 'commandPalette', 'remote', 'uiSpaceMemberAccess', 'uiSpaceOpenPage', 'uiSpaceOpenSession']

/**
 * Register the knowledge dictionaries and the question tab.
 * @param ctx - browser context with palette, authorized navigation, and `remote.knowledgePage`.
 */
export async function apply(ctx: Context): Promise<void> {
  const unmount = await ctx.remote.$mount(remote)
  ctx.effect(() => unmount, 'client-ui-knowledge: Remote contribution')
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-knowledge: dictionaries')
  const t = ctx.locale.bind(NS)
  await ctx.inject(['remote.knowledgePage'], (scope) => {
    let current: { signal: AbortSignal; thread: QuestionThread } | undefined
    const access = ctx.uiSpaceMemberAccess
    const memberChanged = (): void => {
      const { signal } = access.getSnapshot()
      if (current?.signal === signal) return
      current?.thread.clear()
      current = signal === undefined ? undefined : {
        signal,
        thread: new QuestionThread(scope.remote.knowledgePage, signal, () => ctx.locale.getLocale().active === 'zh' ? 'zh' : 'en'),
      }
    }
    return scope.effect(() => {
      memberChanged()
      const stop = access.subscribe(memberChanged)
      const unregister = ctx.commandPalette.registerMode({
        id: 'knowledge-question',
        prefix: '@',
        render: view => createElement(AuthorizedQuestionMode, { ...view, access, getThread: () => current?.thread, t,
          open: async (spaceId, destination, navigation) => {
            const member = current
            if (member === undefined) throw new Error(t('error.unauthenticated'))
            const signal = AbortSignal.any([member.signal, navigation])
            signal.throwIfAborted()
            if ('pageId' in destination) {
              await ctx.uiSpaceOpenPage(spaceId, destination.pageId, signal, destination.revisionId)
            } else {
              await ctx.uiSpaceOpenSession(SessionId(destination.sessionId), SessionSeq(destination.seq), signal)
            }
          },
        }),
      })
      return () => {
        stop()
        current?.thread.clear()
        unregister()
      }
    }, 'client-ui-knowledge: question tab')
  }).await()
}

function AuthorizedQuestionMode({ access, getThread, open, t, ...view }: PaletteModeView & {
  readonly access: Context['uiSpaceMemberAccess']
  readonly getThread: () => QuestionThread | undefined
  readonly open: Parameters<typeof QuestionMode>[0]['open']
  readonly t: KnowledgeTranslate
}): ReactElement {
  const subscribe = useCallback((listener: () => void) => access.subscribe(listener), [access])
  const membership = useSyncExternalStore(subscribe, () => access.getSnapshot())
  const thread = getThread()
  if (thread === undefined || membership.signal?.aborted !== false) {
    return createElement('p', { role: 'status' }, t('error.unauthenticated'))
  }
  return createElement(QuestionMode, { key: membership.revision, ...view, thread, t, open })
}
