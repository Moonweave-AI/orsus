/** Durable links and transient, scope-owned project editor state. */
import type { SpaceBodyValue } from '@moonweaveai/dsh-api-space-controller/types'
import type { DataChangeRequest, DataObject, DataVersion } from '@moonweaveai/dsh-data-tree/types'

/** A direct child returned by the authorized directory reader. */
export interface ProjectEntry {
  /** Stable source metadata, when listed through the Data Tree. */
  readonly dataObject?: DataObject
  readonly name: string
  readonly relativePath: string
  readonly kind: 'file' | 'directory' | 'other'
  readonly byteSize: number | null
  readonly mediaType: string | null
}
/** One retained source buffer; the digest belongs to the loaded disk contents. */
export interface ProjectTab {
  /** Stable source identity and version captured independently from the unsaved buffer. */
  readonly dataObject?: DataObject
  /** Bounded saved-version history; metadata-only entries have no restore bytes. */
  readonly dataHistory?: readonly DataVersion[]
  readonly dataHistoryPartial?: boolean
  readonly dataHistoryLoading?: boolean
  readonly dataHistoryError?: string | null
  /** Reuse an uncertain source request until its durable receipt settles. */
  readonly pendingDataChange?: DataChangeRequest | undefined
  readonly checkpoint?: { readonly coverage: 'complete' | 'partial'; readonly recoverability: 'complete' | 'partial' | 'metadata-only' }
  readonly mountId: string | null
  readonly relativePath: string
  readonly body: SpaceBodyValue
  readonly digest: string
  readonly writable: boolean
  /** Capability reported by the serving Host when this source was read. */
  readonly desktopAvailable?: boolean
  readonly reset: number
  readonly editVersion: number
  readonly draft: string | null
  readonly saving: boolean
  readonly error: string | null
}
/** One independently loaded directory; a failed refresh retains its last listing. */
export interface ProjectDirectoryState {
  readonly entries: readonly ProjectEntry[]
  readonly truncated: boolean
  readonly loading: boolean
  readonly error: string | null
  readonly expanded: boolean
}
/** Directory and open buffers owned by one space and actor. */
export interface ProjectWorkbenchState {
  readonly closeRequest: { readonly key: string } | null
  readonly directories: Readonly<Record<string, ProjectDirectoryState>>
  readonly mountId: string | null
  readonly relativePath: string
  readonly entries: readonly ProjectEntry[]
  readonly truncated: boolean
  readonly loading: boolean
  readonly error: string | null
  readonly selected: string | null
  readonly tabs: Readonly<Record<string, ProjectTab>>
}
/**
 * Separate retained buffers by workspace and acting person.
 * @param spaceId - space identity.
 * @param actorId - current reader.
 * @returns isolated state key.
 */
export function projectScope(spaceId: string | null, actorId: string | null): string {
  return JSON.stringify([spaceId, actorId ?? 'owner'])
}
/**
 * Identify an open source independently of its display name.
 * @param mountId - mount identity.
 * @param path - relative source path.
 * @returns tab identity.
 */
export function projectTabKey(mountId: string | null, path: string): string { return JSON.stringify([mountId, path]) }
/**
 * Encode a project reference without storing a local absolute path.
 * @param spaceId - owning space.
 * @param mountId - mount identity.
 * @param path - optional source.
 * @param kind - explicit file or directory; omitted for legacy references.
 * @returns portable internal reference.
 */
export function projectLink(spaceId: string, mountId: string | null, path = '', kind?: 'file' | 'directory'): string {
  return `#cantilune-project=${new URLSearchParams({ space: spaceId, mount: mountId ?? '', path, ...(kind === undefined ? {} : { kind }) })}`
}
/**
 * Read a project reference from a relative or resolved document link.
 * @param value - clicked link.
 * @returns a decoded reference, or null for a different/invalid address.
 */
export function parseProjectLink(value: string): { spaceId: string; mountId: string | null; path: string; kind?: 'file' | 'directory' } | null {
  const prefix = '#cantilune-project='
  const hash = value.startsWith('#') ? value : (() => {
    try { return new URL(value).hash } catch (error) { void error; return '' }
  })()
  if (!hash.startsWith(prefix)) return null
  const params = new URLSearchParams(hash.slice(prefix.length)), spaceId = params.get('space')
  const kind = params.get('kind')
  if (kind !== null && kind !== 'file' && kind !== 'directory') return null
  return !spaceId ? null : { spaceId, mountId: params.get('mount') || null, path: params.get('path') ?? '', ...(kind === null ? {} : { kind }) }
}
