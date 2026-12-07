/**
 * Pure helpers for document pages: trash retention default, per-block authorship and Space-name comparison.
 * @module @moonweaveai/cantilune-space/src/page-docs
 */

import type { ProseBlock } from './spec.ts'

/** Days a trashed page stays recoverable when the Host supplies no configured retention. */
export const DEFAULT_TRASH_RETENTION_DAYS = 30

/** Refusal raised by the document, access-request, template and Space-name operations. */
export class DocsStateError extends Error {
  /**
   * @param code - stable refusal code that controllers map to a Remote error.
   * @param message - actionable explanation shown to the caller.
   */
  constructor(readonly code: 'space/duplicate-name' | 'access-request/not-found' | 'access-request/closed'
    | 'access-request/already-readable' | 'access-request/forbidden' | 'template/not-content', message: string) {
    super(message)
    this.name = 'DocsStateError'
  }
}

/** The principal that last changed one block and the revision that changed it. */
export interface BlockAuthor {
  readonly blockId: string
  /** Revision author, or null when the revision records none. */
  readonly authorId: string | null
  readonly revisionId: string
}

/**
 * Compare two Space titles the way the duplicate-name check does.
 * @param title - display title.
 * @returns the title with outer whitespace removed and case folded.
 */
export function normalizeSpaceName(title: string): string {
  return title.trim().toLocaleLowerCase()
}

function flatten(blocks: readonly ProseBlock[], into: Map<string, string>): void {
  for (const block of blocks) {
    const children = 'children' in block ? block.children : undefined
    // JSON.stringify omits the undefined children, so a block compares by its own fields.
    into.set(block.id, JSON.stringify({ ...block, children: undefined }))
    if (children !== undefined) flatten(children, into)
  }
}

/**
 * Attribute each block of the newest revision to the revision that last changed it. A block counts as changed when it is
 * new or its own fields differ from the previous revision; nested children are attributed independently.
 * @param revisions - the page's revisions, oldest first.
 * @returns one entry for every block present in the newest revision, in document order of first appearance.
 */
export function blockAuthors(revisions: readonly {
  readonly id: string
  readonly authorPrincipalId: string | null
  readonly blocks: readonly ProseBlock[]
}[]): readonly BlockAuthor[] {
  const authors = new Map<string, BlockAuthor>()
  let previous = new Map<string, string>()
  for (const revision of revisions) {
    const current = new Map<string, string>()
    flatten(revision.blocks, current)
    for (const [blockId, digest] of current) {
      if (previous.get(blockId) !== digest) {
        authors.set(blockId, { blockId, authorId: revision.authorPrincipalId, revisionId: revision.id })
      }
    }
    for (const blockId of authors.keys()) if (!current.has(blockId)) authors.delete(blockId)
    previous = current
  }
  return [...authors.values()]
}
