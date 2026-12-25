/** The Space-owned publication ledger and its narrow anonymous document projection. */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Domain, DomainTransaction } from '@moonweaveai/orsus-storage-domain'
import type { PublicCommentRecord, PublicDocumentLinkRecord } from './public-document-link-record.ts'
import type { PageRecord, RevisionRecord, spaceDomainSpec } from './spec.ts'

/** Host-only access to the publication ledger. */
export const spacePublicDocuments = Symbol('spacePublicDocuments')

type Store = Domain<typeof spaceDomainSpec> | DomainTransaction<typeof spaceDomainSpec>

/** Verified Space identity supplied by an authenticated Host adapter. */
export interface PublicDocumentOwner {
  readonly spaceId: string
  readonly principalId: string
}

/** Current publication metadata with no bearer or stored digest. */
export interface PublicDocumentStatus {
  readonly available: boolean
  readonly enabled: boolean
  readonly revisionId?: string
  /** Epoch milliseconds after which the bearer opens nothing; absent when it does not expire. */
  readonly expiresAt?: number
  /** Whether the open link lets visitors comment; false while no link is open. */
  readonly comments: boolean
}

/** One publication result. This is the only return of a new bearer. */
export interface PublishedDocument {
  readonly token: string
  readonly revisionId: string
}

/** Detached anonymous projection of a published narrative document. */
export interface AnonymousDocument {
  readonly title: string
  readonly text: string
  /** Public comments, oldest first; present only while the link allows comments. */
  readonly comments?: readonly PublicCommentRecord[]
}

/** A stored public comment with its id. */
export type PublicComment = PublicCommentRecord & { readonly id: string }

/** What adding a public comment did: `unavailable` covers a withdrawn, expired, or comment-free link. */
export type PublicCommentOutcome = 'added' | 'unavailable' | 'full'

/** The owner or document is no longer eligible to publish. */
export class PublicDocumentLinkError extends Error {
  override readonly name = 'PublicDocumentLinkError'

  /** @param code - stable refusal reason. */
  constructor(readonly code: 'forbidden' | 'unsupported-document' | 'stale-revision') {
    super(`Public document link refused: ${code}.`)
  }
}

const tokenPattern = /^[A-Za-z0-9_-]{43}$/u
const MAX_TEXT_BYTES = 1_000_000

/** Stores page publications in the Space transaction that owns visibility. */
export class PublicDocumentLinks {
  /**
   * @param domain - The open authoritative Space domain.
   * @param changed - announces that a Space's public comments changed.
   */
  constructor(
    private readonly domain: Domain<typeof spaceDomainSpec>,
    private readonly changed: (spaceId: string) => void,
  ) {}

  /**
   * Read publication status for the verified owner.
   * @param pageId - requested document.
   * @param owner - active owner identity.
   * @returns capability and publication status without storing or disclosing a token.
   */
  status(pageId: string, owner: PublicDocumentOwner): PublicDocumentStatus {
    this.assertOwner(this.domain, pageId, owner)
    const available = documentRevision(this.domain, pageId) !== undefined
    const digest = this.domain.table('public_document_links_by_page').get(pageId)
    const link = digest === undefined ? undefined : this.domain.table('public_document_links').get(digest)
    const enabled = link !== undefined && isOpen(link) && documentRevision(this.domain, pageId, link.revisionId) !== undefined
    return { available, enabled, comments: enabled && link.comments, ...(enabled ? { revisionId: link.revisionId } : {}),
      ...(enabled && link.expiresAt !== undefined ? { expiresAt: link.expiresAt } : {}) }
  }

  /**
   * Publish the current permitted text revision, replacing any prior bearer.
   * @param pageId - requested document.
   * @param expectedRevisionId - exact saved revision the owner confirmed.
   * @param expectedTitle - saved title the owner confirmed, when supplied.
   * @param owner - active owner identity.
   * @param authorize - live peer check inside mutation admission.
   * @param expiresAt - epoch milliseconds after which the bearer opens nothing; omitted for a link that stays until revoked.
   * @param comments - whether visitors may comment; false when omitted.
   * @returns one new bearer and the exact revision it opens.
   */
  async publish(
    pageId: string, expectedRevisionId: string, expectedTitle: string | undefined, owner: PublicDocumentOwner, authorize: () => void,
    expiresAt?: number, comments?: boolean,
  ): Promise<PublishedDocument> {
    const token = randomBytes(32).toString('base64url')
    const digest = digestOf(token)
    const revisionId = await this.domain.transaction((tx) => {
      authorize()
      this.assertOwner(tx, pageId, owner)
      const doc = documentRevision(tx, pageId)
      if (doc === undefined) throw new PublicDocumentLinkError('unsupported-document')
      if (doc.revisionId !== expectedRevisionId || (expectedTitle !== undefined && doc.page.title !== expectedTitle)) {
        throw new PublicDocumentLinkError('stale-revision')
      }
      revokeDocumentLink(tx, pageId)
      tx.table('public_document_links').put(digest, { pageId, spaceId: doc.page.spaceId, revisionId: doc.revisionId,
        title: doc.page.title, publishedAt: Date.now(), comments: comments === true, ...(expiresAt === undefined ? {} : { expiresAt }) })
      tx.table('public_document_links_by_page').put(pageId, digest)
      return doc.revisionId
    })
    return { token, revisionId }
  }

  /**
   * Revoke the current bearer.
   * @param pageId - requested document.
   * @param owner - active owner identity.
   * @param authorize - live peer check inside mutation admission.
   * @returns whether a publication was removed.
   */
  revoke(pageId: string, owner: PublicDocumentOwner, authorize: () => void): Promise<boolean> {
    return this.domain.transaction((tx) => {
      authorize()
      this.assertOwner(tx, pageId, owner)
      return revokeDocumentLink(tx, pageId)
    })
  }

  /**
   * Turn public comments on or off for the current bearer, keeping its address.
   * @param pageId - published document.
   * @param comments - whether visitors may comment.
   * @param owner - active owner identity.
   * @param authorize - live peer check inside mutation admission.
   * @returns whether an open link was changed.
   */
  setComments(pageId: string, comments: boolean, owner: PublicDocumentOwner, authorize: () => void): Promise<boolean> {
    return this.domain.transaction((tx) => {
      authorize()
      this.assertOwner(tx, pageId, owner)
      const digest = tx.table('public_document_links_by_page').get(pageId)
      const link = digest === undefined ? undefined : tx.table('public_document_links').get(digest)
      if (digest === undefined || link === undefined || !isOpen(link)) return false
      tx.table('public_document_links').put(digest, { ...link, comments })
      return true
    })
  }

  /**
   * Store one visitor's comment if the bearer still opens a document that accepts comments.
   * @param token - bearer parsed from the route.
   * @param input - already bounded plain text.
   * @param maxPerPage - most comments one page keeps.
   * @returns what happened.
   */
  async addComment(
    token: string, input: { readonly name?: string; readonly text: string }, maxPerPage: number,
  ): Promise<PublicCommentOutcome> {
    if (!tokenPattern.test(token)) return 'unavailable'
    let spaceId = ''
    const outcome = await this.domain.transaction((tx): PublicCommentOutcome => {
      const link = openLink(tx, digestOf(token))?.link
      if (link === undefined || !link.comments) return 'unavailable'
      let count = 0
      for (const [, row] of tx.table('public_comments').entries()) if (row.pageId === link.pageId) count += 1
      if (count >= maxPerPage) return 'full'
      spaceId = link.spaceId
      tx.table('public_comments').put(randomUUID(), { pageId: link.pageId, spaceId: link.spaceId,
        ...(input.name === undefined ? {} : { name: input.name }), text: input.text, createdAt: Date.now() })
      return 'added'
    })
    if (outcome === 'added') this.changed(spaceId)
    return outcome
  }

  /**
   * List the public comments of a page for a caller that already checked the reader may read it.
   * @param pageId - commented page.
   * @returns comments, oldest first.
   */
  commentsOf(pageId: string): readonly PublicComment[] {
    return [...this.domain.table('public_comments').entries()]
      .filter(([, row]) => row.pageId === pageId)
      .map(([id, row]) => ({ id, ...row }))
      .toSorted((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  }

  /**
   * Resolve an exact bearer into the only document fields allowed on the anonymous route.
   * @param token - bearer parsed from the route.
   * @returns the fixed visible revision, or undefined for every unavailable case.
   */
  read(token: string): AnonymousDocument | undefined {
    if (!tokenPattern.test(token)) return undefined
    const open = openLink(this.domain, digestOf(token))
    if (open === undefined) return undefined
    const { link, doc } = open
    return { title: link.title, text: doc.text, ...(link.comments ? { comments: this.commentsOf(link.pageId) } : {}) }
  }

  private assertOwner(store: Store, pageId: string, owner: PublicDocumentOwner): void {
    const member = store.table('members').get(`${owner.spaceId}\0${owner.principalId}`)
    const identity = store.table('principals').get(owner.principalId)
    const page = store.table('pages').get(pageId)
    if (member?.status !== 'active' || member.role !== 'owner' || (identity?.kind !== 'local-user' && identity?.kind !== 'account')
      || page?.spaceId !== owner.spaceId) throw new PublicDocumentLinkError('forbidden')
  }
}

/**
 * Remove a document publication in the same transaction as a private or lifecycle change.
 * @param tx - Space write transaction.
 * @param pageId - changed page.
 * @param descendants - revoke links under a hidden ancestor as well.
 */
export function revokeDocumentLinks(tx: DomainTransaction<typeof spaceDomainSpec>, pageId: string, descendants = false): void {
  revokeDocumentLink(tx, pageId)
  if (!descendants) return
  for (const [documentId] of tx.table('public_document_links_by_page').entries()) {
    if (pagePath(tx, documentId).includes(pageId)) revokeDocumentLink(tx, documentId)
  }
}

/**
 * Remove all publications when their Space leaves the active directory.
 * @param tx - Space transaction containing the lifecycle change.
 * @param spaceId - hidden Space.
 */
export function revokeSpaceDocumentLinks(tx: DomainTransaction<typeof spaceDomainSpec>, spaceId: string): void {
  for (const [, link] of tx.table('public_document_links').entries()) {
    if (link.spaceId === spaceId) revokeDocumentLink(tx, link.pageId)
  }
}

/**
 * Delete a page's public comments in the transaction that removes its content.
 * @param tx - Space write transaction.
 * @param pageId - removed page.
 */
export function deletePublicComments(tx: DomainTransaction<typeof spaceDomainSpec>, pageId: string): void {
  for (const [id, row] of tx.table('public_comments').entries()) if (row.pageId === pageId) tx.table('public_comments').delete(id)
}

function revokeDocumentLink(tx: DomainTransaction<typeof spaceDomainSpec>, pageId: string): boolean {
  const pointer = tx.table('public_document_links_by_page')
  const digest = pointer.get(pageId)
  if (digest === undefined) return false
  pointer.delete(pageId)
  tx.table('public_document_links').delete(digest)
  return true
}

function pagePath(store: Store, pageId: string): string[] {
  const seen = new Set<string>()
  let cursor: string | null = pageId
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor)
    cursor = store.table('pages').get(cursor)?.parentId ?? null
  }
  return [...seen]
}

function documentRevision(store: Store, pageId: string, selected?: string): {
  page: PageRecord
  revisionId: string
  text: string
} | undefined {
  const page = store.table('pages').get(pageId)
  if (page?.kind !== 'content' || page.bodyKind !== 'prose') return undefined
  const space = store.table('spaces').get(page.spaceId)
  if (space === undefined || space.lifecycle !== 'active' || space.archived || space.deleted != null) return undefined
  const path = pagePath(store, pageId)
  for (const [index, id] of path.entries()) {
    const node = store.table('pages').get(id)
    const audience = store.table('page_meta').get(id)?.audience
    if (node === undefined || node.spaceId !== page.spaceId || node.lifecycle !== 'active' || node.aclMode !== 'inherit'
      || (audience !== undefined && audience !== 'space') || node.parentId !== (path[index + 1] ?? null)) return undefined
  }
  const revisionId = selected ?? page.headRevisionId
  const revision = store.table('revisions').get(revisionId)
  if (!publishableText(revision, pageId)) return undefined
  return { page, revisionId, text: revision.text }
}

function publishableText(revision: RevisionRecord | undefined, pageId: string): revision is RevisionRecord & { text: string } {
  return revision !== undefined && revision.pageId === pageId && revision.text !== null && revision.blobId === null
    && (revision.mediaType === 'text/plain' || revision.mediaType === 'text/markdown')
    && Buffer.byteLength(revision.text, 'utf8') <= MAX_TEXT_BYTES
}

/** The link of a digest that is current, unexpired, and still names a publishable document of its Space, with that document. */
function openLink(store: Store, digest: string) {
  const link = store.table('public_document_links').get(digest)
  if (link === undefined || !isOpen(link) || store.table('public_document_links_by_page').get(link.pageId) !== digest) return undefined
  const doc = documentRevision(store, link.pageId, link.revisionId)
  return doc?.page.spaceId === link.spaceId ? { link, doc } : undefined
}

function isOpen(link: PublicDocumentLinkRecord): boolean {
  return link.expiresAt === undefined || Date.now() < link.expiresAt
}

function digestOf(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}
