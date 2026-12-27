/** Register the Tool call tree, details renderer, and built-in atomic views. */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { RemoteHostFacts } from '@moonweaveai/orsus-api-remotes/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import { ToolCallTree } from './tool/ToolCallTree.tsx'
import { ranUnprotected, SecretReadNotice, type SecretReadNoticeInjected } from './tool/components/SecretReadNotice.tsx'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { CONVERSATION_NS as NS } from './locale.ts'
import { askQuestionToolview } from './tool/toolviews/ask-question-row.tsx'
import { bashToolviewSample } from './tool/toolviews/bash-sample.tsx'
import { fileMutationToolview } from './tool/toolviews/file-mutation-row.tsx'
import { readToolview } from './tool/toolviews/read-row.tsx'
import { readImageToolview } from './tool/toolviews/read-image-row.tsx'
import { searchToolview } from './tool/toolviews/search-row.tsx'
import { detailsToolview } from './tool/toolviews/details-row.tsx'
import { cuaStepToolview } from './tool/toolviews/cua-row.tsx'
import { memoryToolview } from './tool/toolviews/memory-row.tsx'
import { todoToolview } from './tool/toolviews/todo-row.tsx'
import { webToolview } from './tool/toolviews/web-row.tsx'

/** Required services: the slot registry and the Remote face carrying the Host home used for POSIX `~`. */
export const inject = ['slots', 'remote']

/**
 * Mount the whole-Tool renderers and built-in atomic Tool registrations.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  const hostInfo: HostObservable<RemoteHostFacts> = {
    getSnapshot: () => ctx.remote.$host,
    subscribe: listener => ctx.on('connection/reset', listener),
  }
  const toolInject = () => ({ hooks: { hostInfo } })
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'tool-call',
    locale: NS,
    children: {
      'tool.call.toolview': { kind: 'keyed', scope: 'session' },
    },
    inject: toolInject,
  }, ToolCallTree))

  ctx.inject(['sessions'], (scope) => {
    scope.slots.inject('conversation.session.notice', () => scope.slots.register({
      name: 'conversation.session.notice',
      id: 'secret-read-protection',
      order: 20,
      locale: NS,
      inject: (sessionId: SessionId): SecretReadNoticeInjected => ({
        hooks: {
          unprotected: {
            subscribe: listener => scope.sessions.binding(sessionId)?.eventSource.subscribe(listener) ?? (() => undefined),
            getSnapshot: () => ranUnprotected(scope.sessions.binding(sessionId)?.eventSource.getSnapshot().entries ?? []),
          },
        },
      }),
    }, SecretReadNotice))
  })

  ctx.plugin(bashToolviewSample)
  ctx.plugin(readToolview)
  ctx.plugin(readImageToolview)
  ctx.plugin(fileMutationToolview)
  ctx.plugin(searchToolview)
  ctx.plugin(webToolview)
  ctx.plugin(todoToolview)
  ctx.plugin(detailsToolview)
  ctx.plugin(askQuestionToolview)
  ctx.plugin(memoryToolview)
  ctx.plugin(cuaStepToolview)
}
