/**
 * Knowledge kinds on the workspace domain: `doc`, `file`, `tab`, `notice`, and `comment`, with the doc, file, tab, notice,
 * and comment actions of the design lab.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { EntityId, type EntityPatch } from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-storage-domain'
import { WorkspaceId } from '@moonweaveai/orsus-workspace'
import { COMMENT_KIND, commentRev, registerComments } from './comments.ts'
import { docSpaceLockKey, reconcileSpaceDatabasesFromLedger, registerDb } from './db.ts'
import { DOC_KIND, docRev, isDoc, isResidentPersonaPage, registerDocs } from './docs.ts'
import { mountFiles } from './files.ts'
import type { KnowledgeLimits, KnowledgePorts, KnowledgeResidentPort } from './ports.ts'
import { workspaceKnowledgeSpec } from './schema.ts'

export * from './schema.ts'
export {
  DOC_ASSET_KIND, SYNCED_BLOCK_KIND, flattenNestedBlocksText, isPublicIpAddress, normalizeNestedBlocks, registerDocBlocks, unfurlWebUrl,
  type NestedDocBlock, type NestedDocTab, type UnfurlDnsLookup, type UnfurlOptions, type UnfurlResult,
} from './blocks.ts'
export {
  extractDocumentPreview, extractZipTextEntries,
  type DocumentAssetPreview, type PreviewSheet, type PreviewSlide,
} from './office-preview.ts'
export { DOC_KIND, docRev, fileReferencesOf, isDoc, isResidentPersonaPage, registerDocs, taskReferencesOf } from './docs.ts'
export { DEFAULT_DB_SCHEMA, DEFAULT_DB_VIEWS, readDocDb, reconcileSpaceDatabasesFromLedger, registerDb, type DocDbPayload } from './db.ts'
export { ATTACHMENT_KIND, COMMENT_KIND, commentRev, registerComments, resolveAnchors } from './comments.ts'
export { FILE_KIND, TAB_KIND, NOTICE_KIND, kindOfName, mountFiles, registerFiles, type FilesRegistration } from './files.ts'
export { spaceActorId, type KnowledgeLimits, type KnowledgePorts } from './ports.ts'

/** Cordis plugin name. */
export const name = 'workspace-knowledge'

/** Cordis injected services. */
export const inject = ['storageDomain', 'spaceRegistry', 'workspaceDomain']

/** Configuration of the knowledge kinds. */
export type Config = KnowledgeLimits

/** Config input as written in cordis.yml. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  maxInlineBytes: z.number().step(1).min(1).default(1_500_000),
  fileScanLimit: z.number().step(1).min(1).default(5000),
  trashDirectory: z.string().default('.dsh-trash'),
})

const FILE_SYNC_REASONS = new Set(['mount-attached', 'mount-detached', 'mount-changed', 'space-created'])

/**
 * Open the knowledge storage domain and register every kind and action on `ctx.workspaceDomain`.
 * @param ctx - Host context.
 * @param config - validated settings.
 * @returns after the domain opened and the registrations are in place.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  if (!/^\.[A-Za-z0-9._-]+$/.test(config.trashDirectory)) {
    throw new Error(`workspace-knowledge trashDirectory '${config.trashDirectory}' must be one hidden directory name such as .dsh-trash`)
  }
  const domain = await ctx.storageDomain.open(workspaceKnowledgeSpec)
  const deleteGuardDepth = new Map<string, number>()
  const deferredDbReconcile = new Set<string>()
  let flushDeferredReconcile: ((spaceId: string) => void) | undefined
  const ports: KnowledgePorts = {
    space: ctx.spaceRegistry,
    domain,
    get residents(): KnowledgeResidentPort | undefined {
      const raw: unknown = ctx.get('residents' as string)
      if (typeof raw !== 'object' || raw === null || !('get' in raw) || typeof raw.get !== 'function') return undefined
      return raw as KnowledgeResidentPort
    },
    now: () => systemClock.now().getTime(),
    rootOf: (spaceId) => {
      const resolved = ctx.get('spaceRoot')?.resolveDirSync(spaceId)
      if (resolved !== undefined) return resolved
      const workspaceId = ctx.spaceRegistry.getSpace(spaceId)?.mountWorkspaceId
      return workspaceId == null ? undefined : ctx.get('workspaceRegistry')?.get(WorkspaceId(workspaceId))?.path
    },
    beginDeleteRollbackGuard: (spaceId) => {
      deleteGuardDepth.set(spaceId, (deleteGuardDepth.get(spaceId) ?? 0) + 1)
      let done = false
      const release = (shouldFlush: boolean): void => {
        if (done) return
        done = true
        const next = (deleteGuardDepth.get(spaceId) ?? 1) - 1
        if (next <= 0) {
          deleteGuardDepth.delete(spaceId)
          const hadDeferred = deferredDbReconcile.delete(spaceId)
          if (shouldFlush && hadDeferred) flushDeferredReconcile?.(spaceId)
        } else {
          deleteGuardDepth.set(spaceId, next)
        }
      }
      return {
        commit: () => { release(true) },
        rollback: () => { release(false) },
      }
    },
    limits: config,
  }
  ctx.effect(function* () {
    let disposed = false
    const isDisposed = (): boolean => disposed
    const dbSyncChains = new Map<string, Promise<void>>()
    const fileSyncChains = new Map<string, Promise<void>>()
    yield () => {
      disposed = true
      return Promise.all([...dbSyncChains.values(), ...fileSyncChains.values()]).then(() => domain.close())
    }
    yield registerDocs(ctx.workspaceDomain, ports)
    yield registerDb(ctx.workspaceDomain, ports)
    yield registerComments(ctx.workspaceDomain, ports)
    const files = mountFiles(ctx.workspaceDomain, ports)
    yield files.dispose
    const triggerFileSync = (spaceId: string): void => {
      const prev = fileSyncChains.get(spaceId) ?? Promise.resolve()
      const next = prev.then(async () => {
        if (disposed) return
        await files.syncSpace(spaceId)
      }).catch(() => {
        // Background startup, mount, or fs-touch sync is best-effort; callers can still invoke syncFiles explicitly.
      })
      fileSyncChains.set(spaceId, next)
    }
    const ensureAndSyncSpace = (spaceId: string): void => {
      const spaceRoot = ctx.get('spaceRoot')
      if (spaceRoot !== undefined && spaceRoot.canAutoMount() && spaceRoot.peek(spaceId) === undefined) {
        const prev = fileSyncChains.get(spaceId) ?? Promise.resolve()
        const next = prev.then(async () => {
          if (disposed) return
          await spaceRoot.ensure(spaceId)
          if (!isDisposed()) await files.syncSpace(spaceId)
        }).catch(() => {
          // Best-effort auto-mount and initial sync; explicit syncFiles remains authoritative.
        })
        fileSyncChains.set(spaceId, next)
        return
      }
      if (ports.rootOf(spaceId) !== undefined) triggerFileSync(spaceId)
    }
    const scheduleDbReconcile = (spaceId: string): void => {
      const prev = dbSyncChains.get(spaceId) ?? Promise.resolve()
      const next = prev.then(() => Promise.resolve()).then(async () => {
        if (disposed) return
        const dbPatches = await ctx.workspaceDomain.withEntityLock(
          docSpaceLockKey(spaceId),
          () => reconcileSpaceDatabasesFromLedger(ports, spaceId),
        )
        if (!isDisposed() && dbPatches.length > 0) ctx.workspaceDomain.announce(spaceId, dbPatches)
      }).catch(() => {
        // Best-effort ledger-to-db projection; explicit db actions remain authoritative.
      })
      dbSyncChains.set(spaceId, next)
    }
    flushDeferredReconcile = scheduleDbReconcile
    yield () => { flushDeferredReconcile = undefined }
    yield ctx.on('space-fs/touched', ({ spaceId }) => {
      if (disposed) return
      if (ports.rootOf(spaceId) !== undefined) triggerFileSync(spaceId)
    })
    yield ctx.on('space/changed', ({ spaceId, reason }) => {
      const patches: EntityPatch[] = []
      const pages = ports.space.listPages(spaceId)
      for (const page of pages) {
        if (isDoc(page) && !isResidentPersonaPage(ports, page.id)) {
          const metaRev = ports.domain.table('doc_meta').get(page.id)?.rev ?? 0
          const dbRev = ports.domain.table('doc_db').get(page.id)?.rev ?? 0
          patches.push({ kind: DOC_KIND, id: EntityId(page.id), rev: Math.max(docRev(page), metaRev, dbRev), op: 'put' })
        }
        if (page.lifecycle !== 'purged') {
          for (const comment of ports.space.listComments(page.id)) {
            if (comment.deletedAt !== null) continue
            const movedRev = ports.domain.table('comment_anchor').get(comment.id)?.rev ?? 0
            patches.push({ kind: COMMENT_KIND, id: EntityId(comment.id), rev: Math.max(commentRev(comment), movedRev), op: 'put' })
          }
        }
      }
      if (patches.length > 0) ctx.workspaceDomain.announce(spaceId, patches)
      if ((deleteGuardDepth.get(spaceId) ?? 0) > 0) deferredDbReconcile.add(spaceId)
      else scheduleDbReconcile(spaceId)
      if (reason === 'space-created') ensureAndSyncSpace(spaceId)
      else if (FILE_SYNC_REASONS.has(reason)) triggerFileSync(spaceId)
    })
    for (const space of ports.space.listSpaces()) {
      if (!space.deleted) ensureAndSyncSpace(space.id)
    }
  }, 'workspace-knowledge')
}
