/** Legacy project-query selector delegates to the shared authorized Project Graph service. */
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { snapshotJsonValue } from '@moonweaveai/cantilune-util-values'
import { ContentCapabilityError } from './content.ts'
import type { NativeProjectContext } from './projects.ts'
import type { CantiluneArguments } from './types.ts'

/**
 * Read the shared projection through the established project-query selector.
 * @param context - Shared graph provider and authenticated domain authority.
 * @param args - Legacy selector with a conservative byte budget derived from maxChars.
 * @param canRead - Current delegated visibility, intersected with source permissions.
 * @returns the shared graph protocol; graph revisions are never write preconditions.
 */
export async function readProjectGraph(context: NativeProjectContext, args: CantiluneArguments<'projectQuery'>,
  canRead: (id: string) => boolean): Promise<JsonValue> {
  if (args.projectId === undefined || args.filters !== undefined) throw new ContentCapabilityError('INVALID_ARGUMENT', 'Graph requires projectId and does not accept list filters')
  if (args.maxChars !== undefined && (!Number.isInteger(args.maxChars) || args.maxChars < 1024 || args.maxChars > 50000)) {
    throw new ContentCapabilityError('INVALID_ARGUMENT', 'maxChars must be 1024–50000')
  }
  const access = context.graphAccess?.(args.projectId) ?? { actorId: context.actorId,
    spaceId: context.spaceId, projectId: args.projectId, canRead,
    ...(context.graphSelectVersion === undefined ? {} : { selectVersion: context.graphSelectVersion }),
    ...(context.graphCanReadVersion === undefined ? {} : { canReadVersion: context.graphCanReadVersion }),
    ...(context.graphScopeKey === undefined ? {} : { scopeKey: context.graphScopeKey }) }
  const options = { limit: args.limit ?? 50, maxBytes: args.maxChars ?? 12000,
    ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
    ...(args.ifRevision === undefined ? {} : { ifRevision: args.ifRevision }) }
  const value = args.focus === undefined ? await context.graph.overview(access, options)
    : await context.graph.expand(access, { ...options, focus: args.focus, depth: 1 })
  const result = snapshotJsonValue<object>(value)
  if (result === undefined) throw new Error('Project Graph returned non-JSON navigation records')
  return result as JsonValue
}
