/** The Space-owned publication ledger and its narrow anonymous document projection. */

import { createHash, randomBytes } from 'node:crypto'
import type { Domain, DomainTransaction } from '@moonweaveai/cantilune-storage-domain'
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
}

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
  /** @param domain - The open authoritative Space domain. */
  constructor(private readonly domain: Domain<typeof spaceDomainSpec>) {}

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
    const enabled = link !== undefined && documentRevision(this.domain, pageId, link.revisionId) !== undefined
    return { available, enabled, ...(enabled ? { revisionId: link.revisionId } : {}) }
  }

  /**
   * Publish the current permitted text revision, replacing any prior bearer.
   * @param pageId - requested document.
   * @param expectedRevisionId - exact saved revision the owner confirmed.
   * @param expectedTitle - saved title the owner confirmed, when supplied.
   * @param owner - active owner identity.
   * @param authorize - live peer check inside mutation admission.
   * @returns one new bearer and the exact revision it opens.
   */
  async publish(
    pageId: string, expectedRevisionId: string, expectedTitle: string | undefined, owner: PublicDocumentOwner, authorize: () => void,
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
        title: doc.page.title, publishedAt: Date.now() })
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
   * Resolve an exact bearer into the only document fields allowed on the anonymous route.
   * @param token - bearer parsed from the route.
   * @returns the fixed visible revision, or undefined for every unavailable case.
   */
  read(token: string): AnonymousDocument | undefined {
    if (!tokenPattern.test(token)) return undefined
    const digest = digestOf(token)
    const link = this.domain.table('public_document_links').get(digest)
    if (link === undefined || this.domain.table('public_document_links_by_page').get(link.pageId) !== digest) return undefined
    const doc = documentRevision(this.domain, link.pageId, link.revisionId)
    return doc === undefined || doc.page.spaceId !== link.spaceId ? undefined : { title: link.title, text: doc.text }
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

function digestOf(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}
