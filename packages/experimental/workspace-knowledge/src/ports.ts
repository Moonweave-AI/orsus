/**
 * Same-process dependencies shared by the knowledge kinds, and the helpers that turn Space refusals into action results.
 * @module @moonweaveai/dsh-experimental-workspace-knowledge/ports
 */

import type SpaceRegistry from '@moonweaveai/dsh-space'
import { SpaceRevisionConflictError, SpaceStateError } from '@moonweaveai/dsh-space'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { WorkspaceActionInvalid, type WorkspaceActor } from '@moonweaveai/dsh-experimental-workspace-domain'
import type { workspaceKnowledgeSpec } from './schema.ts'

/** Open storage domain of the knowledge kinds. */
export type KnowledgeDomain = Domain<typeof workspaceKnowledgeSpec>

/** Limits of the file kind. */
export interface KnowledgeLimits {
  /** Largest file whose text is served in a `get` or written by `writeFile`, in bytes. */
  readonly maxInlineBytes: number
  /** Most entries one disk reconciliation adopts per Space. */
  readonly fileScanLimit: number
  /** Directory under the mounted directory that holds deleted files until they are restored or purged. */
  readonly trashDirectory: string
}

/** What the kind registrations need from the Host. */
export interface KnowledgePorts {
  readonly space: SpaceRegistry
  readonly domain: KnowledgeDomain
  /** Epoch milliseconds. */
  now(): number
  /** Absolute mounted directory of a Space, or undefined when the Space has none on this Host. */
  rootOf(spaceId: string): string | undefined
  readonly limits: KnowledgeLimits
}

/**
 * Whether the actor may read a page.
 * @param ports - Host services.
 * @param pageId - page to check.
 * @param actor - viewer.
 * @returns true when the ledger grants read.
 */
export function canRead(ports: KnowledgePorts, pageId: string, actor: WorkspaceActor): boolean {
  try {
    ports.space.assertPageAction(pageId, actor.id, 'read')
    return true
  } catch (error) {
    if (error instanceof SpaceStateError) return false
    throw error
  }
}

/**
 * Run a ledger call and report its refusal as an `invalid` action result.
 * @param run - the ledger call.
 * @returns what `run` returned.
 * @throws WorkspaceActionInvalid for a Space refusal; other errors pass through.
 */
export async function guard<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof SpaceRevisionConflictError) throw new WorkspaceActionInvalid({ key: 'knowledge.changed' })
    if (error instanceof SpaceStateError) {
      throw new WorkspaceActionInvalid({ key: error.code === 'page/revision-conflict' ? 'knowledge.changed' : `knowledge.${error.code}` })
    }
    throw error
  }
}

/**
 * Throw when the actor lacks a page action, so a plan fails before anything changes.
 * @param ports - Host services.
 * @param pageId - page to check.
 * @param actor - who acts.
 * @param action - ledger action.
 * @throws WorkspaceActionInvalid `knowledge.page/forbidden` or `knowledge.page/not-found`.
 */
export function requireAction(ports: KnowledgePorts, pageId: string, actor: WorkspaceActor, action: 'read' | 'write' | 'comment' | 'share'): void {
  if (ports.space.getPage(pageId)?.spaceId !== actor.spaceId) throw new WorkspaceActionInvalid({ key: 'knowledge.page/not-found' })
  try {
    ports.space.assertPageAction(pageId, actor.id, action)
  } catch (error) {
    if (error instanceof SpaceStateError) throw new WorkspaceActionInvalid({ key: `knowledge.${error.code}` })
    throw error
  }
}
