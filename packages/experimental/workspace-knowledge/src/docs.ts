/* oxlint-disable typescript/no-non-null-assertion -- Each assertion follows a lookup already validated. */
/* oxlint-disable @stylistic/max-len -- Single-expression ledger calls and entity projections stay on one line for readability. */
/**
 * The `doc` kind: pages, databases, and folders of the Space ledger as the lab's `Doc`, and its actions.
 * Entities are projections of ledger pages; the ledger stays the owner of titles, parents, revisions, grants, and trash.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/docs
 */

import { randomUUID } from 'node:crypto'
import { parseEntityUri, scanEntityRefs } from '@moonweaveai/orsus-entity-ref/types'
import {
  EntityId, WorkspaceActionInvalid,
  type ActionDefinition, type ApplyOutcome, type EntityFilter, type EntityPage, type EntityPatch,
  type EntityRefResolution, type EntitySummary, type InferObject, type KindAdapter,
  type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { newSourceLines } from './doc-sources.ts'
import { registerDocBlocks } from './blocks.ts'
import { notifyMentions } from './mention-notices.ts'
import { canRead, guard, requireAction, spaceActorId, type KnowledgePorts } from './ports.ts'
import { SpaceStateError, type DeletedPageSnapshot } from '@moonweaveai/orsus-space'
import {
  appendLinkedDbRow, assertRowPageAssignable, assertUniqueRowIds, buildDbSchemaFields, capturePageLifecycleSnapshot,
  captureProjectedLinksForPages, docSpaceLockKey, initializeDocDb, isLiveDbDoc, linkedRowPages,
  persistProjectedLinksForPages, readDocDbJson, syncDatabaseRowsForPages, withInFlightDbChildGuard,
  type DbRowSyncAction, type PageLifecycleSnapshot,
} from './db.ts'
import { DOC_STATUSES, type DocDbRow, type DocMetaRow, type DocRevisionNameRow, type DocTrashRow } from './schema.ts'

/** Kind name of the doc entity. */
export const DOC_KIND = 'doc'

type Page = NonNullable<ReturnType<KnowledgePorts['space']['getPage']>>

/**
 * Whether a ledger page is a doc: prose content, a folder, or a database. Tasks, agents, discussion uploads, and mounted
 * files belong to other kinds.
 * @param page - ledger page.
 * @returns true for a doc page that has not been purged.
 */
export function isDoc(page: Page): boolean {
  if (page.lifecycle === 'purged') return false
  if (page.kind === 'content') return page.bodyKind === 'prose' && (page.organizationRole === null || page.organizationRole === 'folder' || page.organizationRole === 'project' || page.organizationRole === 'wiki' || page.organizationRole === 'collection')
  if (page.kind === 'organization') {
    // Agent creation commits the internal index before the resident charter exists.
    if (page.organizationRole === 'index') return false
    if (page.organizationRole === 'project' && page.bodyKind !== 'prose') return false
    return true
  }
  return false
}

/**
 * Whether a ledger page is the persona anchor page of any registered resident agent.
 * @param ports - Host services.
 * @param pageId - ledger page id.
 * @returns true when a resident's charter points at `pageId`.
 */
export function isResidentPersonaPage(ports: KnowledgePorts, pageId: string): boolean {
  return ports.residents?.list?.().some(resident => resident.charter.personaPage.pageId === pageId) === true
}

function isUserDoc(ports: KnowledgePorts, page: Page): boolean {
  return isDoc(page) && !isResidentPersonaPage(ports, page.id)
}

/**
 * Revision of a doc: the ledger's last-update instant in milliseconds. Every field the doc projects, including trash
 * state, moves it.
 * @param page - ledger page.
 * @returns a positive integer.
 */
export function docRev(page: Page): number {
  return Math.max(1, Date.parse(page.updatedAt))
}

const docKind = (page: Page): 'page' | 'db' => page.organizationRole === 'database' ? 'db' : 'page'

/** A doc refers to a file when its text contains `dsh-file:<file id>`, as a link target or a bare token. */
const FILE_REFERENCE = /dsh-file:([A-Za-z0-9-]+)/g
/** A doc refers to a task via a markdown link `[...](task:<id>)`. */
const TASK_LINK_REFERENCE = /\[[^\]]*\]\(task:([A-Za-z0-9_-]+)\)/g
/** A doc refers to a task via an issue-key token such as `CAN-12`. */
const TASK_KEY_REFERENCE = /\b[A-Z]{2,8}-\d+\b/g
/** Markdown link to a doc: `[label](page:<id>)` or `[label](<id>)`. */
const DOC_LINK_REFERENCE = /\[[^\]]*\]\((?:page:)?([A-Za-z0-9_-]+)\)/g
/** Obsidian-style wikilink to a doc by title or id: `[[Doc Title]]` or `[[Doc Title|alias]]`. */
const WIKILINK_REFERENCE = /\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g

interface DocSpaceIndex {
  readonly activeById: ReadonlySet<string>
  readonly activeByTitle: ReadonlyMap<string, string>
  readonly ownerPrincipalId: string | undefined
}

function buildDocSpaceIndex(ports: KnowledgePorts, spaceId: string): DocSpaceIndex {
  const activeDocs = ports.space.listPages(spaceId).filter(page => isUserDoc(ports, page) && page.lifecycle === 'active')
  const activeById = new Set<string>()
  const activeByTitle = new Map<string, string>()
  for (const page of activeDocs) {
    activeById.add(page.id)
    activeByTitle.set(page.title.trim().toLowerCase(), page.id)
  }
  return {
    activeById,
    activeByTitle,
    ownerPrincipalId: resolveSpaceOwnerPrincipalId(ports, spaceId),
  }
}

function docReferencesFromText(
  ports: KnowledgePorts,
  spaceId: string,
  selfId: string,
  text: string,
  index?: DocSpaceIndex,
): string[] {
  if (text === '') return []
  const resolvedIndex = index ?? buildDocSpaceIndex(ports, spaceId)
  const { activeById: byId, activeByTitle: byTitle } = resolvedIndex
  const targets = new Set<string>()
  for (const match of scanEntityRefs(text)) {
    if ((match.ref.kind === DOC_KIND || match.ref.kind === 'db' || match.ref.kind === 'page') && match.ref.id !== selfId && byId.has(match.ref.id)) {
      targets.add(match.ref.id)
    }
  }
  for (const match of text.matchAll(DOC_LINK_REFERENCE)) {
    const candidate = match[1]!
    if (candidate !== selfId && byId.has(candidate)) targets.add(candidate)
  }
  for (const match of text.matchAll(WIKILINK_REFERENCE)) {
    const raw = match[1]!.trim()
    if (raw !== selfId && byId.has(raw)) targets.add(raw)
    else {
      const resolved = byTitle.get(raw.toLowerCase())
      if (resolved !== undefined && resolved !== selfId) targets.add(resolved)
    }
  }
  return [...targets]
}

function fileReferencesFromText(text: string): string[] {
  if (text === '') return []
  const ids = new Set<string>()
  for (const match of scanEntityRefs(text)) {
    if (match.ref.kind === 'file') ids.add(match.ref.id)
  }
  for (const match of text.matchAll(FILE_REFERENCE)) ids.add(match[1]!)
  return [...ids]
}

/**
 * Ids named by `dsh-file:` or `orsus://file/` references in a doc's head text.
 * @param ports - Host services.
 * @param page - doc page.
 * @returns the referenced file ids, in order of first appearance and without duplicates.
 */
export function fileReferencesOf(ports: KnowledgePorts, page: Page): string[] {
  const text = ports.space.listRevisions(page.id).find(revision => revision.id === page.headRevisionId)?.text ?? ''
  return fileReferencesFromText(text)
}

/**
 * Task ids referenced in markdown text via `orsus://task/<id>`, `[...](task:<id>)`, or issue keys such as `CAN-12`.
 * @param text - markdown body text.
 * @returns unique referenced task ids in order of first appearance.
 */
export function taskReferencesOf(text: string): string[] {
  if (text === '') return []
  const ids = new Set<string>()
  for (const match of scanEntityRefs(text)) {
    if (match.ref.kind === 'task') ids.add(match.ref.id)
  }
  for (const match of text.matchAll(TASK_LINK_REFERENCE)) ids.add(match[1]!)
  for (const match of text.matchAll(TASK_KEY_REFERENCE)) ids.add(match[0])
  return [...ids]
}

function normalizeDocStatus(status: NonNullable<DocMetaRow['status']>): 'todo' | 'progress' | 'done' {
  switch (status) {
    case 'draft':
    case 'todo':
      return 'todo'
    case 'active':
    case 'progress':
      return 'progress'
    case 'archived':
    case 'done':
      return 'done'
  }
}

/** The doc, resolved grantee principal, and existing grant a share or unshare action addresses; requires the `share` action. */
function shareSubjectOf(ports: KnowledgePorts, input: { readonly doc: string; readonly who: string }, actor: WorkspaceActor) {
  const doc = ownDoc(ports, input.doc, actor)
  requireAction(ports, input.doc, actor, 'share')
  const granteePrincipalId = resolveGranteePrincipalId(ports, input.who, actor.spaceId)
  const before = ports.space.grantsFor(input.doc).find(grant => granteeOf(grant) === granteePrincipalId || granteeOf(grant) === input.who)
  return { doc, granteePrincipalId, before }
}

function currentDocRev(ports: KnowledgePorts, page: Page): number {
  const meta = ports.domain.table('doc_meta').get(page.id)
  const db = ports.domain.table('doc_db').get(page.id)
  let rev = Math.max(docRev(page), meta?.rev ?? 0, db?.rev ?? 0)
  if (docKind(page) === 'db' && db !== undefined) {
    for (const { linked, meta: linkedMeta } of linkedRowPages(ports, page, db)) {
      rev = Math.max(rev, docRev(linked), linkedMeta?.rev ?? 0)
    }
  }
  return rev
}

function mergeDocPatches(primary: readonly EntityPatch[], extra: readonly EntityPatch[]): EntityPatch[] {
  if (extra.length === 0) return [...primary]
  const byId = new Map<string, EntityPatch>()
  for (const patch of primary) byId.set(patch.id, patch)
  for (const patch of extra) {
    const existing = byId.get(patch.id)
    if (existing === undefined || (existing.op !== 'drop' && patch.rev > existing.rev)) {
      byId.set(patch.id, patch)
    }
  }
  return [...byId.values()]
}

interface References {
  readonly tasks: Map<string, Set<string>>
  readonly docs: Map<string, Set<string>>
}

function referencesOf(ports: KnowledgePorts, actor: WorkspaceActor, only?: string): References {
  const tasks = new Map<string, Set<string>>()
  const docs = new Map<string, Set<string>>()
  const views = ports.space.listReferences(actor.spaceId, spaceActorId(ports, actor), only === undefined ? {} : { fromPageId: only })
  for (const view of views) {
    const target = ports.space.getPage(view.toPageId)
    if (target === undefined || target.lifecycle !== 'active') continue
    const bucket = target.kind === 'task' ? tasks : isUserDoc(ports, target) ? docs : undefined
    if (bucket === undefined) continue
    const set = bucket.get(view.fromPageId) ?? new Set<string>()
    set.add(target.id)
    bucket.set(view.fromPageId, set)
  }
  return { tasks, docs }
}

function trashedDocRoot(ports: KnowledgePorts, id: string, actor: WorkspaceActor): Page {
  const root = ownDoc(ports, id, actor)
  if (root.lifecycle !== 'trashed') throw new WorkspaceActionInvalid({ key: 'doc.not-trashed' })
  requireAction(ports, id, actor, 'write')
  return root
}

function resolveSpaceOwnerPrincipalId(ports: KnowledgePorts, spaceId: string): string | undefined {
  if (typeof ports.space.listMembers !== 'function') return undefined
  const owners = ports.space.listMembers(spaceId).filter(member => member.role === 'owner')
  if (owners.length === 0) return undefined
  if (typeof ports.space.getPrincipal === 'function') {
    const humanOwner = owners.find((member) => {
      const principal = ports.space.getPrincipal(member.principalId)
      return principal?.kind === 'local-user' || principal?.kind === 'account'
    })
    if (humanOwner !== undefined) return humanOwner.principalId
  }
  return owners[0]?.principalId
}

function resolveDocAuthorId(
  ports: KnowledgePorts,
  spaceId: string,
  raw: string | null | undefined,
  index?: DocSpaceIndex,
): string | undefined {
  if (raw == null || raw === '') return undefined
  if (raw === 'owner') return index !== undefined ? index.ownerPrincipalId : resolveSpaceOwnerPrincipalId(ports, spaceId)
  return raw
}

/**
 * Extract a compact plain-text excerpt from a Space doc's Markdown body for list-projected embeds and hover cards.
 * @param markdown - Raw Markdown body stored on the page's head revision.
 * @param maxChars - Maximum character budget for the returned excerpt.
 * @returns Trimmed plain-text excerpt, or undefined when the document has no visible text.
 */
export function extractDocExcerpt(markdown: string, maxChars = 240): string | undefined {
  if (markdown.trim() === '') return undefined
  const plain = markdown
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/^:::[a-z0-9_]+.*$/gmu, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu, (_m, target: string, alias?: string) => alias ?? target)
    .replace(/^#{1,6}\s+/gmu, '')
    .replace(/^>\s?/gmu, '')
    .replace(/[*_~`]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  if (plain === '') return undefined
  return plain.length <= maxChars ? plain : `${plain.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

/** Whether a page keeps its own access list instead of following its parent and the Space. */
const isRestricted = (ports: KnowledgePorts, page: Page): boolean =>
  page.aclMode === 'restrict' || ports.space.pageAudience(page.id) === 'private'

/** The nearest page above `page` that keeps its own access list, which then also decides who reads `page`. */
function restrictedAncestorOf(ports: KnowledgePorts, page: Page): string | undefined {
  const seen = new Set<string>([page.id])
  for (let id = page.parentId; id !== null && !seen.has(id);) {
    seen.add(id)
    const above = ports.space.getPage(id)
    if (above === undefined) return undefined
    if (isRestricted(ports, above)) return above.id
    id = above.parentId
  }
  return undefined
}

function entity(
  ports: KnowledgePorts,
  page: Page,
  order: number,
  refs: References,
  withBody: boolean,
  index?: DocSpaceIndex,
): WorkspaceEntity {
  const trash = ports.domain.table('doc_trash').get(page.id)
  const meta = ports.domain.table('doc_meta').get(page.id)
  const shares = ports.space.grantsFor(page.id).map(grant => ({
    who: resolveShareWho(ports, granteeOf(grant), page.spaceId),
    role: grant.level === 'edit' ? 'edit' as const : 'view' as const,
  }))
  const revisions = ports.space.listRevisions(page.id)
  const head = revisions.find(revision => revision.id === page.headRevisionId)
  const headText = head?.text ?? ''
  const agent = meta?.agent ?? page.assigneeAgentId
  const kind = docKind(page)
  const resolvedOwner = resolveDocAuthorId(ports, page.spaceId, meta?.owner, index)
  // An agent creates pages with the authority of the person it works for; the first version names the agent.
  const firstAuthor = page.createdBy === null ? undefined : revisions.find(revision => revision.sequence === 1)?.authorPrincipalId
  const resolvedBy = resolveDocAuthorId(ports, page.spaceId, firstAuthor ?? page.createdBy, index)
  const effectiveCover = meta?.cover ?? (page.cover ?? undefined)
  const excerpt = extractDocExcerpt(headText)
  const restrictedBy = restrictedAncestorOf(ports, page)
  const taskMentions = [...new Set([...(refs.tasks.get(page.id) ?? []), ...taskReferencesOf(headText)])].toSorted()
  const docMentions = [...new Set([...(refs.docs.get(page.id) ?? []), ...docReferencesFromText(ports, page.spaceId, page.id, headText, index)])].toSorted()
  return {
    id: EntityId(page.id),
    rev: currentDocRev(ports, page),
    title: page.title,
    kind,
    parent: page.parentId,
    space: page.spaceId,
    order,
    fav: page.favorite,
    ...agent === null ? {} : { agent },
    ...meta?.status === undefined ? {} : { status: normalizeDocStatus(meta.status) },
    ...meta?.project === undefined ? {} : { project: meta.project },
    ...resolvedOwner === undefined ? {} : { owner: resolvedOwner },
    ...meta?.goal === undefined ? {} : { goal: meta.goal },
    ...effectiveCover === undefined ? {} : { cover: effectiveCover },
    ...excerpt === undefined ? {} : { excerpt },
    mentions: {
      tasks: taskMentions,
      files: fileReferencesFromText(headText).filter((id) => {
        const file = ports.domain.table('file').get(id)
        return file !== undefined && file.spaceId === page.spaceId && file.trashed === undefined
      }).toSorted(),
      docs: docMentions,
    },
    created: Date.parse(page.createdAt),
    updated: Date.parse(page.updatedAt),
    ...resolvedBy === undefined ? {} : { by: resolvedBy },
    ...page.icon === null ? {} : { icon: page.icon },
    shares,
    ...isRestricted(ports, page) ? { restricted: true } : {},
    ...restrictedBy === undefined ? {} : { restrictedBy },
    headRevisionId: page.headRevisionId,
    ...kind === 'db' ? { db: readDocDbJson(ports, page.id) } : {},
    ...page.lifecycle === 'trashed'
      ? {
        trashed: true,
        ...page.trashedAt === null ? {} : { trashedAt: Date.parse(page.trashedAt) },
        ...trash === undefined ? {} : { trashedWith: trash.with, trashedBy: trash.by },
      }
      : {},
    ...withBody && head?.text != null ? { body: head.text } : {},
  }
}

/**
 * Pages of a Space that are docs and readable by the actor, with each page's rank among its siblings.
 * @param ports - Host services.
 * @param actor - viewer.
 * @returns readable doc pages with sibling ranks.
 */
function readable(ports: KnowledgePorts, actor: WorkspaceActor): { page: Page; order: number }[] {
  const pages = ports.space.listPages(actor.spaceId).filter(page => isUserDoc(ports, page))
  const rank = new Map<string, number>()
  const byParent = Map.groupBy(pages, page => page.parentId ?? '')
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id)).forEach((page, index) => { rank.set(page.id, index) })
  }
  return pages.filter(page => canRead(ports, page.id, actor)).map(page => ({ page, order: rank.get(page.id) as number }))
}

function summarizeDoc(docEntity: WorkspaceEntity): EntitySummary {
  const title = typeof docEntity['title'] === 'string' && docEntity['title'].trim() !== ''
    ? docEntity['title'].trim()
    : 'Untitled Doc'
  const kind = docEntity['kind']
  const badge = kind === 'db' ? 'db' : undefined
  const icon = kind === 'db' ? 'db' : 'doc'
  const subtitle = typeof docEntity['project'] === 'string' && docEntity['project'].trim() !== ''
    ? docEntity['project'].trim()
    : typeof docEntity['status'] === 'string' && docEntity['status'] !== ''
      ? docEntity['status']
      : undefined
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(badge === undefined ? {} : { badge }),
    icon,
    href: `orsus://${DOC_KIND}/${String(docEntity.id)}`,
  }
}

function summarizePageQuick(ports: KnowledgePorts, page: Page): EntitySummary {
  const meta = ports.domain.table('doc_meta').get(page.id)
  const kind = docKind(page)
  const title = page.title.trim() !== '' ? page.title.trim() : 'Untitled Doc'
  const badge = kind === 'db' ? 'db' : undefined
  const icon = kind === 'db' ? 'db' : 'doc'
  const subtitle = meta?.project !== undefined && meta.project.trim() !== ''
    ? meta.project.trim()
    : meta?.status !== undefined
      ? normalizeDocStatus(meta.status)
      : undefined
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(badge === undefined ? {} : { badge }),
    icon,
    href: `orsus://${DOC_KIND}/${page.id}`,
  }
}

const HEADING_LINE_RE = /^(#{1,6})\s+(.+?)\s*#*$/u
const FENCE_LINE_RE = /^(`{3,}|~{3,})/u

function normalizeHeadingText(raw: string): string {
  return raw.replace(/^#{1,6}\s+/u, '').replace(/\s*#+$/u, '').trim().toLowerCase()
}

function findNextHeadingLine(
  lines: readonly string[],
  startIndex: number,
  matches: (level: number, text: string) => boolean,
): { readonly index: number; readonly level: number } | undefined {
  let inFence: string | null = null
  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i]!
    const fence = FENCE_LINE_RE.exec(line.trimStart())
    if (fence !== null) {
      const marker = fence[1]![0]!
      if (inFence === null) inFence = marker
      else if (inFence === marker) inFence = null
      continue
    }
    if (inFence !== null) continue
    const match = HEADING_LINE_RE.exec(line)
    if (match !== null) {
      const level = match[1]!.length
      if (matches(level, match[2]!)) return { index: i, level }
    }
  }
  return undefined
}

function replaceMarkdownSection(existing: string, sectionHeading: string, replacement: string): string {
  const targetNorm = normalizeHeadingText(sectionHeading)
  const replacementLines = replacement.split('\n')
  const firstReplacementHeading = HEADING_LINE_RE.exec(replacementLines[0] ?? '')
  const replacementStartsWithTarget = firstReplacementHeading !== null
    && normalizeHeadingText(firstReplacementHeading[2]!) === targetNorm

  const lines = existing === '' ? [] : existing.split('\n')
  const startHeading = findNextHeadingLine(lines, 0, (_level, text) => normalizeHeadingText(text) === targetNorm)

  if (startHeading !== undefined) {
    const startIdx = startHeading.index
    const nextHeading = findNextHeadingLine(lines, startIdx + 1, level => level <= startHeading.level)
    const endIdx = nextHeading?.index ?? lines.length
    const before = replacementStartsWithTarget ? lines.slice(0, startIdx) : lines.slice(0, startIdx + 1)
    const after = lines.slice(endIdx)
    const middle = replacement === '' ? [] : [replacement]
    const headPart = [...before, ...middle].join('\n')
    if (after.length === 0) return headPart
    return `${headPart.trimEnd()}\n\n${after.join('\n')}`
  }

  const trimmedHeading = sectionHeading.trim()
  const headingLine = /^#{1,6}\s+/u.test(trimmedHeading) ? trimmedHeading : `## ${trimmedHeading}`
  const sectionBlock = replacementStartsWithTarget
    ? replacement
    : replacement === ''
      ? headingLine
      : `${headingLine}\n${replacement}`
  return existing.trimEnd() === '' ? sectionBlock : `${existing.trimEnd()}\n\n${sectionBlock}`
}

/**
 * What one reader's single-page read adds: their access when they may not write, whether they may change who has
 * access, and the newest run of agent revisions with the text it replaced.
 */
function viewerFields(ports: KnowledgePorts, page: Page, actor: WorkspaceActor): Record<string, JsonValue> {
  const may = (action: 'read' | 'write' | 'comment' | 'share', revisionId?: string): boolean => {
    try {
      ports.space.assertPageAction(page.id, spaceActorId(ports, actor), action, revisionId)
      return true
    } catch (error) {
      if (error instanceof SpaceStateError) return false
      throw error
    }
  }
  const access = may('write') ? undefined : may('comment') ? 'comment' : 'view'
  const share = may('share')
  const isAgent = (id: string | null | undefined): boolean =>
    id !== null && id !== undefined && ((typeof ports.space.getAgent === 'function' && ports.space.getAgent(id) !== undefined) || ports.residents?.get(id) !== undefined)
  const revisions = ports.space.listRevisions(page.id).toSorted((a, b) => b.sequence - a.sequence)
  const head = revisions.find(revision => revision.id === page.headRevisionId)
  const author = head?.authorPrincipalId
  const before = head === undefined || !isAgent(author)
    ? undefined
    : revisions.find(revision => revision.sequence < head.sequence && revision.authorPrincipalId !== author)
  return {
    ...access === undefined ? {} : { access },
    ...share ? { mayShare: true } : {},
    // A reader whose grant is pinned to one revision does not get the text of an earlier one.
    ...head === undefined || before === undefined || author === null || author === undefined || !may('read', before.id) ? {} : {
      agentChange: { by: author, revisionId: head.id, at: Date.parse(head.createdAt), before: before.text ?? '' },
    },
  }
}

function adapter(ports: KnowledgePorts): KindAdapter {
  return {
    descriptor: {
      summary: 'Workspace document, folder, or structured database.',
      searchableFields: ['title', 'body', 'status', 'project'],
      summarize: summarizeDoc,
      resolveRef(query: string, actor: WorkspaceActor): EntityRefResolution {
        const raw = query.trim()
        if (raw === '') return { status: 'none' }
        const parsedUri = parseEntityUri(raw)
        const stripped = parsedUri !== undefined && (parsedUri.kind === DOC_KIND || parsedUri.kind === 'db')
          ? parsedUri.id
          : raw
        const direct = ports.space.getPage(stripped)
        if (direct !== undefined && direct.spaceId === actor.spaceId && isUserDoc(ports, direct) && canRead(ports, direct.id, actor)) {
          return { status: 'exact', id: EntityId(direct.id), summary: summarizePageQuick(ports, direct) }
        }
        const lower = stripped.toLowerCase()
        const docs = readable(ports, actor).map(row => row.page)
        const exactTitle = docs.filter(page => page.title.trim().toLowerCase() === lower)
        if (exactTitle.length === 1 && exactTitle[0] !== undefined) {
          return { status: 'exact', id: EntityId(exactTitle[0].id), summary: summarizePageQuick(ports, exactTitle[0]) }
        }
        if (exactTitle.length > 1) {
          return {
            status: 'ambiguous',
            candidates: exactTitle.slice(0, 8).map(page => ({ id: EntityId(page.id), summary: summarizePageQuick(ports, page) })),
          }
        }
        const partial = docs.filter(page => page.title.toLowerCase().includes(lower))
        if (partial.length === 1 && partial[0] !== undefined) {
          return { status: 'exact', id: EntityId(partial[0].id), summary: summarizePageQuick(ports, partial[0]) }
        }
        if (partial.length > 1) {
          return {
            status: 'ambiguous',
            candidates: partial.slice(0, 8).map(page => ({ id: EntityId(page.id), summary: summarizePageQuick(ports, page) })),
          }
        }
        return { status: 'none' }
      },
    },
    list(filter: EntityFilter, actor: WorkspaceActor): EntityPage {
      const refs = referencesOf(ports, actor)
      const rows = readable(ports, actor).toSorted((a, b) => a.page.id.localeCompare(b.page.id))
      const after = filter.cursor
      const rest = after === undefined ? rows : rows.filter(row => row.page.id > after)
      const page = rest.slice(0, filter.limit ?? rest.length)
      const last = page.at(-1)
      const spaceIndex = buildDocSpaceIndex(ports, actor.spaceId)
      return {
        items: page.map(row => entity(ports, row.page, row.order, refs, false, spaceIndex)),
        nextCursor: last !== undefined && page.length < rest.length ? last.page.id : null,
      }
    },
    get(id: EntityId, actor: WorkspaceActor): WorkspaceEntity | undefined {
      const page = ports.space.getPage(id)
      if (page === undefined || page.spaceId !== actor.spaceId || !isUserDoc(ports, page) || !canRead(ports, page.id, actor)) return undefined
      const order = readable(ports, actor).find(row => row.page.id === id)?.order ?? 0
      return {
        ...entity(ports, page, order, referencesOf(ports, actor, page.id), true),
        ...viewerFields(ports, page, actor),
      }
    },
  }
}

/** Doc pages below `rootId` in the given lifecycle, parents before children. */
function subtreeOf(ports: KnowledgePorts, spaceId: string, rootId: string, lifecycle: 'active' | 'trashed'): Page[] {
  const pages = ports.space.listPages(spaceId).filter(page => isUserDoc(ports, page))
  const out: Page[] = []
  const queue = [rootId]
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const page of pages) if (page.parentId === current && page.lifecycle === lifecycle) { out.push(page); queue.push(page.id) }
  }
  return out
}

function putPatch(ports: KnowledgePorts, id: string): EntityPatch {
  return { kind: DOC_KIND, id: EntityId(id), rev: currentDocRev(ports, ports.space.getPage(id)!), op: 'put' }
}

function ownDoc(ports: KnowledgePorts, id: string, actor: WorkspaceActor): Page {
  const page = ports.space.getPage(id)
  if (page === undefined || page.spaceId !== actor.spaceId || !isUserDoc(ports, page)) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
  return page
}

const actionsOf = (role: 'view' | 'edit') => role === 'edit' ? ['read', 'comment', 'write'] as const : ['read', 'comment'] as const
const granteeOf = (grant: { granteePrincipalId: string; agentId: string }): string => grant.granteePrincipalId === '' ? grant.agentId : grant.granteePrincipalId

function resolveGranteePrincipalId(ports: KnowledgePorts, who: string, spaceId: string): string {
  if (typeof ports.space.getPrincipal === 'function' && ports.space.getPrincipal(who) !== undefined) return who
  const agents = typeof ports.space.listAgents === 'function' ? ports.space.listAgents(spaceId) : []
  const directAgent = agents.find(agent => agent.id === who)
  if (directAgent !== undefined) return directAgent.id
  const resident = ports.residents?.get(who)
  if (resident !== undefined && resident.charter.personaPage.spaceId === spaceId) {
    const personaPageId = resident.charter.personaPage.pageId
    const byPage = typeof personaPageId === 'string' && personaPageId !== ''
      ? agents.find(agent => agent.pageId === personaPageId)
      : undefined
    if (byPage !== undefined) return byPage.id
    return typeof resident.id === 'string' && resident.id !== '' ? resident.id : who
  }
  const byPage = agents.find(agent => agent.pageId === who)
  return byPage !== undefined ? byPage.id : who
}

function resolveShareWho(ports: KnowledgePorts, principalId: string, spaceId: string): string {
  if (ports.residents === undefined || typeof ports.space.getAgent !== 'function') return principalId
  if (ports.residents.get(principalId) !== undefined) return principalId
  const agent = ports.space.getAgent(principalId)
  if (agent === undefined || agent.spaceId !== spaceId) return principalId
  const resident = ports.residents.list?.().find(item =>
    item.charter.personaPage.spaceId === spaceId && item.charter.personaPage.pageId === agent.pageId)
  return resident === undefined ? principalId : resident.id
}

/**
 * Register the `doc` kind and its actions: `createDoc`, `renameDoc`, `moveDoc`, `deleteDoc`, `restoreDoc`, `setDocIcon`,
 * `toggleDocFav`, `shareDoc`, `unshareDoc`, `setDocAccess`, `purgeDoc`, `writeDoc`, and `setDocMeta`.
 * @param workspace - the domain to register with.
 * @param ports - Host services.
 * @returns one disposer that removes every registration.
 */
export function registerDocs(workspace: WorkspaceDomainService, ports: KnowledgePorts): () => void {
  const sk = workspace.schemaKit
  const { dbViewField, dbPropertyField, dbInitialRowField } = buildDbSchemaFields(sk)
  const docIdField = sk.entityRef(DOC_KIND, { aliases: ['docId', 'pageId'], description: 'Document id or orsus://doc/<id> URI.' })
  const docLockKey = (input: { readonly id: string }, actor: WorkspaceActor): readonly string[] => [
    docSpaceLockKey(actor.spaceId),
    `doc:${actor.spaceId}:${input.id}`,
  ]

  const idFields = { id: docIdField }
  const idInput = sk.object(idFields, { description: 'Identify a document by id.' })
  type IdInput = InferObject<typeof idFields>

  const deleteFields = {
    id: docIdField,
    force: sk.optional(sk.boolean({ description: 'Force deletion when bindings exist.' })),
  }
  const deleteInput = sk.object(deleteFields, { description: 'Trash a document and its subtree.' })
  type DeleteInput = InferObject<typeof deleteFields>

  const toggleFavFields = {
    id: docIdField,
    fav: sk.optional(sk.boolean({ aliases: ['favorite'], description: 'Explicit favorite state (toggles when omitted).' })),
  }
  const toggleFavInput = sk.object(toggleFavFields, { description: 'Toggle or set a document favorite state.' })
  type ToggleFavInput = InferObject<typeof toggleFavFields>

  const setDocMetaFields = {
    id: docIdField,
    status: sk.optional(sk.nullable(sk.enum(DOC_STATUSES, { description: 'Document lifecycle status.' }))),
    project: sk.optional(sk.nullable(sk.entityRef('project', { aliases: ['projectId'], description: 'Linked project id or name.' }))),
    owner: sk.optional(sk.nullable(sk.entityRef('person', { aliases: ['ownerId'], description: 'Owner member id.' }))),
    goal: sk.optional(sk.nullable(sk.entityRef('goal', { aliases: ['goalId'], description: 'Linked goal id.' }))),
    agent: sk.optional(sk.nullable(sk.entityRef('agent', { aliases: ['agentId'], description: 'Assigned agent id.' }))),
    cover: sk.optional(sk.nullable(sk.string({ min: 1, description: 'Cover identifier.' }))),
    fav: sk.optional(sk.boolean({ aliases: ['favorite'], description: 'Favorite flag.' })),
  }
  /** Id of the project or goal a page is linked to; a name or key resolves to it. */
  const linkedId = (kind: 'project' | 'goal', value: string | null, actor: WorkspaceActor): string | undefined => {
    if (value === null) return undefined
    const id = ports.linkedEntity?.(kind, value, actor)
    if (id === null) throw new WorkspaceActionInvalid({ key: `${kind}.not-found` })
    return id ?? value
  }
  const setDocMetaInput = sk.object(setDocMetaFields, { description: 'Set or clear document metadata fields.' })
  type SetDocMetaInput = InferObject<typeof setDocMetaFields>

  const restoreRevisionFields = {
    id: docIdField,
    revisionId: sk.string({ min: 1, description: 'Revision id to restore.' }),
  }
  const restoreRevisionInput = sk.object(restoreRevisionFields, { description: 'Restore a previous document revision.' })
  type RestoreRevisionInput = InferObject<typeof restoreRevisionFields>

  const nameRevisionFields = {
    id: docIdField,
    revisionId: sk.string({ min: 1, description: 'Revision id to name.' }),
    name: sk.nullable(sk.string({ trim: true, min: 1, max: 90, description: 'Name of the version; null removes it.' })),
  }
  const nameRevisionInput = sk.object(nameRevisionFields, { description: 'Name a document revision.' })
  type NameRevisionInput = InferObject<typeof nameRevisionFields>

  const createFields = {
    title: sk.string({ trim: true, min: 1, max: 300, aliases: ['name'], description: 'Document title.' }),
    parent: sk.optional(sk.nullable(sk.entityRef(DOC_KIND, { aliases: ['parentId', 'folderId'], description: 'Optional parent folder or database doc id.' }))),
    kind: sk.optional(sk.enum(['page', 'db', 'folder'] as const, {
      aliases: ['type'],
      valueAliases: { doc: 'page', document: 'page', database: 'db', table: 'db' },
      description: 'Document kind: page, db, or folder.',
    })),
    text: sk.optional(sk.prose({ max: 2_000_000, description: 'Optional initial Markdown body.' })),
    views: sk.optional(sk.array(dbViewField, { min: 1, description: 'Optional initial views when kind is db.' })),
    schema: sk.optional(sk.array(dbPropertyField, { min: 1, description: 'Optional initial schema columns when kind is db.' })),
    rows: sk.optional(sk.array(dbInitialRowField, { description: 'Optional initial rows when kind is db.' })),
    space: sk.optional(sk.string({ description: 'Ignored; Space is derived from the actor.' })),
    requestId: sk.optional(sk.string({ min: 1, description: 'Optional idempotency request id.' })),
  }
  const createInput = sk.object(createFields, { description: 'Create a doc page, folder, or database (optionally with initial text or DB payload).' })
  type CreateInput = InferObject<typeof createFields>

  const renameFields = {
    id: docIdField,
    title: sk.string({ trim: true, min: 1, max: 300, aliases: ['name'], description: 'New document title.' }),
  }
  const renameInput = sk.object(renameFields, { description: 'Rename a document.' })
  type RenameInput = InferObject<typeof renameFields>

  const moveFields = {
    id: docIdField,
    parent: sk.nullable(sk.entityRef(DOC_KIND, { aliases: ['parentId', 'folderId'], description: 'Destination parent doc id, or null for root.' })),
  }
  const moveInput = sk.object(moveFields, { description: 'Move a document under another parent or to the root.' })
  type MoveInput = InferObject<typeof moveFields>

  const iconFields = {
    id: docIdField,
    icon: sk.nullable(sk.string({ min: 1, max: 250_000, description: 'Icon token or null to clear.' })),
  }
  const iconInput = sk.object(iconFields, { description: 'Set or clear a document icon.' })
  type IconInput = InferObject<typeof iconFields>

  const shareFields = {
    doc: sk.entityRef(DOC_KIND, { aliases: ['id', 'docId', 'pageId'], description: 'Document id to share.' }),
    who: sk.string({ min: 1, aliases: ['principalId', 'memberId', 'userId'], description: 'Recipient principal or resident id.' }),
    role: sk.enum(['view', 'edit'] as const, { description: 'Access level: view or edit.' }),
  }
  const shareInput = sk.object(shareFields, { description: 'Grant view or edit access to a document.' })
  type ShareInput = InferObject<typeof shareFields>

  const unshareFields = {
    doc: sk.entityRef(DOC_KIND, { aliases: ['id', 'docId', 'pageId'], description: 'Document id to unshare.' }),
    who: sk.string({ min: 1, aliases: ['principalId', 'memberId', 'userId'], description: 'Principal or resident id to revoke.' }),
  }
  const unshareInput = sk.object(unshareFields, { description: 'Revoke a principal share on a document.' })
  type UnshareInput = InferObject<typeof unshareFields>

  const accessFields = {
    doc: sk.entityRef(DOC_KIND, { aliases: ['id', 'docId', 'pageId'], description: 'Document id whose access changes.' }),
    restricted: sk.boolean({ description: 'true: only its share list and the Space owners read it and the pages below it. false: it follows its parent page and the Space.' }),
    shares: sk.optional(sk.array(sk.struct({
      who: sk.string({ min: 1, description: 'Recipient principal or resident id.' }),
      role: sk.optional(sk.enum(['view', 'edit'] as const, { description: 'Access level; omit to remove the entry.' })),
    }), { description: 'Share list entries to set back when restricted is false.' })),
  }
  const accessInput = sk.object(accessFields, { description: 'Choose whether a document keeps its own access list.' })
  type AccessInput = InferObject<typeof accessFields>

  const sourceFields = {
    id: docIdField,
    items: sk.array(sk.struct({
      sourceUrl: sk.string({ trim: true, min: 1, max: 8192, description: 'Stable HTTP(S) URL of this individual source item.' }),
      text: sk.string({ trim: true, min: 1, max: 8000, description: 'Plain text title or concise summary.' }),
    }), {
      min: 1, max: 100,
      description: 'Entries in display order. Each needs sourceUrl and text.',
      example: [{ sourceUrl: 'https://example.com/article', text: 'Article title' }],
    }),
  }
  const sourceInput = sk.object(sourceFields, { description: 'Append only new source links to an existing page, retaining its current contents.' })
  type SourceInput = InferObject<typeof sourceFields>

  const writeFields = {
    id: docIdField,
    text: sk.prose({ max: 2_000_000, description: 'Markdown body content to write, append, or place under a section heading.' }),
    mode: sk.optional(sk.enum(['replace', 'append', 'replace-section'] as const, {
      valueAliases: { overwrite: 'replace', section: 'replace-section', replace_section: 'replace-section' },
      description: 'Write mode: replace (default), append, or replace-section.',
    })),
    sectionHeading: sk.optional(sk.string({ trim: true, min: 1, aliases: ['heading', 'section'], description: 'Target Markdown heading when mode is replace-section.' })),
    expectedHeadId: sk.optional(sk.string({ min: 1, description: 'Optional optimistic concurrency head revision id.' })),
  }
  const writeInput = sk.object(writeFields, {
    description: 'Write, append to, or replace a Markdown section of a document.',
    refine: data => data['mode'] === 'replace-section' && data['sectionHeading'] === undefined
      ? "Field 'sectionHeading' is required when mode is 'replace-section'."
      : undefined,
  })
  type WriteInput = InferObject<typeof writeFields>

  const target = (page: Page) => ({ kind: DOC_KIND, id: EntityId(page.id), label: page.title })
  const putAll = (ids: readonly string[]): ApplyOutcome<null> => ({ value: null, patches: ids.map(id => putPatch(ports, id)) })
  /** Patches of a page and the pages below it after the people who may read them changed. */
  const putAccess = (root: Page): ApplyOutcome<null> => ({
    value: null,
    patches: [root.id, ...subtreeOf(ports, root.spaceId, root.id, root.lifecycle === 'trashed' ? 'trashed' : 'active').map(page => page.id)]
      .map(id => ({ ...putPatch(ports, id), access: true as const })),
  })
  /** Store a grant; a Space policy that asks for a confirmation gets it here, because the action was already decided. */
  const grantAccess = async (pageId: string, granteePrincipalId: string, actions: Parameters<KnowledgePorts['space']['share']>[0]['actions'], actor: WorkspaceActor): Promise<void> => {
    const request = { pageId, granteePrincipalId, actions, expiresAt: null, actorId: spaceActorId(ports, actor) }
    const preview = await guard(() => ports.space.share({ ...request, previewId: null }))
    if (preview !== null) await guard(() => ports.space.share({ ...request, previewId: preview }))
  }
  const updateDocPageWithSync = async (
    actor: WorkspaceActor,
    id: string,
    pagePatch: Parameters<KnowledgePorts['space']['updatePage']>[1],
    rowPatch: Extract<DbRowSyncAction, { readonly kind: 'patch' }>,
  ): Promise<ApplyOutcome<null>> => {
    const preResolvedLinks = captureProjectedLinksForPages(ports, actor.spaceId, [id])
    // Persist captured legacy v1 bindings before updatePage emits space/changed or domain.watch callbacks.
    const rollbackProjected = await persistProjectedLinksForPages(ports, actor.spaceId, preResolvedLinks)
    try {
      await guard(() => ports.space.updatePage(id, pagePatch))
    } catch (error) {
      try {
        await rollbackProjected()
      } catch (_rollbackError) {
        // Best-effort rollback restores prior doc_db rows when updatePage fails.
      }
      throw error
    }
    const dbPatches = await syncDatabaseRowsForPages(
      ports, actor.spaceId, [id], rowPatch, undefined, undefined, preResolvedLinks,
    )
    return { value: null, patches: mergeDocPatches(putAll([id]).patches, dbPatches) }
  }
  const disposers = [
    workspace.registerKind(DOC_KIND, adapter(ports)),
    workspace.registerAction('createDoc', {
      authority: 'routine',
      aliases: ['newDoc', 'addDoc', 'createPage'],
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Create a doc page, folder, or structured database (with optional initial text or DB rows/schema/views).',
      lockKeys: (_input, actor) => [docSpaceLockKey(actor.spaceId)],
      input: createInput,
      plan(input, actor) {
        if (input.parent != null) {
          ownDoc(ports, input.parent, actor)
          requireAction(ports, input.parent, actor, 'write')
        }
        // Normalize legacy `folder` requests to editable `page` documents (Everything-is-a-Page).
        const kind: 'page' | 'db' = input.kind === 'db' ? 'db' : 'page'
        const requestId = input.requestId ?? randomUUID()
        const existingReplayId = input.requestId !== undefined && typeof ports.space.findPageIdByCreationRequest === 'function'
          ? ports.space.findPageIdByCreationRequest(actor.spaceId, spaceActorId(ports, actor), input.requestId)
          : undefined
        let wasReplay = existingReplayId !== undefined
        if (kind === 'db' && input.rows !== undefined && !wasReplay) {
          assertUniqueRowIds([], input.rows.flatMap(row => row.id === undefined ? [] : [{ id: row.id }]))
          const seenPages = new Set<string>()
          for (const row of input.rows) {
            if (row.rowPageId === undefined) continue
            if (seenPages.has(row.rowPageId)) {
              throw new WorkspaceActionInvalid({ key: 'doc.db-row-page-in-use', params: { pageId: row.rowPageId } })
            }
            seenPages.add(row.rowPageId)
            assertRowPageAssignable(ports, actor.spaceId, requestId, { id: row.id ?? '', rowPageId: row.rowPageId })
          }
        }
        const initialText = input.text ?? ''
        return {
          target: { kind: DOC_KIND, id: EntityId(requestId), label: input.title },
          text: { key: 'doc.created', params: { title: input.title } },
          async apply() {
            const effectiveActorId = spaceActorId(ports, actor)
            if (!wasReplay && input.requestId !== undefined && typeof ports.space.findPageIdByCreationRequest === 'function') {
              wasReplay = ports.space.findPageIdByCreationRequest(actor.spaceId, effectiveActorId, input.requestId) !== undefined
            }
            const parentPage = input.parent !== null && input.parent !== undefined ? ports.space.getPage(input.parent) : undefined
            const isParentDb = parentPage !== undefined
              && parentPage.spaceId === actor.spaceId
              && parentPage.organizationRole === 'database'
              && parentPage.lifecycle !== 'purged'
            const createPayload = {
              spaceId: actor.spaceId, title: input.title, parentId: input.parent ?? null, actorId: effectiveActorId,
              authorPrincipalId: actor.id, requestId,
              kind: kind === 'page' ? 'content' as const : 'organization' as const, bodyKind: 'prose' as const,
              mediaType: 'text/markdown', text: initialText,
              ...kind === 'page' ? {} : { organizationRole: 'database' as const },
              ...kind === 'db' ? { databaseDefinition: { requestId, properties: [{ name: 'Name', type: 'text' as const }], viewName: 'Table' } } : {},
            }
            if (wasReplay) {
              // On idempotent replay, skip DB initialization, reference re-indexing, row append, patches, and fresh undo.
              const replayed = await guard(() => ports.space.createPage(createPayload))
              return { value: { id: replayed.page.id }, patches: [] }
            }
            const runCreate = async (): Promise<ApplyOutcome<{ id: string }>> => {
              const created = await guard(() => ports.space.createPage(createPayload))
              try {
                if (
                  kind === 'db'
                  && (input.schema !== undefined || input.views !== undefined || input.rows !== undefined)
                  && ports.domain.table('doc_db').get(created.page.id) === undefined
                ) {
                  await initializeDocDb(ports, created.page, actor, {
                    views: input.views,
                    schema: input.schema,
                    rows: input.rows,
                  })
                }
                if (initialText !== '') {
                  if (typeof ports.space.writeReferences === 'function') {
                    const docTargets = docReferencesFromText(ports, actor.spaceId, created.page.id, initialText)
                    if (docTargets.length > 0) {
                      await guard(() => ports.space.writeReferences({
                        fromPageId: created.page.id,
                        fromSpaceId: actor.spaceId,
                        actorId: effectiveActorId,
                        kind: 'cite',
                        mode: 'replace',
                        references: docTargets.map(toPageId => ({ toPageId, toSpaceId: actor.spaceId, pin: 'head', anchor: null })),
                      }))
                    }
                  }
                  await workspace.indexEntityRefs(actor.spaceId, { kind: DOC_KIND, id: created.page.id, title: created.page.title }, [initialText])
                }
                const patches: EntityPatch[] = [putPatch(ports, created.page.id)]
                if (isParentDb) {
                  const linkedPatch = await appendLinkedDbRow(ports, parentPage, created.page, actor)
                  patches.push(linkedPatch)
                }
                return { value: { id: created.page.id }, patches }
              } catch (error) {
                if (isParentDb) {
                  try {
                    await ports.space.deletePage(created.page.id)
                  } catch (_rollbackError) {
                    // Best-effort cleanup removes a newly created DB child page if row linking aborts.
                  }
                }
                throw error
              }
            }
            return isParentDb
              ? withInFlightDbChildGuard(ports, actor.spaceId, parentPage.id, runCreate)
              : runCreate()
          },
          inverse: outcome => wasReplay ? undefined : ({ action: 'deleteDoc', input: { id: outcome.value.id } }),
        }
      },
    } satisfies ActionDefinition<CreateInput, { id: string }>),
    workspace.registerAction('renameDoc', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Rename a document.',
      lockKeys: docLockKey,
      input: renameInput,
      plan(input, actor) {
        const before = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        return {
          target: target(before),
          text: { key: 'doc.renamed', params: { from: before.title, to: input.title } },
          apply: () => updateDocPageWithSync(actor, input.id, { title: input.title }, { kind: 'patch', title: input.title }),
          inverse: () => ({ action: 'renameDoc', input: { id: input.id, title: before.title } }),
        }
      },
    } satisfies ActionDefinition<RenameInput, null>),
    workspace.registerAction('moveDoc', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Move a document to a new parent folder or root.',
      lockKeys: docLockKey,
      input: moveInput,
      plan(input, actor) {
        const before = ownDoc(ports, input.id, actor)
        if (input.parent !== null) {
          ownDoc(ports, input.parent, actor)
          requireAction(ports, input.parent, actor, 'write')
        }
        return {
          target: target(before),
          text: { key: 'doc.moved', params: { title: before.title } },
          async apply() {
            const from = restrictedAncestorOf(ports, before)
            await guard(() => ports.space.movePage(input.id, input.parent, null, spaceActorId(ports, actor)))
            // Below another restricted page, or out of one, other people read the page.
            return restrictedAncestorOf(ports, ports.space.getPage(input.id)!) === from ? putAll([input.id]) : putAccess(before)
          },
          inverse: () => ({ action: 'moveDoc', input: { id: input.id, parent: before.parentId } }),
        }
      },
    } satisfies ActionDefinition<MoveInput, null>),
    workspace.registerAction('setDocIcon', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Set or clear a document icon.',
      lockKeys: docLockKey,
      input: iconInput,
      plan(input, actor) {
        const before = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        return {
          target: target(before),
          text: { key: 'doc.icon-changed', params: { title: before.title } },
          apply: () => updateDocPageWithSync(actor, input.id, { icon: input.icon }, { kind: 'patch', icon: input.icon }),
          inverse: () => ({ action: 'setDocIcon', input: { id: input.id, icon: before.icon } }),
        }
      },
    } satisfies ActionDefinition<IconInput, null>),
    workspace.registerAction('deleteDoc', {
      authority: 'routine',
      aliases: ['archiveDoc', 'trashDoc', 'removeDoc'],
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Move a document and its subtree to the trash.',
      lockKeys: docLockKey,
      input: deleteInput,
      plan(input, actor) {
        const root = ownDoc(ports, input.id, actor)
        if (root.lifecycle !== 'active') throw new WorkspaceActionInvalid({ key: 'doc.already-trashed' })
        requireAction(ports, input.id, actor, 'write')
        return {
          target: target(root),
          text: { key: 'doc.deleted', params: { title: root.title } },
          async apply() {
            const liveRoot = ports.space.getPage(root.id)
            if (liveRoot === undefined || liveRoot.spaceId !== actor.spaceId || liveRoot.lifecycle !== 'active') {
              throw new WorkspaceActionInvalid({ key: 'doc.already-trashed' })
            }
            const ids = [root.id, ...subtreeOf(ports, actor.spaceId, root.id, 'active').map(page => page.id)]
            const preResolvedLinks = captureProjectedLinksForPages(ports, actor.spaceId, ids)
            const priorPageSnapshots = new Map<string, PageLifecycleSnapshot>()
            const priorTrash = new Map<string, DocTrashRow | undefined>()
            for (const id of ids) {
              const priorPage = ports.space.getPage(id)
              if (priorPage !== undefined) priorPageSnapshots.set(id, capturePageLifecycleSnapshot(priorPage))
              const existingTrash = ports.domain.table('doc_trash').get(id)
              priorTrash.set(id, existingTrash === undefined ? undefined : structuredClone(existingTrash))
            }
            // Persist captured legacy v1 bindings before trashPages emits space/changed or domain.watch callbacks.
            const reconcileGuard = ports.beginDeleteRollbackGuard?.(actor.spaceId)
            let rollbackProjected: () => Promise<void> = async () => {}
            try {
              rollbackProjected = await persistProjectedLinksForPages(ports, actor.spaceId, preResolvedLinks)
              await guard(() => ports.space.trashPages(ids))
            } catch (error) {
              try {
                await rollbackProjected()
              } catch (_rollbackError) {
                // Best-effort rollback restores prior doc_db rows when projection persist or trashPages fails.
              }
              reconcileGuard?.rollback()
              throw error
            }
            let trashWritten = false
            try {
              await ports.domain.transaction((tx) => {
                for (const id of ids) {
                  const existingTrash = ports.domain.table('doc_trash').get(id)
                  tx.table('doc_trash').put(id, existingTrash?.detachedRow !== undefined
                    ? { ...existingTrash, pageId: id, spaceId: actor.spaceId, with: root.id, by: actor.id }
                    : { pageId: id, spaceId: actor.spaceId, with: root.id, by: actor.id })
                }
              })
              trashWritten = true
              const dbPatches = await syncDatabaseRowsForPages(
                ports, actor.spaceId, ids, { kind: 'touch' }, undefined, undefined, preResolvedLinks,
              )
              reconcileGuard?.commit()
              return { value: null, patches: mergeDocPatches(putAll(ids).patches, dbPatches) }
            } catch (error) {
              if (trashWritten) {
                try {
                  await ports.domain.transaction((tx) => {
                    for (const [id, snap] of priorTrash) {
                      if (snap !== undefined) tx.table('doc_trash').put(id, snap)
                      else tx.table('doc_trash').delete(id)
                    }
                  })
                } catch (_rollbackError) {
                  // Best-effort rollback restores doc_trash after a failed subtree delete.
                }
              }
              for (const id of [...ids].reverse()) {
                const snap = priorPageSnapshots.get(id)
                if (snap === undefined) continue
                try {
                  await ports.space.restorePageSnapshot(id, snap)
                } catch (_rollbackError) {
                  // Best-effort rollback restores exact prior page state and updatedAt.
                }
              }
              try {
                await rollbackProjected()
              } catch (_rollbackError) {
                // Best-effort rollback restores prior doc_db rows after a failed subtree delete.
              }
              reconcileGuard?.rollback()
              throw error
            }
          },
          inverse: () => ({ action: 'restoreDoc', input: { id: root.id } }),
        }
      },
    } satisfies ActionDefinition<DeleteInput, null>),
    workspace.registerAction('restoreDoc', {
      authority: 'routine',
      aliases: ['unarchiveDoc', 'untrashDoc'],
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Restore a trashed document and its subtree.',
      lockKeys: docLockKey,
      input: idInput,
      plan(input, actor) {
        const root = trashedDocRoot(ports, input.id, actor)
        const collectRestoreScope = () => {
          const members = ports.space.listPages(actor.spaceId).filter(page => isUserDoc(ports, page) && page.lifecycle === 'trashed'
            && page.id !== root.id && ports.domain.table('doc_trash').get(page.id)?.with === root.id).map(page => page.id)
          // A page is restored below its old parent only when that parent is active again, so parents go first.
          const depth = (id: string): number => {
            const seen = new Set<string>()
            for (let at = ports.space.getPage(id); at !== undefined && at.id !== root.id && !seen.has(at.id);) {
              seen.add(at.id)
              const above = at.previousParentId ?? at.parentId
              at = above === null ? undefined : ports.space.getPage(above)
            }
            return seen.size
          }
          const ids = [root.id, ...members.toSorted((a, b) => depth(a) - depth(b))]
          const detachedRows = new Map<string, NonNullable<DocTrashRow['detachedRow']>>()
          for (const id of ids) {
            const detached = ports.domain.table('doc_trash').get(id)?.detachedRow
            if (detached !== undefined) detachedRows.set(id, detached)
          }
          return { ids, detachedRows }
        }
        const assertNoDetachedIdCollision = (detachedRows: ReadonlyMap<string, NonNullable<DocTrashRow['detachedRow']>>) => {
          for (const [id, detached] of detachedRows) {
            if (!isLiveDbDoc(ports, actor.spaceId, detached.dbPageId)) {
              throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
            }
            const storedDb = ports.domain.table('doc_db').get(detached.dbPageId)
            if (storedDb?.rows.some(row => row.id === detached.row.id)) {
              throw new WorkspaceActionInvalid({ key: 'doc.db-row-exists', params: { rowId: detached.row.id } })
            }
            for (const [, otherDb] of ports.domain.table('doc_db').entries()) {
              if (otherDb.spaceId !== actor.spaceId || !isLiveDbDoc(ports, actor.spaceId, otherDb.pageId)) continue
              if (otherDb.rows.some(row => row.rowPageId === id)) {
                throw new WorkspaceActionInvalid({ key: 'doc.db-row-page-in-use', params: { pageId: id } })
              }
            }
          }
        }
        const initialScope = collectRestoreScope()
        assertNoDetachedIdCollision(initialScope.detachedRows)
        return {
          target: target(root),
          text: { key: 'doc.restored', params: { title: root.title } },
          async apply() {
            const { ids, detachedRows } = collectRestoreScope()
            assertNoDetachedIdCollision(detachedRows)
            const priorSnapshots = new Map<string, {
              readonly lifecycle: Page['lifecycle']
              readonly parentId: Page['parentId']
              readonly previousParentId: Page['previousParentId']
              readonly trashedAt: Page['trashedAt']
              readonly updatedAt: Page['updatedAt']
            }>()
            for (const id of ids) {
              const priorPage = ports.space.getPage(id)
              if (priorPage !== undefined) {
                priorSnapshots.set(id, {
                  lifecycle: priorPage.lifecycle,
                  parentId: priorPage.parentId,
                  previousParentId: priorPage.previousParentId,
                  trashedAt: priorPage.trashedAt,
                  updatedAt: priorPage.updatedAt,
                })
              }
            }
            const untrashedDone: string[] = []
            try {
              for (const id of ids) {
                await guard(() => ports.space.untrashPage(id))
                untrashedDone.push(id)
              }
              const dbPatches = await syncDatabaseRowsForPages(ports, actor.spaceId, ids, { kind: 'touch' }, detachedRows, ids)
              return { value: null, patches: mergeDocPatches(putAll(ids).patches, dbPatches) }
            } catch (error) {
              for (const id of [...untrashedDone].reverse()) {
                const snap = priorSnapshots.get(id)
                if (snap === undefined) continue
                try {
                  await ports.space.restorePageSnapshot(id, snap)
                } catch (_rollbackError) {
                  // Best-effort rollback restores the exact prior page snapshot and updatedAt.
                }
              }
              throw error
            }
          },
          inverse: () => ({ action: 'deleteDoc', input: { id: root.id } }),
        }
      },
    } satisfies ActionDefinition<IdInput, null>),
    workspace.registerAction('shareDoc', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Grant view or edit access to a document.',
      input: shareInput,
      plan(input, actor) {
        const { doc, granteePrincipalId, before } = shareSubjectOf(ports, input, actor)
        const widen = before === undefined || (before.level !== 'edit' && input.role === 'edit')
        return {
          authority: widen ? 'sensitive' : 'routine',
          target: target(doc),
          text: { key: 'doc.shared', params: { title: doc.title, who: input.who, role: input.role } },
          ask: { key: 'doc.share-ask', params: { title: doc.title, who: input.who, role: input.role } },
          async apply() {
            await grantAccess(input.doc, granteePrincipalId, actionsOf(input.role), actor)
            return putAccess(doc)
          },
          inverse: () => before === undefined
            ? { action: 'unshareDoc', input: { doc: input.doc, who: input.who } }
            : { action: 'shareDoc', input: { doc: input.doc, who: input.who, role: before.level === 'edit' ? 'edit' : 'view' } },
        }
      },
    } satisfies ActionDefinition<ShareInput, null>),
    workspace.registerAction('unshareDoc', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Revoke a principal share on a document.',
      input: unshareInput,
      plan(input, actor) {
        const { doc, before } = shareSubjectOf(ports, input, actor)
        if (before === undefined) throw new WorkspaceActionInvalid({ key: 'doc.not-shared' })
        const revokeId = granteeOf(before)
        return {
          target: target(doc),
          text: { key: 'doc.unshared', params: { title: doc.title, who: input.who } },
          async apply() {
            await guard(() => ports.space.revoke(input.doc, revokeId))
            return putAccess(doc)
          },
          inverse: () => ({ action: 'shareDoc', input: { doc: input.doc, who: input.who, role: before.level === 'edit' ? 'edit' : 'view' } }),
        }
      },
    } satisfies ActionDefinition<UnshareInput, null>),
    workspace.registerAction('setDocAccess', {
      authority: 'sensitive',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Restrict a document to its share list, or let it follow its parent page and the Space again.',
      input: accessInput,
      plan(input, actor) {
        const doc = ownDoc(ports, input.doc, actor)
        requireAction(ports, input.doc, actor, 'share')
        const before = isRestricted(ports, doc)
        const above = restrictedAncestorOf(ports, doc)
        if (!input.restricted && !before && above !== undefined) {
          // The parent's title goes only to a caller who may read the parent.
          throw new WorkspaceActionInvalid({
            key: 'doc.parent-restricted',
            ...canRead(ports, above, actor) ? { params: { title: ports.space.getPage(above)!.title } } : {},
          })
        }
        // A restricted page is read through grants only, so whoever restricts it and its author need one first.
        const grants = new Map<string, { readonly held: readonly string[]; readonly actions: Set<Parameters<typeof grantAccess>[2][number]> }>()
        if (input.restricted && !before) {
          const self = spaceActorId(ports, actor)
          const owners = new Set(ports.space.listMembers(doc.spaceId).filter(member => member.role === 'owner').map(member => member.principalId))
          for (const [who, actions] of [[doc.createdBy, actionsOf('edit')], [self, [...actionsOf('edit'), 'share']]] as const) {
            if (who === null || who === 'owner' || owners.has(who) || ports.space.getPrincipal(who) === undefined) continue
            const held = ports.space.grantsFor(doc.id).find(grant => granteeOf(grant) === who)?.actions ?? []
            grants.set(who, { held, actions: new Set([...grants.get(who)?.actions ?? held, ...actions]) })
          }
        }
        const widened = [...grants].filter(([, grant]) => grant.actions.size > grant.held.length)
        // What undo puts back: the earlier level of a widened entry, and no entry where there was none.
        const restored = widened.map(([who, { held }]) => held.length === 0
          ? { who }
          : { who, role: held.includes('write') ? 'edit' as const : 'view' as const })
        const params = { title: doc.title }
        return {
          target: target(doc),
          text: { key: input.restricted ? 'doc.restricted' : 'doc.unrestricted', params },
          ask: { key: input.restricted ? 'doc.restrict-ask' : 'doc.unrestrict-ask', params },
          async apply() {
            for (const [who, grant] of widened) await grantAccess(doc.id, who, [...grant.actions], actor)
            // Entries are set back before the page opens, while whoever restricted it still holds the right to share it.
            for (const { who, role } of input.restricted ? [] : input.shares ?? []) {
              if (role === undefined) await guard(() => ports.space.revoke(doc.id, who))
              else await grantAccess(doc.id, who, actionsOf(role), actor)
            }
            await guard(() => ports.space.updatePage(doc.id, { aclMode: input.restricted ? 'restrict' : 'inherit' }))
            if (!input.restricted && ports.space.pageAudience(doc.id) === 'private') {
              await guard(() => ports.space.setAudience(doc.id, 'space', spaceActorId(ports, actor)))
            }
            return putAccess(doc)
          },
          inverse: () => ({
            action: 'setDocAccess',
            input: { doc: input.doc, restricted: before, ...restored.length === 0 ? {} : { shares: restored } },
          }),
        }
      },
    } satisfies ActionDefinition<AccessInput, null>),
    workspace.registerAction('appendDocSources', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Append text and source URLs to an existing page once per source. Returns added and skipped counts.',
      lockKeys: docLockKey,
      input: sourceInput,
      plan(input, actor) {
        const authorize = () => {
          const page = ownDoc(ports, input.id, actor)
          if (page.lifecycle !== 'active' || docKind(page) !== 'page') throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
          requireAction(ports, page.id, actor, 'read')
          requireAction(ports, page.id, actor, 'write')
          return page
        }
        const doc = authorize()
        return {
          target: target(doc),
          text: { key: 'doc.written', params: { title: doc.title } },
          async apply() {
            const page = authorize()
            const head = ports.space.listRevisions(page.id).find(revision => revision.id === page.headRevisionId)
            if (!head || head.text === null) throw new WorkspaceActionInvalid({ key: 'knowledge.changed' })
            const lines = newSourceLines(head.text, input.items)
            const value = { id: page.id, added: lines.length, skipped: input.items.length - lines.length }
            if (lines.length === 0) return { value: { ...value, headRevisionId: head.id }, patches: [] }
            // Adjacent ledger blocks contribute one newline. Keep existing block IDs and rich content.
            const blocks = [...head.blocks]
            const empty = blocks.length === 1 && blocks[0]?.type === 'paragraph' && blocks[0].text === ''
            const separator = head.text === '' ? '' : head.text.endsWith('\n') ? '\n' : '\n\n'
            const suffix = separator + lines.join('\n')
            const nextText = head.text + suffix
            if (nextText.length > 2_000_000) throw new WorkspaceActionInvalid({ key: 'doc.too-large' })
            if (empty) blocks[0] = { id: blocks[0]!.id, type: 'paragraph', text: suffix }
            else blocks.push({ id: randomUUID(), type: 'paragraph', text: blocks.length === 0 ? nextText : suffix.replace(/^\n/u, '') })
            const revision = await guard(() => ports.space.appendRevision(page.id, head.id, {}, {
              blocks, authorPrincipalId: actor.id, preconditions: { authorize },
            }))
            await workspace.indexEntityRefs(actor.spaceId, { kind: DOC_KIND, id: page.id, title: page.title }, [revision.text ?? ''])
            return { value: { ...value, headRevisionId: revision.id }, patches: [putPatch(ports, page.id)] }
          },
        }
      },
    } satisfies ActionDefinition<SourceInput, { id: string; headRevisionId: string; added: number; skipped: number }>),
    workspace.registerAction('writeDoc', {
      authority: 'routine',
      aliases: ['updateDoc', 'editDoc'],
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Write, append to, or replace a Markdown section of a doc.',
      lockKeys: docLockKey,
      input: writeInput,
      plan(input, actor) {
        const doc = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        const mode = input.mode ?? 'replace'
        let prior: string | null = ports.space.listRevisions(doc.id).find(revision => revision.id === doc.headRevisionId)?.text ?? null
        return {
          target: target(doc),
          text: { key: 'doc.written', params: { title: doc.title } },
          async apply() {
            const latestPage = ownDoc(ports, input.id, actor)
            const head = input.expectedHeadId ?? latestPage.headRevisionId
            const latestText = ports.space.listRevisions(latestPage.id).find(revision => revision.id === latestPage.headRevisionId)?.text ?? null
            prior = latestText
            const existing = latestText ?? ''
            let nextText: string
            if (mode === 'append') {
              nextText = existing.trimEnd() === '' ? input.text : `${existing.trimEnd()}\n\n${input.text}`
            } else if (mode === 'replace-section') {
              nextText = replaceMarkdownSection(existing, input.sectionHeading!, input.text)
            } else {
              nextText = input.text
            }
            if (nextText.length > 2_000_000) throw new WorkspaceActionInvalid({ key: 'doc.too-large' })
            const effectiveActorId = spaceActorId(ports, actor)
            const revision = await guard(() => ports.space.appendRevision(input.id, head, { text: nextText }, { authorPrincipalId: actor.id }))
            if (typeof ports.space.writeReferences === 'function') {
              const docTargets = docReferencesFromText(ports, actor.spaceId, input.id, nextText)
              await guard(() => ports.space.writeReferences({
                fromPageId: input.id,
                fromSpaceId: actor.spaceId,
                actorId: effectiveActorId,
                kind: 'cite',
                mode: 'replace',
                references: docTargets.map(toPageId => ({ toPageId, toSpaceId: actor.spaceId, pin: 'head', anchor: null })),
              }))
            }
            await workspace.indexEntityRefs(actor.spaceId, { kind: DOC_KIND, id: input.id, title: latestPage.title }, [nextText])
            await notifyMentions(ports, actor, input.id, 'page', nextText, existing)
            return { value: { id: input.id, headRevisionId: revision.id }, patches: [putPatch(ports, input.id)] }
          },
          inverse: outcome => prior === null ? undefined
            : { action: 'writeDoc', input: { id: input.id, text: prior, expectedHeadId: outcome.value.headRevisionId } },
        }
      },
    } satisfies ActionDefinition<WriteInput, { id: string; headRevisionId: string }>),
    workspace.registerAction('purgeDoc', {
      authority: 'sensitive',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Permanently delete a trashed document and its subtree.',
      lockKeys: docLockKey,
      input: idInput,
      plan(input, actor) {
        const root = trashedDocRoot(ports, input.id, actor)
        return {
          target: target(root),
          text: { key: 'doc.purged', params: { title: root.title } },
          ask: { key: 'doc.purge-ask', params: { title: root.title } },
          async apply() {
            const ids = ports.space.listPages(actor.spaceId).filter(page => isUserDoc(ports, page) && page.lifecycle === 'trashed'
              && (page.id === root.id || ports.domain.table('doc_trash').get(page.id)?.with === root.id))
              .map(page => ({ id: page.id, rev: currentDocRev(ports, page) }))
            const pageIds = ids.map(item => item.id)
            const targetSet = new Set(pageIds)
            const priorTrash = new Map<string, DocTrashRow>()
            const priorDbs = new Map<string, DocDbRow>()
            const priorMetas = new Map<string, DocMetaRow>()
            for (const id of pageIds) {
              const trash = ports.domain.table('doc_trash').get(id)
              if (trash !== undefined) priorTrash.set(id, structuredClone(trash))
              const db = ports.domain.table('doc_db').get(id)
              if (db !== undefined) priorDbs.set(id, structuredClone(db))
              const meta = ports.domain.table('doc_meta').get(id)
              if (meta !== undefined) priorMetas.set(id, structuredClone(meta))
            }
            const priorNames = new Map<string, DocRevisionNameRow>()
            for (const [id, named] of ports.domain.table('doc_revision_name').entries()) {
              if (targetSet.has(named.pageId)) priorNames.set(id, structuredClone(named))
            }
            const priorOtherDbs = new Map<string, DocDbRow>()
            for (const [dbId, db] of ports.domain.table('doc_db').entries()) {
              if (db.spaceId !== actor.spaceId || targetSet.has(dbId)) continue
              const refsTarget = db.rows.some(row => row.rowPageId !== undefined && targetSet.has(row.rowPageId))
                || (db.unlinkedPageIds?.some(id => targetSet.has(id)) ?? false)
              if (refsTarget) priorOtherDbs.set(dbId, structuredClone(db))
            }
            // Clear knowledge rows BEFORE deleting Space pages so knowledge aborts leave Space pages intact for retry.
            await ports.domain.transaction((tx) => {
              for (const id of pageIds) {
                tx.table('doc_trash').delete(id)
                tx.table('doc_db').delete(id)
                tx.table('doc_meta').delete(id)
              }
              for (const id of priorNames.keys()) tx.table('doc_revision_name').delete(id)
            })
            const deletedDone: DeletedPageSnapshot[] = []
            try {
              const dbPatches = await syncDatabaseRowsForPages(ports, actor.spaceId, pageIds, { kind: 'remove' })
              for (const id of pageIds) {
                const snap = ports.space.snapshotDeletedPage(id)
                await guard(() => ports.space.deletePage(id))
                if (snap !== undefined) deletedDone.push(snap)
              }
              const dropPatches = ids.map(({ id, rev }) => ({ kind: DOC_KIND, id: EntityId(id), rev: rev + 1, op: 'drop' as const }))
              return { value: null, patches: mergeDocPatches(dropPatches, dbPatches) }
            } catch (error) {
              for (const snap of [...deletedDone].reverse()) {
                try {
                  await ports.space.restoreDeletedPage(snap)
                } catch (_rollbackError) {
                  // Best-effort rollback restores purged Space pages after a failed cleanup step.
                }
              }
              try {
                await ports.domain.transaction((tx) => {
                  for (const [id, trash] of priorTrash) tx.table('doc_trash').put(id, trash)
                  for (const [id, db] of priorDbs) tx.table('doc_db').put(id, db)
                  for (const [id, meta] of priorMetas) tx.table('doc_meta').put(id, meta)
                  for (const [id, named] of priorNames) tx.table('doc_revision_name').put(id, named)
                  for (const [dbId, db] of priorOtherDbs) tx.table('doc_db').put(dbId, db)
                })
              } catch (_rollbackError) {
                // Best-effort rollback restores knowledge rows after a failed Space deletePage.
              }
              throw error
            }
          },
        }
      },
    } satisfies ActionDefinition<IdInput, null>),
    workspace.registerAction('toggleDocFav', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Toggle or set favorite status on a document.',
      lockKeys: docLockKey,
      input: toggleFavInput,
      plan(input, actor) {
        const before = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        const nextFav = input.fav ?? !before.favorite
        return {
          target: target(before),
          text: { key: nextFav ? 'doc.favorited' : 'doc.unfavorited', params: { title: before.title } },
          async apply() {
            await guard(() => ports.space.updatePage(input.id, { favorite: nextFav }))
            return putAll([input.id])
          },
          inverse: () => ({ action: 'toggleDocFav', input: { id: input.id, fav: before.favorite } }),
        }
      },
    } satisfies ActionDefinition<ToggleFavInput, null>),
    workspace.registerAction('setDocMeta', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Set or clear document metadata (status, project, owner, goal, agent, cover, favorite).',
      lockKeys: docLockKey,
      input: setDocMetaInput,
      plan(input, actor) {
        const doc = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        const prior = ports.domain.table('doc_meta').get(doc.id)
        const nextStatus = input.status === undefined ? prior?.status : input.status ?? undefined
        const nextProject = input.project === undefined ? prior?.project : linkedId('project', input.project, actor)
        const nextOwner = input.owner === undefined ? prior?.owner : input.owner ?? undefined
        const nextGoal = input.goal === undefined ? prior?.goal : linkedId('goal', input.goal, actor)
        const nextAgent = input.agent === undefined ? prior?.agent : input.agent ?? undefined
        const nextCover = input.cover === undefined ? (prior?.cover ?? (doc.cover ?? undefined)) : input.cover ?? undefined
        return {
          target: target(doc),
          text: { key: 'doc.meta-updated', params: { title: doc.title } },
          async apply() {
            const pagePatch: { favorite?: boolean; cover?: string | null } = {}
            if (input.fav !== undefined) pagePatch.favorite = input.fav
            if (input.cover !== undefined) pagePatch.cover = input.cover
            if (Object.keys(pagePatch).length > 0) {
              await guard(() => ports.space.updatePage(doc.id, pagePatch))
            }
            const latestPrior = ports.domain.table('doc_meta').get(doc.id)
            const nextRev = Math.max(docRev(ports.space.getPage(doc.id)!), latestPrior?.rev ?? 0, ports.domain.table('doc_db').get(doc.id)?.rev ?? 0) + 1
            await ports.domain.transaction((tx) => {
              tx.table('doc_meta').put(doc.id, {
                pageId: doc.id,
                spaceId: actor.spaceId,
                rev: nextRev,
                ...(nextStatus === undefined ? {} : { status: nextStatus }),
                ...(nextProject === undefined ? {} : { project: nextProject }),
                ...(nextOwner === undefined ? {} : { owner: nextOwner }),
                ...(nextGoal === undefined ? {} : { goal: nextGoal }),
                ...(nextAgent === undefined ? {} : { agent: nextAgent }),
                ...(nextCover === undefined ? {} : { cover: nextCover }),
              })
            })
            const dbPatches = (input.status !== undefined || input.owner !== undefined || input.cover !== undefined)
              ? await syncDatabaseRowsForPages(ports, actor.spaceId, [doc.id], {
                kind: 'patch',
                ...(input.status === undefined ? {} : { status: input.status }),
                ...(input.owner === undefined ? {} : { owner: input.owner }),
                ...(input.cover === undefined ? {} : { cover: input.cover }),
              })
              : []
            return {
              value: null,
              patches: mergeDocPatches([{ kind: DOC_KIND, id: EntityId(doc.id), rev: nextRev, op: 'put' as const }], dbPatches),
            }
          },
          inverse: () => ({
            action: 'setDocMeta',
            input: {
              id: doc.id,
              ...(input.status === undefined ? {} : { status: prior?.status ?? null }),
              ...(input.project === undefined ? {} : { project: prior?.project ?? null }),
              ...(input.owner === undefined ? {} : { owner: prior?.owner ?? null }),
              ...(input.goal === undefined ? {} : { goal: prior?.goal ?? null }),
              ...(input.agent === undefined ? {} : { agent: prior?.agent ?? null }),
              ...(input.cover === undefined ? {} : { cover: prior?.cover ?? doc.cover ?? null }),
              ...(input.fav === undefined ? {} : { fav: doc.favorite }),
            },
          }),
        }
      },
    } satisfies ActionDefinition<SetDocMetaInput, null>),
    workspace.registerAction('listDocRevisions', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'List revision history of a document.',
      input: idInput,
      plan(input, actor) {
        const doc = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'read')
        return {
          target: target(doc),
          text: { key: 'doc.revisions-listed', params: { title: doc.title } },
          apply() {
            const revisions = ports.space.listRevisions(doc.id)
              .toSorted((a, b) => b.sequence - a.sequence)
              .map(rev => ({
                id: rev.id,
                sequence: rev.sequence,
                text: rev.text ?? '',
                authorId: rev.authorPrincipalId ?? doc.createdBy ?? '',
                createdAt: Date.parse(rev.createdAt),
                current: rev.id === doc.headRevisionId,
                name: ports.domain.table('doc_revision_name').get(rev.id)?.name,
              }))
              .map(({ name, ...rev }) => name === undefined ? rev : { ...rev, name })
            return Promise.resolve({ value: { revisions }, patches: [] })
          },
        }
      },
    } satisfies ActionDefinition<IdInput, {
      readonly revisions: readonly {
        readonly id: string
        readonly sequence: number
        readonly text: string
        readonly authorId: string
        readonly createdAt: number
        readonly current: boolean
        readonly name?: string
      }[]
    }>),
    workspace.registerAction('restoreDocRevision', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Restore a previous revision of a document.',
      lockKeys: docLockKey,
      input: restoreRevisionInput,
      plan(input, actor) {
        const doc = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        const revisions = ports.space.listRevisions(doc.id)
        const chosen = revisions.find(rev => rev.id === input.revisionId)
        if (chosen === undefined) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
        const priorText = revisions.find(rev => rev.id === doc.headRevisionId)?.text ?? null
        const targetText = chosen.text ?? ''
        return {
          target: target(doc),
          text: { key: 'doc.revision-restored', params: { title: doc.title } },
          async apply() {
            const latestPage = ownDoc(ports, input.id, actor)
            const revision = await guard(() => ports.space.appendRevision(doc.id, latestPage.headRevisionId, { text: targetText }, { authorPrincipalId: actor.id }))
            await workspace.indexEntityRefs(actor.spaceId, { kind: DOC_KIND, id: doc.id, title: latestPage.title }, [targetText])
            return { value: { id: doc.id, headRevisionId: revision.id }, patches: [putPatch(ports, doc.id)] }
          },
          inverse: outcome => priorText === null ? undefined
            : { action: 'writeDoc', input: { id: doc.id, text: priorText, expectedHeadId: outcome.value.headRevisionId } },
        }
      },
    } satisfies ActionDefinition<RestoreRevisionInput, { id: string; headRevisionId: string }>),
    workspace.registerAction('nameDocRevision', {
      authority: 'routine',
      area: 'knowledge',
      kind: DOC_KIND,
      summary: 'Name a revision of a document, or remove its name.',
      lockKeys: docLockKey,
      input: nameRevisionInput,
      plan(input, actor) {
        const doc = ownDoc(ports, input.id, actor)
        requireAction(ports, input.id, actor, 'write')
        if (!ports.space.listRevisions(doc.id).some(rev => rev.id === input.revisionId)) throw new WorkspaceActionInvalid({ key: 'doc.not-found' })
        const prior = ports.domain.table('doc_revision_name').get(input.revisionId)?.name ?? null
        return {
          target: target(doc),
          text: { key: 'doc.revision-named', params: { title: doc.title } },
          async apply() {
            await ports.domain.transaction((tx) => {
              const names = tx.table('doc_revision_name')
              if (input.name === null) names.delete(input.revisionId)
              else names.put(input.revisionId, { revisionId: input.revisionId, pageId: doc.id, spaceId: actor.spaceId, name: input.name })
            })
            return { value: null, patches: [] }
          },
          inverse: () => ({ action: 'nameDocRevision', input: { id: doc.id, revisionId: input.revisionId, name: prior } }),
        }
      },
    } satisfies ActionDefinition<NameRevisionInput, null>),
    registerDocBlocks(workspace, ports),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
