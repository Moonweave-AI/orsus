/**
 * Same-process dependencies shared by the knowledge kinds, and the helpers that turn Space refusals into action results.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/ports
 */

import type SpaceRegistry from '@moonweaveai/orsus-space'
import { SpaceRevisionConflictError, SpaceStateError } from '@moonweaveai/orsus-space'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import { WorkspaceActionInvalid, type WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { workspaceKnowledgeSpec } from './schema.ts'

/** Open storage domain of the knowledge kinds. */
export type KnowledgeDomain = Domain<typeof workspaceKnowledgeSpec>

/** Limits of the file kind. */
export interface KnowledgeLimits {
  /** Largest file whose text is served in a `get` or written by `writeFile`, in bytes. */
  readonly maxInlineBytes: number
  /** Most entries one disk reconciliation adopts per Space. */
  readonly fileScanLimit: number
  /**
   * Names of dependency and build folders. A reconciliation lists such a folder but reads its contents only when
   * `syncFiles` names it.
   */
  readonly unwalkedFolders: string[]
  /** Directory under the mounted directory that holds deleted files until they are restored or purged. */
  readonly trashDirectory: string
}

/** Trash directory of releases that used the earlier product name; records of files trashed then keep only their slot. */
export const EARLIER_TRASH_DIRECTORY = '.dsh-trash'

/** Minimal Resident directory read face used to map Resident ids to Space principals. */
export interface KnowledgeResidentRef {
  readonly id: string
  readonly name: string
  readonly state?: string
  readonly charter: { readonly personaPage: { readonly spaceId: string; readonly pageId: string } }
}

/** Optional Resident lookup port when the resident plugin is mounted. */
export interface KnowledgeResidentPort {
  get(id: string): KnowledgeResidentRef | undefined
  list?(): readonly KnowledgeResidentRef[]
}

/** Handle returned by {@link KnowledgePorts.beginDeleteRollbackGuard} suppressing spurious DB reconciliation on aborted deletes. */
export interface DeleteRollbackGuard {
  /** Flush any deferred `doc_db` reconciliation after `deleteDoc` commits. */
  commit(): void
  /** Discard deferred `doc_db` reconciliation triggered solely by a rolled-back `deleteDoc`. */
  rollback(): void
}

/** One mention to deliver to the Inbox. */
export interface MentionPost {
  readonly recipients: readonly string[]
  readonly actor: WorkspaceActor
  readonly pageId: string
  readonly where: 'page' | 'comment'
  /** Title of the page. */
  readonly title: string
}

/** What the kind registrations need from the Host. */
export interface KnowledgePorts {
  readonly space: SpaceRegistry
  readonly domain: KnowledgeDomain
  readonly residents?: KnowledgeResidentPort | undefined
  /** Epoch milliseconds. */
  now(): number
  /** Absolute mounted directory of a Space, or undefined when the Space has none on this Host. */
  rootOf(spaceId: string): string | undefined
  /** @returns the Space a Session belongs to, or undefined outside every Space. */
  spaceOfSession?(sessionId: string): string | undefined
  /** @returns true when the Session's owner refuses to open it, so its turn cannot be stopped from the Session either. */
  sessionClosed?(sessionId: string): boolean
  /**
   * Resolve the id, key or name of an entity of another area.
   * @returns the entity's id, null when the viewer sees no single match, or undefined when nothing serves the kind.
   */
  linkedEntity?(kind: string, query: string, actor: WorkspaceActor): string | null | undefined
  /** Optional guard holding `space/changed`-triggered `doc_db` reconciliation until `deleteDoc` commits or rolls back. */
  beginDeleteRollbackGuard?(spaceId: string): DeleteRollbackGuard
  readonly limits: KnowledgeLimits
  /** Deliver a mention; absent while no Inbox is mounted. */
  postMention?: ((post: MentionPost) => Promise<void>) | undefined
  /** Whether a person allowed this computer to open names a VPN answers with stand-in addresses; absent without the egress service. */
  vpnConsented?(): Promise<boolean>
}

/**
 * Resolve the effective Space ledger principal id for `actor`. Active Space and directory agents use their exact id
 * so per-page ACLs stay enforced; active Org Residents belonging to `actor.spaceId` without a registered directory
 * anchor page in the ledger fall back to `'owner'` so they can read and edit Space docs in lightweight hosts.
 * Page access is checked with this id; a revision or comment still names the actor itself as its author.
 * @param ports - Host services.
 * @param actor - workspace caller.
 * @returns principal id to pass to `ports.space`.
 */
export function spaceActorId(ports: KnowledgePorts, actor: WorkspaceActor): string {
  if (actor.kind !== 'agent') return actor.id
  if (typeof ports.space.getAgent === 'function' && ports.space.getAgent(actor.id)?.status === 'active') {
    return actor.id
  }
  if (typeof ports.space.directoryAgents === 'function'
    && ports.space.directoryAgents(actor.spaceId, 'owner').some(agent => agent.id === actor.id && agent.status === 'active')) {
    return actor.id
  }
  const resident = ports.residents?.get(actor.id)
  if (resident !== undefined && resident.state !== 'archived' && resident.charter.personaPage.spaceId === actor.spaceId) {
    return 'owner'
  }
  return actor.id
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
    ports.space.assertPageAction(pageId, spaceActorId(ports, actor), 'read')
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
    ports.space.assertPageAction(pageId, spaceActorId(ports, actor), action)
  } catch (error) {
    if (error instanceof SpaceStateError) throw new WorkspaceActionInvalid({ key: `knowledge.${error.code}` })
    throw error
  }
}
