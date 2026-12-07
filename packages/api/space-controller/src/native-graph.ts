/** Project Graph access derives from the same live authority as native content and task operations. */
import type { Context } from '@moonweaveai/cordis'
import { createNativeGraphExecution } from '@moonweaveai/cantilune-cantilune-tools'
import type { NativeGraphExecution } from '@moonweaveai/cantilune-cantilune-tools'
import type { ProjectGraphAccess } from '@moonweaveai/cantilune-project-graph'
import { SpaceStateError } from '@moonweaveai/cantilune-space'

/** Trusted current Session access; callbacks recheck revocation and work-set membership. */
export interface NativeGraphAuthority {
  readonly spaceId: string
  readonly actorId: string
  readonly scopeKey: string
  readonly assertCurrent: () => void
  /** Validate shared reviewer authority only within one synchronous graph projection. */
  readonly withObservation?: <T>(read: () => T) => T
  readonly assertRead: (pageId: string) => void
  readonly selectVersion: (pageId: string) => string | undefined
  readonly canReadVersion: (pageId: string, revisionId: string) => boolean
  readonly assertWrite: (pageId: string) => void
}
/**
 * Supply shared project queries with current Session-scoped authorization.
 * @param ctx - Project Graph provider.
 * @param authority - Current identity and delegated scope.
 * @returns graph operations plus the authorization factory used by legacy project navigation.
 */
export function nativeGraphCapabilities(ctx: Context, authority: NativeGraphAuthority): {
  execution: NativeGraphExecution
  access: (projectId: string) => ProjectGraphAccess
} {
  const access = (projectId: string): ProjectGraphAccess => {
    authority.assertCurrent(); authority.assertRead(projectId)
    const test = (pageId: string, write: boolean): boolean => {
      authority.assertCurrent()
      try {
        if (ctx.spaceRegistry.getPage(pageId)?.spaceId !== authority.spaceId) return false
        if (write) authority.assertWrite(pageId)
        else authority.assertRead(pageId)
        return true
      } catch (error) {
        if (error instanceof SpaceStateError && (error.code === 'page/forbidden' || error.code === 'page/not-found')) return false
        throw error
      }
    }
    return { spaceId: authority.spaceId, projectId, actorId: authority.actorId, scopeKey: authority.scopeKey,
      canRead: id => test(id, false),
      selectVersion: (id) => { authority.assertCurrent(); return authority.selectVersion(id) },
      canReadVersion: (id, revision) => { authority.assertCurrent(); return test(id, false) && authority.canReadVersion(id, revision) },
      canWrite: id => test(id, true),
      withObservation: (read) => {
        let active = true
        const readable = new Map<string, { value: boolean }>(), writable = new Map<string, { value: boolean }>()
        const selected = new Map<string, { value: string | undefined }>(), versions = new Map<string, { value: boolean }>()
        const clear = (): void => { readable.clear(); writable.clear(); selected.clear(); versions.clear() }
        const offSpace = ctx.on('space/changed', ({ spaceId }) => { if (spaceId === authority.spaceId) clear() })
        const offSession = ctx.on('session/event', clear)
        const offService = ctx.on('internal/service', clear)
        const memo = <T>(cache: Map<string, { value: T }>, key: string, resolve: () => T): T => {
          if (!active) throw new SpaceStateError('page/forbidden', 'The synchronous graph authorization scope has ended.')
          authority.assertCurrent()
          const retained = cache.get(key)
          if (retained !== undefined) return retained.value
          const value = resolve(); cache.set(key, { value }); return value
        }
        const project = (): ReturnType<typeof read> => read({ spaceId: authority.spaceId, projectId,
          actorId: authority.actorId, scopeKey: authority.scopeKey,
          canRead: id => memo(readable, id, () => test(id, false)),
          canWrite: id => memo(writable, id, () => test(id, true)),
          selectVersion: id => memo(selected, id, () => authority.selectVersion(id)),
          canReadVersion: (id, revision) => memo(versions, JSON.stringify([id, revision]),
            () => test(id, false) && authority.canReadVersion(id, revision)) })
        try { return authority.withObservation === undefined ? project() : authority.withObservation(project) } finally {
          active = false; offService(); offSession(); offSpace(); clear()
        }
      } }
  }
  return { access, execution: createNativeGraphExecution({ graph: ctx.projectGraph, access: (spaceId, projectId, write) => {
    if (spaceId !== authority.spaceId) throw new SpaceStateError('page/forbidden', 'The graph belongs to another logical space')
    if (write) authority.assertWrite(projectId)
    return access(projectId)
  } }) }
}
