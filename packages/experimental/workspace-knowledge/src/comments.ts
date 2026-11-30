/* oxlint-disable typescript/no-non-null-assertion -- Each assertion follows a lookup already validated. */
/* oxlint-disable @stylistic/max-len -- Single-expression ledger calls and entity projections stay on one line for readability. */
/**
 * The `comment` kind: ledger comments on doc and task pages as the lab's `Comment`, and its actions. Goal comments belong
 * to the goals area and are not served here.
 * @module @moonweaveai/dsh-experimental-workspace-knowledge/comments
 */

import { z } from 'zod'
import {
  EntityId, WorkspaceActionInvalid,
  type ActionDefinition, type EntityFilter, type EntityPage, type KindAdapter, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { canRead, guard, requireAction, type KnowledgePorts } from './ports.ts'

/** Kind name of the comment entity. */
export const COMMENT_KIND = 'comment'

type Comment = ReturnType<KnowledgePorts['space']['listComments']>[number]

/**
 * Revision of a comment: the latest instant at which the ledger changed it, in milliseconds.
 * @param comment - ledger comment.
 * @returns a positive integer.
 */
export function commentRev(comment: Comment): number {
  return Math.max(1, ...[comment.createdAt, comment.editedAt, comment.resolvedAt, comment.deletedAt]
    .filter((at): at is string => at !== null).map(at => Date.parse(at)))
}

function entity(ports: KnowledgePorts, comment: Comment): WorkspaceEntity {
  const page = ports.space.getPage(comment.pageId)!
  const range = comment.selection?.ranges[0]
  return {
    id: EntityId(comment.id),
    rev: commentRev(comment),
    on: { kind: page.kind === 'task' ? 'task' : 'doc', id: comment.pageId },
    by: comment.authorId,
    text: comment.body,
    at: Date.parse(comment.createdAt),
    ...comment.editedAt === null ? {} : { edited: true },
    ...comment.resolvedAt === null ? {} : { resolved: true, resolvedBy: comment.resolvedBy ?? '' },
    ...comment.selection === null || range === undefined ? {} : { anchor: { block: range.blockId, from: range.start, to: range.end, quote: comment.selection.quote } },
    ...comment.parentId === null ? {} : { parent: comment.parentId },
    replyState: comment.replyState,
    revisionId: comment.revisionId,
  }
}

function adapter(ports: KnowledgePorts): KindAdapter {
  const live = (pageId: string, actor: WorkspaceActor): Comment[] => canRead(ports, pageId, actor)
    ? ports.space.listComments(pageId).filter(comment => comment.deletedAt === null) : []
  return {
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const rows = ports.space.listPages(actor.spaceId).filter(page => page.lifecycle !== 'purged').flatMap(page => live(page.id, actor))
        .toSorted((a, b) => a.id.localeCompare(b.id))
      const after = filter.cursor
      const rest = after === undefined ? rows : rows.filter(comment => comment.id > after)
      const page = rest.slice(0, filter.limit ?? rest.length)
      const last = page.at(-1)
      return { items: page.map(comment => entity(ports, comment)), nextCursor: last !== undefined && page.length < rest.length ? last.id : null }
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const found = ports.space.listPages(actor.spaceId).flatMap(page => ports.space.listComments(page.id)).find(comment => comment.id === id)
      return found === undefined || found.deletedAt !== null || !canRead(ports, found.pageId, actor) ? undefined : entity(ports, found)
    },
  }
}

const anchorInput = z.object({ block: z.string().min(1), from: z.number().int().nonnegative(), to: z.number().int().nonnegative(), quote: z.string() })
const createInput = z.object({
  on: z.object({ kind: z.enum(['doc', 'task']), id: z.string().min(1) }),
  text: z.string().max(20_000),
  anchor: anchorInput.optional(),
  parent: z.string().min(1).optional(),
})
const editInput = z.object({ id: z.string().min(1), text: z.string().max(20_000) })
const resolveInput = z.object({ id: z.string().min(1), resolved: z.boolean().optional() })
const idInput = z.object({ id: z.string().min(1) })

function own(ports: KnowledgePorts, id: string, actor: WorkspaceActor): Comment {
  const comment = ports.space.listPages(actor.spaceId).flatMap(page => ports.space.listComments(page.id)).find(row => row.id === id)
  if (comment === undefined || comment.deletedAt !== null) throw new WorkspaceActionInvalid({ key: 'comment.not-found' })
  return comment
}

/**
 * Register the `comment` kind and its actions: `createComment`, `editComment`, `resolveComment`, and `deleteComment`.
 * @param workspace - the domain to register with.
 * @param ports - Host services.
 * @returns one disposer that removes every registration.
 */
export function registerComments(workspace: WorkspaceDomainService, ports: KnowledgePorts): () => void {
  const patch = (id: string, rev: number, op: 'put' | 'drop' = 'put') => ({ kind: COMMENT_KIND, id: EntityId(id), rev, op })
  const target = (comment: Comment) => ({ kind: COMMENT_KIND, id: EntityId(comment.id), label: ports.space.getPage(comment.pageId)?.title ?? '' })
  const disposers = [
    workspace.registerKind(COMMENT_KIND, adapter(ports)),
    workspace.registerAction('createComment', {
      authority: 'routine',
      input: createInput,
      plan(input, actor) {
        if (input.text.trim() === '') throw new WorkspaceActionInvalid({ key: 'comment.empty' })
        const page = ports.space.getPage(input.on.id)
        requireAction(ports, input.on.id, actor, 'comment')
        const head = page!.headRevisionId
        return {
          target: { kind: COMMENT_KIND, id: EntityId(input.on.id), label: page!.title },
          text: { key: 'comment.created', params: { title: page!.title } },
          async apply() {
            const { comment } = await guard(() => ports.space.addComment({
              pageId: input.on.id, revisionId: head, authorId: actor.id, body: input.text, parentId: input.parent ?? null,
              anchor: input.anchor === undefined ? '' : `${input.anchor.block}:${input.anchor.from}-${input.anchor.to}`,
              anchorUnit: input.anchor === undefined ? 'none' : 'char',
              selection: input.anchor === undefined ? null : { quote: input.anchor.quote, ranges: [{ blockId: input.anchor.block, start: input.anchor.from, end: input.anchor.to }] },
            }))
            return { value: { id: comment.id }, patches: [patch(comment.id, commentRev(comment))] }
          },
          inverse: outcome => ({ action: 'deleteComment', input: { id: outcome.value.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createInput>, { id: string }>),
    workspace.registerAction('editComment', {
      authority: 'routine',
      input: editInput,
      plan(input, actor) {
        const before = own(ports, input.id, actor)
        if (input.text.trim() === '' && before.attachments.length === 0) throw new WorkspaceActionInvalid({ key: 'comment.empty' })
        return {
          target: target(before),
          text: { key: 'comment.edited' },
          async apply() {
            const next = await guard(() => ports.space.editComment(input.id, input.text, actor.id, before.body))
            return { value: null, patches: [patch(input.id, commentRev(next))] }
          },
          inverse: () => ({ action: 'editComment', input: { id: input.id, text: before.body } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof editInput>, null>),
    workspace.registerAction('resolveComment', {
      authority: 'routine',
      input: resolveInput,
      plan(input, actor) {
        const before = own(ports, input.id, actor)
        const resolved = input.resolved !== false
        return {
          target: target(before),
          text: { key: resolved ? 'comment.resolved' : 'comment.reopened' },
          async apply() {
            const next = await guard(() => ports.space.resolveComment(input.id, resolved, actor.id))
            return { value: null, patches: [patch(next.id, commentRev(next))] }
          },
          inverse: () => ({ action: 'resolveComment', input: { id: input.id, resolved: !resolved } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof resolveInput>, null>),
    workspace.registerAction('deleteComment', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = own(ports, input.id, actor)
        return {
          target: target(before),
          text: { key: 'comment.deleted' },
          async apply() {
            const next = await guard(() => ports.space.deleteComment(input.id, actor.id))
            return { value: null, patches: [patch(input.id, commentRev(next), 'drop')] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
