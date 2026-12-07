/** Project Graph queries bound to current Agent identity and work scope. */
import type ProjectGraph from '@moonweaveai/cantilune-project-graph'
import type { ProjectGraphAccess } from '@moonweaveai/cantilune-project-graph'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/cantilune-util-values'
import type { CantiluneExecution } from './types.ts'

/** Trusted current authorization factory; model arguments never supply identity or work scope. */
export interface NativeGraphContext {
  readonly graph: Pick<ProjectGraph, 'overview' | 'expand' | 'path' | 'inspect' | 'changes' | 'executionNext' | 'checkpoint'>
  readonly access: (spaceId: string, projectId: string, write: boolean) => ProjectGraphAccess
}
/** Graph callbacks consumed by native Agent tools. */
export type NativeGraphExecution = Pick<CantiluneExecution, 'projectGraphOverview' | 'projectGraphExpand' | 'projectGraphPath'
  | 'projectGraphInspect' | 'projectGraphChanges' | 'projectExecutionNext' | 'projectCheckpoint'>

function json(value: unknown): JsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new Error('Project Graph result is not lossless JSON')
  return result as JsonValue
}
/**
 * Bind navigation and metadata checkpoints without introducing domain mutation authority.
 * @param context - Shared graph service and live Host authorization.
 * @returns graph operations retaining strict Session-scoped access.
 */
export function createNativeGraphExecution(context: NativeGraphContext): NativeGraphExecution {
  return {
    async projectGraphOverview(args, signal) {
      signal.throwIfAborted()
      return json(await context.graph.overview(context.access(args.spaceId, args.projectId, false), args))
    },
    async projectGraphExpand(args, signal) {
      signal.throwIfAborted()
      return json(await context.graph.expand(context.access(args.spaceId, args.projectId, false), args))
    },
    async projectGraphPath(args, signal) {
      signal.throwIfAborted()
      return json(await context.graph.path(context.access(args.spaceId, args.projectId, false), args))
    },
    async projectGraphInspect(args, signal) {
      signal.throwIfAborted()
      return json(await context.graph.inspect(context.access(args.spaceId, args.projectId, false), args))
    },
    async projectGraphChanges(args, signal) {
      signal.throwIfAborted()
      return json(await context.graph.changes(context.access(args.spaceId, args.projectId, false), args))
    },
    async projectExecutionNext(args, signal) {
      signal.throwIfAborted()
      return json(await context.graph.executionNext(context.access(args.spaceId, args.projectId, false), args))
    },
    async projectCheckpoint(args, signal) {
      signal.throwIfAborted()
      return json(await context.graph.checkpoint(context.access(args.spaceId, args.projectId, args.checkpointId === undefined), args))
    },
  }
}
