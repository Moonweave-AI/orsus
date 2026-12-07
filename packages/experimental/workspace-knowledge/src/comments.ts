/* oxlint-disable typescript/no-non-null-assertion -- Each assertion follows a lookup already validated. */
/* oxlint-disable @stylistic/max-len -- Single-expression ledger calls and entity projections stay on one line for readability. */
/**
 * The `comment` kind: ledger comments on doc and task pages and stored comments on goals as the lab's `Comment`, the
 * `attachment` kind, and their actions. Goals are not Space pages, so their comments and every attachment live in the
 * knowledge domain; the id of a goal is not checked here.
 * @module @moonweaveai/cantilune-experimental-workspace-knowledge/comments
 */

import { randomUUID } from 'node:crypto'
import { scopedKey } from '@moonweaveai/cantilune-storage-domain'
import {
  EntityId, WorkspaceActionInvalid,
  type ActionDefinition, type EntityFilter, type EntityPage, type EntityRefResolution, type EntitySummary,
  type InferObject, type KindAdapter, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/cantilune-experimental-workspace-domain'
import { canRead, guard, requireAction, spaceActorId, type KnowledgePorts } from './ports.ts'
import type { AttachmentRow, CommentAnchorRow, GoalCommentRow } from './schema.ts'

/** Kind name of the comment entity. */
export const COMMENT_KIND = 'comment'
/** Kind name of the attachment entity. */
export const ATTACHMENT_KIND = 'attachment'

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

/** A comment of either source: the ledger (doc and task) or the knowledge domain (goal). */
type Found = { readonly source: 'ledger'; readonly comment: Comment } | { readonly source: 'goal'; readonly row: GoalCommentRow }

type Anchor = { readonly block: string; readonly from: number; readonly to: number; readonly quote: string }

/** The anchor a comment shows now: where its quote was found last, else the ledger selection. */
function anchorOf(comment: Comment, moved: CommentAnchorRow | undefined): { anchor: Anchor; detached: boolean } | undefined {
  if (moved !== undefined) return { anchor: { block: moved.block, from: moved.from, to: moved.to, quote: moved.quote }, detached: moved.detached }
  const range = comment.selection?.ranges[0]
  return comment.selection === null || range === undefined ? undefined
    : { anchor: { block: range.blockId, from: range.start, to: range.end, quote: comment.selection.quote }, detached: false }
}

/**
 * Where each anchored comment of a doc sits in the current text. An anchor whose quote still sits at its offsets stays; a
 * moved quote is found again at the nearest occurrence; a missing quote or block marks the comment detached; a quote that
 * returns re-attaches.
 * @param current - anchored comments with their present anchors.
 * @param blocks - current text of each block.
 * @returns the comments whose anchor or detached state changed.
 */
export function resolveAnchors(
  current: readonly { readonly id: string; readonly anchor: Anchor; readonly detached: boolean }[],
  blocks: readonly { readonly id: string; readonly text: string }[],
): { id: string; anchor: Anchor; detached: boolean }[] {
  const out: { id: string; anchor: Anchor; detached: boolean }[] = []
  for (const row of current) {
    const text = blocks.find(block => block.id === row.anchor.block)?.text
    const { from, to, quote } = row.anchor
    let next = row.anchor
    let detached = false
    if (text === undefined) detached = true
    else if (text.slice(from, to) !== quote) {
      let best = -1
      for (let at = text.indexOf(quote); at >= 0 && quote !== ''; at = text.indexOf(quote, at + 1)) if (best < 0 || Math.abs(at - from) < Math.abs(best - from)) best = at
      if (best < 0) detached = true
      else next = { ...row.anchor, from: best, to: best + quote.length }
    }
    if (next !== row.anchor || detached !== row.detached) out.push({ id: row.id, anchor: next, detached })
  }
  return out
}

function entity(ports: KnowledgePorts, comment: Comment): WorkspaceEntity {
  const page = ports.space.getPage(comment.pageId)!
  const moved = ports.domain.table('comment_anchor').get(comment.id)
  const shown = anchorOf(comment, moved)
  return {
    id: EntityId(comment.id),
    rev: Math.max(commentRev(comment), moved?.rev ?? 0),
    on: { kind: page.kind === 'task' ? 'task' : 'doc', id: comment.pageId },
    by: comment.authorId,
    text: comment.body,
    at: Date.parse(comment.createdAt),
    ...comment.editedAt === null ? {} : { edited: true },
    ...comment.resolvedAt === null ? {} : { resolved: true, resolvedBy: comment.resolvedBy ?? '' },
    ...shown === undefined ? {} : { anchor: shown.anchor, ...shown.detached ? { detached: true } : {} },
    ...comment.parentId === null ? {} : { parent: comment.parentId },
    replyState: comment.replyState,
    revisionId: comment.revisionId,
  }
}

function goalEntity(row: GoalCommentRow): WorkspaceEntity {
  return {
    id: EntityId(row.id), rev: row.rev, on: { kind: row.kind ?? 'goal', id: row.goalId }, by: row.by, text: row.text, at: row.at,
    ...row.edited === true ? { edited: true } : {},
    ...row.resolved === undefined ? {} : { resolved: true, resolvedBy: row.resolved.by },
    ...row.parent === undefined ? {} : { parent: row.parent },
  }
}

function attachmentEntity(row: AttachmentRow): WorkspaceEntity {
  return {
    id: EntityId(row.id),
    rev: row.rev,
    on: row.on,
    name: row.name,
    size: row.size,
    by: row.by,
    at: row.at,
    ...row.content === undefined ? {} : { content: row.content },
    ...row.mediaType === undefined ? {} : { mediaType: row.mediaType },
  }
}

/** Undeleted comments of a page the actor may read. */
function liveComments(ports: KnowledgePorts, pageId: string, actor: WorkspaceActor): Comment[] {
  return canRead(ports, pageId, actor) ? ports.space.listComments(pageId).filter(comment => comment.deletedAt === null) : []
}

function summarizeComment(commentEntity: WorkspaceEntity): EntitySummary {
  const rawText = typeof commentEntity['text'] === 'string' ? commentEntity['text'] : ''
  const firstLine = rawText.split(/\r?\n/u).map(line => line.trim()).find(line => line !== '') ?? ''
  const title = firstLine === ''
    ? 'Comment'
    : firstLine.length > 80
      ? `${firstLine.slice(0, 77)}...`
      : firstLine
  const subtitle = typeof commentEntity['by'] === 'string' && commentEntity['by'].trim() !== ''
    ? commentEntity['by'].trim()
    : undefined
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(commentEntity['resolved'] === true ? { badge: 'resolved' } : {}),
    icon: 'comment',
    href: `cantilune://${COMMENT_KIND}/${String(commentEntity.id)}`,
  }
}

function summarizeAttachment(attEntity: WorkspaceEntity): EntitySummary {
  const title = typeof attEntity['name'] === 'string' && attEntity['name'].trim() !== ''
    ? attEntity['name'].trim()
    : 'Attachment'
  const badge = typeof attEntity['mediaType'] === 'string' && attEntity['mediaType'].trim() !== ''
    ? attEntity['mediaType'].trim()
    : undefined
  return {
    title,
    ...(badge === undefined ? {} : { badge }),
    icon: 'attachment',
    href: `cantilune://${ATTACHMENT_KIND}/${String(attEntity.id)}`,
  }
}

/** Space-scoped lookup for a goal comment, falling back to legacy bare keys owned by `spaceId`. */
function getGoalComment(ports: KnowledgePorts, spaceId: string, id: string): GoalCommentRow | undefined {
  const table = ports.domain.table('goal_comment')
  const scoped = table.get(scopedKey(spaceId, id))
  if (scoped !== undefined) return scoped
  const legacy = table.get(id)
  return legacy?.spaceId === spaceId ? legacy : undefined
}

/** Space-scoped lookup for an attachment, falling back to legacy bare keys owned by `spaceId`. */
function getAttachment(ports: KnowledgePorts, spaceId: string, id: string): AttachmentRow | undefined {
  const table = ports.domain.table('attachment')
  const scoped = table.get(scopedKey(spaceId, id))
  if (scoped !== undefined) return scoped
  const legacy = table.get(id)
  return legacy?.spaceId === spaceId ? legacy : undefined
}

function adapter(ports: KnowledgePorts): KindAdapter {
  const live = (pageId: string, actor: WorkspaceActor): Comment[] => liveComments(ports, pageId, actor)
  const goals = (actor: WorkspaceActor): GoalCommentRow[] => [...ports.domain.table('goal_comment').entries()].map(([, row]) => row).filter(row => row.spaceId === actor.spaceId)
  return {
    descriptor: {
      summary: 'Comment or thread reply attached to a doc, task, or goal.',
      searchableFields: ['text', 'by'],
      summarize: summarizeComment,
    },
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const rows = [
        ...ports.space.listPages(actor.spaceId).filter(page => page.lifecycle !== 'purged').flatMap(page => live(page.id, actor)).map(comment => ({ id: comment.id, make: () => entity(ports, comment) })),
        ...goals(actor).map(row => ({ id: row.id, make: () => goalEntity(row) })),
      ].toSorted((a, b) => a.id.localeCompare(b.id))
      const after = filter.cursor
      const rest = after === undefined ? rows : rows.filter(row => row.id > after)
      const page = rest.slice(0, filter.limit ?? rest.length)
      const last = page.at(-1)
      return { items: page.map(row => row.make()), nextCursor: last !== undefined && page.length < rest.length ? last.id : null }
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const goal = getGoalComment(ports, actor.spaceId, id)
      if (goal !== undefined) return goalEntity(goal)
      const found = ports.space.listPages(actor.spaceId).flatMap(page => ports.space.listComments(page.id)).find(comment => comment.id === id)
      return found === undefined || found.deletedAt !== null || !canRead(ports, found.pageId, actor) ? undefined : entity(ports, found)
    },
  }
}

function attachmentAdapter(ports: KnowledgePorts): KindAdapter {
  const visible = (row: AttachmentRow, actor: WorkspaceActor): boolean => row.spaceId === actor.spaceId
    && (row.on.kind === 'goal' || (row.on.kind === 'task' && ports.space.getPage(row.on.id) === undefined) || canRead(ports, row.on.id, actor))
  return {
    descriptor: {
      summary: 'File attachment linked to a doc, task, or goal.',
      searchableFields: ['name', 'mediaType'],
      summarize: summarizeAttachment,
      resolveRef(query: string, actor: WorkspaceActor): EntityRefResolution {
        const raw = query.trim()
        if (raw === '') return { status: 'none' }
        const canonicalPrefix = `cantilune://${ATTACHMENT_KIND}/`
        const legacyPrefix = `dsh://${ATTACHMENT_KIND}/`
        const stripped = raw.startsWith(canonicalPrefix)
          ? raw.slice(canonicalPrefix.length)
          : raw.startsWith(legacyPrefix)
            ? raw.slice(legacyPrefix.length)
            : raw
        const direct = getAttachment(ports, actor.spaceId, stripped)
        if (direct !== undefined && visible(direct, actor)) {
          return { status: 'exact', id: EntityId(direct.id), summary: summarizeAttachment(attachmentEntity(direct)) }
        }
        const lower = stripped.toLowerCase()
        const rows = [...ports.domain.table('attachment').entries()].map(([, row]) => row).filter(row => visible(row, actor))
        const exact = rows.filter(row => row.name.trim().toLowerCase() === lower)
        if (exact.length === 1 && exact[0] !== undefined) {
          return { status: 'exact', id: EntityId(exact[0].id), summary: summarizeAttachment(attachmentEntity(exact[0])) }
        }
        if (exact.length > 1) {
          return {
            status: 'ambiguous',
            candidates: exact.slice(0, 8).map(row => ({ id: EntityId(row.id), summary: summarizeAttachment(attachmentEntity(row)) })),
          }
        }
        const partial = rows.filter(row => row.name.toLowerCase().includes(lower))
        if (partial.length === 1 && partial[0] !== undefined) {
          return { status: 'exact', id: EntityId(partial[0].id), summary: summarizeAttachment(attachmentEntity(partial[0])) }
        }
        if (partial.length > 1) {
          return {
            status: 'ambiguous',
            candidates: partial.slice(0, 8).map(row => ({ id: EntityId(row.id), summary: summarizeAttachment(attachmentEntity(row)) })),
          }
        }
        return { status: 'none' }
      },
    },
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const rows = [...ports.domain.table('attachment').entries()].map(([, row]) => row).filter(row => visible(row, actor)).toSorted((a, b) => a.id.localeCompare(b.id))
      const after = filter.cursor
      const rest = after === undefined ? rows : rows.filter(row => row.id > after)
      const page = rest.slice(0, filter.limit ?? rest.length)
      const last = page.at(-1)
      return { items: page.map(attachmentEntity), nextCursor: last !== undefined && page.length < rest.length ? last.id : null }
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const row = getAttachment(ports, actor.spaceId, id)
      return row !== undefined && visible(row, actor) ? attachmentEntity(row) : undefined
    },
  }
}

function own(ports: KnowledgePorts, id: string, actor: WorkspaceActor): Found {
  const goal = getGoalComment(ports, actor.spaceId, id)
  if (goal !== undefined) return { source: 'goal', row: goal }
  const comment = ports.space.listPages(actor.spaceId).flatMap(page => ports.space.listComments(page.id)).find(row => row.id === id)
  if (comment === undefined || comment.deletedAt !== null) throw new WorkspaceActionInvalid({ key: 'comment.not-found' })
  return { source: 'ledger', comment }
}

/** Page that carries an attached-to doc or task, after a read check; a goal or workspace-work task has no ledger page. */
function requireOn(ports: KnowledgePorts, on: { kind: 'doc' | 'task' | 'goal'; id: string }, actor: WorkspaceActor, action: 'comment' | 'read'): { id: string; label: string; ledger: boolean } {
  if (on.kind === 'goal') return { id: on.id, label: on.id, ledger: false }
  if (on.kind === 'task' && ports.space.getPage(on.id) === undefined) return { id: on.id, label: on.id, ledger: false }
  requireAction(ports, on.id, actor, action)
  return { id: on.id, label: ports.space.getPage(on.id)!.title, ledger: true }
}

/**
 * Register the `comment` and `attachment` kinds and their actions: `createComment`, `reanchorComments`, `editComment`,
 * `resolveComment`, `deleteComment`, `addAttachment`, and `deleteAttachment`.
 * @param workspace - the domain to register with.
 * @param ports - Host services.
 * @returns one disposer that removes every registration.
 */
export function registerComments(workspace: WorkspaceDomainService, ports: KnowledgePorts): () => void {
  const sk = workspace.schemaKit
  const onStruct = sk.struct({
    kind: sk.enum(['doc', 'task', 'goal'] as const, { description: 'Target entity kind.' }),
    id: sk.entityRef(undefined, { description: 'Target entity id.' }),
  }, { description: 'Target entity receiving the comment or attachment.' })

  const anchorStruct = sk.struct({
    block: sk.string({ min: 1 }),
    from: sk.number({ int: true, min: 0 }),
    to: sk.number({ int: true, min: 0 }),
    quote: sk.string(),
  }, { description: 'Inline text selection anchor.' })

  const createFields = {
    on: sk.optional(onStruct),
    doc: sk.optional(sk.entityRef('doc', { aliases: ['docId', 'pageId'], description: 'Shorthand target doc id when commenting on a doc.' })),
    text: sk.string({ max: 20_000, aliases: ['body', 'content'], description: 'Comment text.' }),
    anchor: sk.optional(anchorStruct),
    parent: sk.optional(sk.entityRef(COMMENT_KIND, { aliases: ['parentId'], description: 'Optional parent comment id for replies.' })),
    id: sk.optional(sk.string({ min: 1, description: 'Optional explicit id used when restoring a deleted stored comment.' })),
  }
  const createInput = sk.object(createFields, {
    description: 'Create a comment on a doc, task, or goal.',
    refine: data => data['on'] === undefined && data['doc'] === undefined
      ? "Provide either 'on' ({ kind, id }) or 'doc' (doc id)."
      : undefined,
  })
  type CreateInput = InferObject<typeof createFields>

  const commentIdField = sk.entityRef(COMMENT_KIND, { aliases: ['commentId'], description: 'Comment id.' })

  const editFields = {
    id: commentIdField,
    text: sk.string({ max: 20_000, aliases: ['body', 'content'], description: 'Updated comment text.' }),
  }
  const editInput = sk.object(editFields, { description: 'Edit an existing comment.' })
  type EditInput = InferObject<typeof editFields>

  const resolveFields = {
    id: commentIdField,
    resolved: sk.optional(sk.boolean({ description: 'True to resolve (default), false to reopen.' })),
  }
  const resolveInput = sk.object(resolveFields, { description: 'Resolve or reopen a comment thread.' })
  type ResolveInput = InferObject<typeof resolveFields>

  const commentIdFields = { id: commentIdField }
  const commentIdInput = sk.object(commentIdFields, { description: 'Identify a comment by id.' })
  type CommentIdInput = InferObject<typeof commentIdFields>

  const reanchorFields = {
    doc: sk.entityRef('doc', { aliases: ['docId', 'pageId'], description: 'Document id whose comment anchors to recompute.' }),
    blocks: sk.array(sk.struct({ id: sk.string({ min: 1 }), text: sk.string() }), { max: 5000, description: 'Current text blocks of the document.' }),
  }
  const reanchorInput = sk.object(reanchorFields, { description: 'Recompute inline comment anchors against updated doc blocks.' })
  type ReanchorInput = InferObject<typeof reanchorFields>

  const attachFields = {
    on: sk.optional(onStruct),
    doc: sk.optional(sk.entityRef('doc', { aliases: ['docId', 'pageId'], description: 'Shorthand target doc id when attaching to a doc.' })),
    name: sk.string({ max: 300, description: 'Attachment file name.' }),
    size: sk.optional(sk.number({ int: true, min: 0, description: 'Attachment byte size.' })),
    content: sk.optional(sk.string({ max: 2_000_000, description: 'Optional inline content.' })),
    mediaType: sk.optional(sk.string({ min: 1, max: 200, description: 'Optional MIME media type.' })),
    id: sk.optional(sk.string({ min: 1, description: 'Optional explicit id used when restoring a deleted attachment.' })),
  }
  const attachInput = sk.object(attachFields, {
    description: 'Attach a file or inline artifact to a doc, task, or goal.',
    refine: data => data['on'] === undefined && data['doc'] === undefined
      ? "Provide either 'on' ({ kind, id }) or 'doc' (doc id)."
      : undefined,
  })
  type AttachInput = InferObject<typeof attachFields>

  const attachmentIdFields = { id: sk.entityRef(ATTACHMENT_KIND, { aliases: ['attachmentId'], description: 'Attachment id.' }) }
  const attachmentIdInput = sk.object(attachmentIdFields, { description: 'Identify an attachment by id.' })
  type AttachmentIdInput = InferObject<typeof attachmentIdFields>

  const patch = (id: string, rev: number, op: 'put' | 'drop' = 'put') => ({ kind: COMMENT_KIND, id: EntityId(id), rev, op })
  const attachPatch = (id: string, rev: number, op: 'put' | 'drop') => ({ kind: ATTACHMENT_KIND, id: EntityId(id), rev, op })
  const target = (found: Found) => found.source === 'goal'
    ? { kind: COMMENT_KIND, id: EntityId(found.row.id), label: found.row.goalId }
    : { kind: COMMENT_KIND, id: EntityId(found.comment.id), label: ports.space.getPage(found.comment.pageId)?.title ?? '' }
  const textOf = (found: Found): string => found.source === 'goal' ? found.row.text : found.comment.body
  const putGoal = async (row: GoalCommentRow): Promise<void> => {
    await ports.domain.transaction((tx) => {
      const table = tx.table('goal_comment')
      if (table.get(row.id)?.spaceId === row.spaceId) table.delete(row.id)
      table.put(scopedKey(row.spaceId, row.id), row)
    })
  }
  const disposers = [
    workspace.registerKind(COMMENT_KIND, adapter(ports)),
    workspace.registerKind(ATTACHMENT_KIND, attachmentAdapter(ports)),
    workspace.registerAction('createComment', {
      authority: 'routine',
      aliases: ['addComment', 'postComment'],
      area: 'knowledge',
      kind: COMMENT_KIND,
      summary: 'Create a comment on a doc, task, or goal.',
      input: createInput,
      plan(input, actor) {
        if (input.text.trim() === '') throw new WorkspaceActionInvalid({ key: 'comment.empty' })
        const onRef = input.on ?? { kind: 'doc' as const, id: input.doc! }
        const on = requireOn(ports, onRef, actor, 'comment')
        if (!on.ledger && input.id !== undefined && getGoalComment(ports, actor.spaceId, input.id) !== undefined) {
          throw new WorkspaceActionInvalid({ key: 'comment.exists' })
        }
        const label = on.label
        return {
          target: { kind: COMMENT_KIND, id: EntityId(on.id), label },
          text: { key: 'comment.created', params: { title: label } },
          async apply() {
            if (!on.ledger) {
              const row: GoalCommentRow = {
                id: input.id ?? `gc-${randomUUID()}`, spaceId: actor.spaceId, kind: onRef.kind === 'task' ? 'task' : 'goal', goalId: onRef.id, by: actor.id, text: input.text, at: ports.now(), rev: input.id === undefined ? 1 : ports.now(),
                ...input.parent === undefined ? {} : { parent: input.parent },
              }
              await putGoal(row)
              await workspace.indexEntityRefs(actor.spaceId, { kind: COMMENT_KIND, id: row.id, title: label }, [input.text])
              return { value: { id: row.id }, patches: [patch(row.id, row.rev)] }
            }
            const { comment } = await guard(() => ports.space.addComment({
              pageId: onRef.id, revisionId: ports.space.getPage(onRef.id)!.headRevisionId, authorId: spaceActorId(ports, actor), body: input.text, parentId: input.parent ?? null,
              anchor: input.anchor === undefined ? '' : `${input.anchor.block}:${input.anchor.from}-${input.anchor.to}`,
              anchorUnit: input.anchor === undefined ? 'none' : 'char',
              selection: input.anchor === undefined ? null : { quote: input.anchor.quote, ranges: [{ blockId: input.anchor.block, start: input.anchor.from, end: input.anchor.to }] },
            }))
            await workspace.indexEntityRefs(actor.spaceId, { kind: COMMENT_KIND, id: comment.id, title: label }, [input.text])
            return { value: { id: comment.id }, patches: [patch(comment.id, commentRev(comment))] }
          },
          inverse: outcome => ({ action: 'deleteComment', input: { id: outcome.value.id } }),
        }
      },
    } satisfies ActionDefinition<CreateInput, { id: string }>),
    workspace.registerAction('reanchorComments', {
      authority: 'routine',
      area: 'knowledge',
      kind: COMMENT_KIND,
      summary: 'Recompute inline comment anchors against updated document blocks.',
      input: reanchorInput,
      plan(input, actor) {
        requireAction(ports, input.doc, actor, 'read')
        const comments = liveComments(ports, input.doc, actor)
        const current = comments.flatMap((comment) => {
          const shown = anchorOf(comment, ports.domain.table('comment_anchor').get(comment.id))
          return shown === undefined ? [] : [{ id: comment.id, anchor: shown.anchor, detached: shown.detached }]
        })
        const moved = resolveAnchors(current, input.blocks)
        if (moved.length === 0) throw new WorkspaceActionInvalid({ key: 'comment.no-change' })
        return {
          silent: true,
          target: { kind: COMMENT_KIND, id: EntityId(input.doc), label: ports.space.getPage(input.doc)!.title },
          text: { key: 'comment.reanchored' },
          async apply() {
            const rows = moved.map((row): CommentAnchorRow => ({
              commentId: row.id, spaceId: actor.spaceId, ...row.anchor, detached: row.detached,
              rev: (ports.domain.table('comment_anchor').get(row.id)?.rev ?? commentRev(comments.find(comment => comment.id === row.id)!)) + 1,
            }))
            await ports.domain.transaction((tx) => { for (const row of rows) tx.table('comment_anchor').put(row.commentId, row) })
            return { value: null, patches: rows.map(row => patch(row.commentId, Math.max(row.rev, commentRev(comments.find(comment => comment.id === row.commentId)!)))) }
          },
        }
      },
    } satisfies ActionDefinition<ReanchorInput, null>),
    workspace.registerAction('editComment', {
      authority: 'routine',
      aliases: ['updateComment'],
      area: 'knowledge',
      kind: COMMENT_KIND,
      summary: 'Edit an existing comment.',
      input: editInput,
      plan(input, actor) {
        const before = own(ports, input.id, actor)
        const previous = textOf(before)
        if (input.text.trim() === '' && (before.source === 'goal' || before.comment.attachments.length === 0)) throw new WorkspaceActionInvalid({ key: 'comment.empty' })
        const commentTarget = target(before)
        return {
          target: commentTarget,
          text: { key: 'comment.edited' },
          async apply() {
            if (before.source === 'goal') {
              const next: GoalCommentRow = { ...before.row, text: input.text, edited: true, rev: before.row.rev + 1 }
              await putGoal(next)
              await workspace.indexEntityRefs(actor.spaceId, { kind: COMMENT_KIND, id: next.id, title: commentTarget.label }, [input.text])
              return { value: null, patches: [patch(next.id, next.rev)] }
            }
            const next = await guard(() => ports.space.editComment(input.id, input.text, spaceActorId(ports, actor), before.comment.body))
            await workspace.indexEntityRefs(actor.spaceId, { kind: COMMENT_KIND, id: input.id, title: commentTarget.label }, [input.text])
            return { value: null, patches: [patch(input.id, commentRev(next))] }
          },
          inverse: () => ({ action: 'editComment', input: { id: input.id, text: previous } }),
        }
      },
    } satisfies ActionDefinition<EditInput, null>),
    workspace.registerAction('resolveComment', {
      authority: 'routine',
      area: 'knowledge',
      kind: COMMENT_KIND,
      summary: 'Resolve or reopen a comment thread.',
      input: resolveInput,
      plan(input, actor) {
        const before = own(ports, input.id, actor)
        const resolved = input.resolved !== false
        return {
          target: target(before),
          text: { key: resolved ? 'comment.resolved' : 'comment.reopened' },
          async apply() {
            if (before.source === 'goal') {
              const { resolved: _previous, ...rest } = before.row
              const next: GoalCommentRow = { ...rest, ...resolved ? { resolved: { by: actor.id } } : {}, rev: before.row.rev + 1 }
              await putGoal(next)
              return { value: null, patches: [patch(next.id, next.rev)] }
            }
            const next = await guard(() => ports.space.resolveComment(input.id, resolved, spaceActorId(ports, actor)))
            return { value: null, patches: [patch(next.id, commentRev(next))] }
          },
          inverse: () => ({ action: 'resolveComment', input: { id: input.id, resolved: !resolved } }),
        }
      },
    } satisfies ActionDefinition<ResolveInput, null>),
    workspace.registerAction('deleteComment', {
      authority: 'routine',
      aliases: ['removeComment'],
      area: 'knowledge',
      kind: COMMENT_KIND,
      summary: 'Delete a comment.',
      input: commentIdInput,
      plan(input, actor) {
        const before = own(ports, input.id, actor)
        return {
          target: target(before),
          text: { key: 'comment.deleted' },
          async apply() {
            if (before.source === 'goal') {
              await ports.domain.transaction((tx) => {
                const table = tx.table('goal_comment')
                table.delete(scopedKey(actor.spaceId, input.id))
                if (table.get(input.id)?.spaceId === actor.spaceId) table.delete(input.id)
              })
              return { value: null, patches: [patch(input.id, before.row.rev + 1, 'drop')] }
            }
            const next = await guard(() => ports.space.deleteComment(input.id, spaceActorId(ports, actor)))
            return { value: null, patches: [patch(input.id, commentRev(next), 'drop')] }
          },
          inverse: () => {
            if (before.source === 'goal') {
              return {
                action: 'createComment',
                input: {
                  id: before.row.id,
                  on: { kind: before.row.kind ?? 'goal', id: before.row.goalId },
                  text: before.row.text,
                  ...before.row.parent === undefined ? {} : { parent: before.row.parent },
                },
              }
            }
            const onKind: 'doc' | 'task' = ports.space.getPage(before.comment.pageId)?.kind === 'task' ? 'task' : 'doc'
            const shown = anchorOf(before.comment, ports.domain.table('comment_anchor').get(before.comment.id))
            return {
              action: 'createComment',
              input: {
                on: { kind: onKind, id: before.comment.pageId },
                text: before.comment.body,
                ...shown === undefined ? {} : { anchor: shown.anchor },
                ...before.comment.parentId === null ? {} : { parent: before.comment.parentId },
              },
            }
          },
        }
      },
    } satisfies ActionDefinition<CommentIdInput, null>),
    workspace.registerAction('addAttachment', {
      authority: 'routine',
      area: 'knowledge',
      kind: ATTACHMENT_KIND,
      summary: 'Add an attachment to a doc, task, or goal.',
      input: attachInput,
      plan(input, actor) {
        if (input.name.trim() === '') throw new WorkspaceActionInvalid({ key: 'attachment.empty' })
        if (input.id !== undefined && getAttachment(ports, actor.spaceId, input.id) !== undefined) throw new WorkspaceActionInvalid({ key: 'attachment.exists' })
        const onRef = input.on ?? { kind: 'doc' as const, id: input.doc! }
        const on = requireOn(ports, onRef, actor, 'comment')
        return {
          target: { kind: ATTACHMENT_KIND, id: EntityId(on.id), label: on.label },
          text: { key: 'attachment.added', params: { name: input.name, title: on.label } },
          async apply() {
            const size = input.size ?? (input.content === undefined ? 0 : Buffer.byteLength(input.content, 'utf8'))
            const row: AttachmentRow = {
              id: input.id ?? `at-${randomUUID()}`, spaceId: actor.spaceId, on: onRef, name: input.name, size,
              ...input.content === undefined ? {} : { content: input.content },
              ...input.mediaType === undefined ? {} : { mediaType: input.mediaType },
              by: actor.id, at: ports.now(), rev: input.id === undefined ? 1 : ports.now(),
            }
            await ports.domain.transaction((tx) => {
              const table = tx.table('attachment')
              if (table.get(row.id)?.spaceId === row.spaceId) table.delete(row.id)
              table.put(scopedKey(row.spaceId, row.id), row)
            })
            return { value: { id: row.id }, patches: [attachPatch(row.id, row.rev, 'put')] }
          },
          inverse: outcome => ({ action: 'deleteAttachment', input: { id: outcome.value.id } }),
        }
      },
    } satisfies ActionDefinition<AttachInput, { id: string }>),
    workspace.registerAction('deleteAttachment', {
      authority: 'routine',
      aliases: ['removeAttachment'],
      area: 'knowledge',
      kind: ATTACHMENT_KIND,
      summary: 'Delete an attachment.',
      input: attachmentIdInput,
      plan(input, actor) {
        const row = getAttachment(ports, actor.spaceId, input.id)
        if (row === undefined) throw new WorkspaceActionInvalid({ key: 'attachment.not-found' })
        if (row.on.kind !== 'goal' && !(row.on.kind === 'task' && ports.space.getPage(row.on.id) === undefined)) requireAction(ports, row.on.id, actor, 'comment')
        return {
          target: { kind: ATTACHMENT_KIND, id: EntityId(row.id), label: row.name },
          text: { key: 'attachment.removed', params: { name: row.name } },
          async apply() {
            await ports.domain.transaction((tx) => {
              const table = tx.table('attachment')
              table.delete(scopedKey(actor.spaceId, row.id))
              if (table.get(row.id)?.spaceId === actor.spaceId) table.delete(row.id)
            })
            return { value: null, patches: [attachPatch(row.id, row.rev + 1, 'drop')] }
          },
          inverse: () => ({
            action: 'addAttachment',
            input: {
              id: row.id, on: row.on, name: row.name, size: row.size,
              ...row.content === undefined ? {} : { content: row.content },
              ...row.mediaType === undefined ? {} : { mediaType: row.mediaType },
            },
          }),
        }
      },
    } satisfies ActionDefinition<AttachmentIdInput, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
