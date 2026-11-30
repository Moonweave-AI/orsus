/**
 * Knowledge kinds on the workspace domain: `doc`, `file`, `tab`, `notice`, and `comment`, with the doc, file, tab, notice,
 * and comment actions of the design lab.
 * @module @moonweaveai/dsh-experimental-workspace-knowledge
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { systemClock } from '@moonweaveai/dsh-util-time'
import type {} from '@moonweaveai/dsh-experimental-workspace-domain'
import type {} from '@moonweaveai/dsh-space'
import type {} from '@moonweaveai/dsh-storage-domain'
import { WorkspaceId } from '@moonweaveai/dsh-workspace'
import { registerComments } from './comments.ts'
import { registerDocs } from './docs.ts'
import { registerFiles } from './files.ts'
import type { KnowledgeLimits, KnowledgePorts } from './ports.ts'
import { workspaceKnowledgeSpec } from './schema.ts'

export * from './schema.ts'
export { DOC_KIND, docRev, fileReferencesOf, isDoc, registerDocs } from './docs.ts'
export { ATTACHMENT_KIND, COMMENT_KIND, commentRev, registerComments, resolveAnchors } from './comments.ts'
export { FILE_KIND, TAB_KIND, NOTICE_KIND, kindOfName, registerFiles } from './files.ts'
export type { KnowledgeLimits, KnowledgePorts } from './ports.ts'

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
  const ports: KnowledgePorts = {
    space: ctx.spaceRegistry,
    domain,
    now: () => systemClock.now().getTime(),
    rootOf: (spaceId) => {
      const workspaceId = ctx.spaceRegistry.getSpace(spaceId)?.mountWorkspaceId
      return workspaceId == null ? undefined : ctx.get('workspaceRegistry')?.get(WorkspaceId(workspaceId))?.path
    },
    limits: config,
  }
  ctx.effect(function* () {
    yield () => domain.close()
    yield registerDocs(ctx.workspaceDomain, ports)
    yield registerComments(ctx.workspaceDomain, ports)
    yield registerFiles(ctx.workspaceDomain, ports)
  }, 'workspace-knowledge')
}
