/**
 * Default ChatTaskStore over a Space registry createPage and updatePage.
 * @module @moonweaveai/orsus-experimental-space-chat/task-store
 */

import { SpaceChatError } from './errors.ts'
import type { ChatTaskStore, MemberRef } from './types.ts'

/** The Space methods space-chat uses for task create and agent assignee. */
export interface SpaceTaskHost {
  /**
   * Create a task page.
   * @param input - Space createPage fields used by chat conversion.
   * @returns the stored page id.
   */
  createPage(input: {
    readonly spaceId: string
    readonly title: string
    readonly kind: 'task'
    readonly bodyKind: 'prose'
    readonly mediaType: string
    readonly actorId?: string
    readonly text?: string | null
    readonly assigneeAgentId?: string | null
  }): Promise<{ readonly page: { readonly id: string } }>

  /**
   * Change a task's agent assignee.
   * @param pageId - task page.
   * @param input - assignee field.
   * @returns the stored page after the assignee change. Space returns the page record, not `{ page }`.
   */
  updatePage(pageId: string, input: { readonly assigneeAgentId?: string | null }): Promise<unknown>
}

/**
 * Adapt Space createPage and updatePage into {@link ChatTaskStore}.
 * Human owners are rejected: Space stores them on `task_meta.ownerPrincipalId` via `saveTask`.
 * @param registry - Space registry.
 * @returns a task store.
 */
export function spaceRegistryTaskStore(registry: SpaceTaskHost): ChatTaskStore {
  return {
    async createTask(input) {
      const created = await registry.createPage({
        spaceId: input.spaceId,
        title: input.title,
        kind: 'task',
        bodyKind: 'prose',
        mediaType: 'text/plain',
        ...actorIdOf(input.actor),
        text: input.body,
        assigneeAgentId: input.assignee?.kind === 'agent' ? input.assignee.resident : null,
      })
      return {
        id: created.page.id,
        ...(input.originChannelId === undefined ? {} : { originChannelId: input.originChannelId }),
        ...(input.originMessageId === undefined ? {} : { originMessageId: input.originMessageId }),
      }
    },
    async assignTask(taskId, owner, actor) {
      void actor
      if (owner.kind === 'human') {
        throw new SpaceChatError(
          'task-owner-seam',
          'Human task owner writes use ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId }). This package calls ctx.spaceRegistry.updatePage(pageId, { assigneeAgentId }) for agent owners only.',
        )
      }
      await registry.updatePage(taskId, { assigneeAgentId: owner.resident })
    },
  }
}

/** Space createPage actor field for a human principal. */
function actorIdOf(actor: MemberRef): { actorId: string } | Record<string, never> {
  return actor.kind === 'human' ? { actorId: actor.principal } : {}
}
