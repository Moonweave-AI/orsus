/** Registers live mounted projects as a versioned Data Tree source.
 * @module @moonweaveai/cantilune-data-files
 */
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/cantilune-space'
import type {} from '@moonweaveai/cantilune-workspace'
import type {} from '@moonweaveai/cantilune-data-tree'
import type {} from '@moonweaveai/cantilune-storage-domain'
import { FilesAdapter } from './adapter.ts'
import { fileDomainSpec } from './spec.ts'

/** Cordis plugin name. */
export const name = 'data-files'
/** Live authorization, mounted roots, persistent observations, and registry owner. */
export const inject = ['dataTree', 'spaceRegistry', 'workspaceRegistry', 'storageDomain']

/** Deployment-owned bounds on source reads and retained index growth. */
export interface Config {
  /** Maximum serialized index bytes, including retained base64 and mutation metadata. */
  maxIndexBytes: number
  /** Maximum directory entries inspected by one reconciliation scan. */
  maxDirectoryEntries: number
  /** Maximum direct children returned by one directory or history query. */
  maxListEntries: number
  /** Maximum whole-file bytes read or replaced in one operation. */
  maxReadBytes: number
  /** Maximum exact bytes retained from one file version. */
  maxRetainedFileBytes: number
  /** Maximum exact file bytes retained by this adapter across mounts. */
  maxRetainedBytes: number
  /** Maximum persistent identities, including tombstones. */
  maxObjects: number
  /** Maximum persistent immutable version observations. */
  maxVersions: number
  /** Maximum durable mutation intents and completed receipts. */
  maxReceipts: number
}
export const Config: z<Config> = z.object({
  maxIndexBytes: z.number().min(1).step(1).default(256 * 1024 * 1024),
  maxDirectoryEntries: z.number().min(1).step(1).default(20_000),
  maxListEntries: z.number().min(1).step(1).default(500),
  maxReadBytes: z.number().min(1).step(1).default(16 * 1024 * 1024),
  maxRetainedFileBytes: z.number().min(1).step(1).default(8 * 1024 * 1024),
  maxRetainedBytes: z.number().min(1).step(1).default(128 * 1024 * 1024),
  maxObjects: z.number().min(1).step(1).default(100_000),
  maxVersions: z.number().min(1).step(1).default(500_000),
  maxReceipts: z.number().min(1).step(1).default(100_000),
})

/**
 * Register the files source and drain its mutations before closing its domain.
 * @param ctx - owning plugin context.
 * @param config - validated deployment bounds.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const domain = await ctx.storageDomain.open(fileDomainSpec)
  const adapter = new FilesAdapter(ctx, config, domain)
  ctx.effect(() => {
    const remove = ctx.dataTree.register(adapter)
    return async () => { await remove(); await adapter.close() }
  })
}
