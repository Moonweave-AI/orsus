/**
 * Human inbox adapter for MCP task mid-task input: an unattended activation's `'mcp/task-input'` request becomes a
 * `question` item whose answer resumes the waiting MCP task.
 * @module @moonweaveai/cantilune-experimental-human-inbox/mcp-task-input
 */

import type { Context } from '@moonweaveai/cordis'
import type { ResidentBindingService, ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type {} from '@moonweaveai/cantilune-mcp-client'
import type { HumanInboxProvider } from './service.ts'
import { sessionRecipients, type SessionMirrorOptions } from './session-mirror.ts'
import type { InboxItemId, MemberRef } from './types.ts'

/** Prefix of `basis.trigger` on an item that asks for an MCP task's mid-task input. */
export const MCP_TASK_INPUT_TRIGGER = 'mcp-task-input:'

/** Author recorded on an item for an ordinary Session's MCP task, which has no resident identity. */
const TASK_INPUT_AUTHOR: MemberRef = { kind: 'agent', resident: ResidentId('session') }

/**
 * Claim `'mcp/task-input'` requests of unattended activations as inbox `question` items.
 * The item goes to the humans that `sessionRecipients` names for the asking Session, expires with the task
 * (`request.expiresAt`), and carries the request's questions. A human's answer through `answerQuestion` resumes the
 * MCP task; an item that expires before an answer declines the input with its reason, and a task that ends first
 * closes the item. A request with no asking Session, no recipients, or an item the inbox refuses is delegated with
 * `next()`, so the MCP client declines it with a logged reason.
 * @param ctx - context owning the listener.
 * @param inbox - inbox the question items are posted to.
 * @param residents - resident registry that supplies charter escalation of resident Sessions.
 * @param bindings - exact durable Session ownership.
 * @param options - extra recipients.
 */
export function registerMcpTaskInput(
  ctx: Context,
  inbox: HumanInboxProvider,
  residents: Pick<ResidentService, 'get'>,
  bindings: ResidentBindingService,
  options: SessionMirrorOptions,
): void {
  const { owner, recipients } = sessionRecipients(ctx, residents, bindings, options)
  ctx.effect(function* () {
    yield ctx.on('mcp/task-input', async (request, next) => {
      const session = request.agent?.session
      if (session === undefined) return next()
      const resident = owner(session)
      const to = recipients(resident)
      if (to.length === 0) return next()
      const body = request.questions.map(entry => entry.question).join('\n')
      let itemId: InboxItemId
      try {
        const item = await inbox.post({
          kind: 'question',
          to,
          from: resident === undefined ? TASK_INPUT_AUTHOR : { kind: 'agent', resident },
          title: `${request.serverName}: ${request.message}`.slice(0, 80),
          body,
          basis: { trigger: `${MCP_TASK_INPUT_TRIGGER}${request.serverName}:${request.taskId}:${request.inputKey}` },
          section: 'questions',
          question: { questions: request.questions },
          mirrored: true,
          expiresAt: request.expiresAt,
        })
        itemId = item.id
      } catch (error) {
        ctx.logger.warn(`human-inbox: queueing the input request of MCP task '${request.taskId}' failed: ${String(error)}`)
        return next()
      }
      const detach = inbox.bindQuestionContinuation(itemId, answer => request.continueWith({ kind: 'answered', answer }))
      const onAbort = (): void => {
        cleanup()
        inbox.settleMirroredQuestion(itemId, false).catch((error: unknown) => {
          ctx.logger.warn(`human-inbox: closing the item of MCP task '${request.taskId}' failed: ${String(error)}`)
        })
      }
      const stopListening = inbox.onChange((change) => {
        if (change.item.id !== itemId || (change.type !== 'answered' && change.type !== 'expired')) return
        cleanup()
        if (change.type === 'expired') {
          request.continueWith({ kind: 'declined', reason: 'the inbox item expired before a human answered' })
        }
      })
      const cleanup = (): void => {
        detach()
        stopListening()
        request.signal.removeEventListener('abort', onAbort)
      }
      request.signal.addEventListener('abort', onAbort, { once: true })
      return { kind: 'queued', inboxItemId: itemId }
    })
  }, 'human-inbox.mcp-task-input')
}
