/**
 * Host plugin for the Session right-sidebar workbench: registers authenticated HTTP routes
 * for workspace-confined file edits, Git status/diff/actions, and Browser preview proxying, and provides
 * capture and restore of Session workspace files.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-connection'
import type {} from '@moonweaveai/orsus-subprocess'
import { WorkbenchConfig, type WorkbenchConfigInput } from './config.ts'
import { handleWorkbenchEnvironment, handleWorkbenchEnvironmentList, handleWorkbenchEnvironmentRead } from './environment.ts'
import { handleWorkbenchFile } from './files.ts'
import { handleWorkbenchGitAct, handleWorkbenchGitDiff, handleWorkbenchGitStatus } from './git.ts'
import {
  WORKBENCH_CONFIG_PATH,
  WORKBENCH_ENVIRONMENT_LIST_PATH,
  WORKBENCH_ENVIRONMENT_PATH,
  WORKBENCH_ENVIRONMENT_READ_PATH,
  WORKBENCH_FILE_PATH,
  WORKBENCH_GIT_ACT_PATH,
  WORKBENCH_GIT_DIFF_PATH,
  WORKBENCH_GIT_STATUS_PATH,
  WORKBENCH_PROXY_PATH,
  WORKBENCH_SNAPSHOT_MATCH_PATH,
  WORKBENCH_WORKTREE_PATH,
} from './paths.ts'
import { handleWorkbenchProxy } from './proxy.ts'
import { handleWorkbenchWorktree } from './worktree.ts'
import { createSessionSnapshots, handleWorkbenchSnapshotMatch } from './snapshots.ts'

export {
  confinePath, PathConfinementError, resolveProjectSessionCwd, resolveRecordedSessionCwd, resolveSessionCwd, type ConfinedPath,
} from './cwd.ts'
export { handleWorkbenchWorktree } from './worktree.ts'
export {
  EnvironmentAccessError,
  EnvironmentWorkspace,
  executeEnvironmentFileOp,
  handleWorkbenchEnvironment,
  handleWorkbenchEnvironmentList,
  handleWorkbenchEnvironmentRead,
  MAX_ENVIRONMENT_FILE_BYTES,
  resolveSessionWorld,
  type SessionWorld,
} from './environment.ts'
export { executeWorkbenchFileOp, handleWorkbenchFile } from './files.ts'
export {
  buildUntrackedDiff,
  handleWorkbenchGitAct,
  handleWorkbenchGitDiff,
  handleWorkbenchGitStatus,
  parseNumstatZ,
  parsePorcelainV2Status,
  parseUnifiedDiff,
  type GitNumstatEntry,
  type ParsedPorcelainStatus,
} from './git.ts'
export { handleWorkbenchProxy, injectBaseHref } from './proxy.ts'
export * from './paths.ts'
export {
  createSessionSnapshots,
  type SessionSnapshotCapture,
  type SessionSnapshotFailure,
  type SessionSnapshotFailureCode,
  type SessionSnapshotId,
  type SessionSnapshotLimits,
  type SessionSnapshotMatch,
  type SessionSnapshotRestore,
  type SessionSnapshots,
} from './snapshots.ts'
export type { WorkbenchConfigInput } from './config.ts'
export type * from './types.ts'

/** Required Host services: authenticated HTTP route registration and managed subprocesses. */
export const inject = ['connection', 'subprocess']

/**
 * Mount the Session workbench Host HTTP routes and provide `ctx.sessionSnapshots`.
 * @param ctx - Host Cordis context.
 * @param config - settings of {@link WorkbenchConfig}.
 */
export function apply(ctx: Context, config: WorkbenchConfigInput = {}): void {
  // A bad value fails the plugin at load.
  const settings = WorkbenchConfig.parse(config)
  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_CONFIG_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: () => Promise.resolve(Response.json(settings)),
  }), 'session-workbench: /api/workbench.config')

  ctx.provide('sessionSnapshots', createSessionSnapshots(ctx))

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_FILE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleWorkbenchFile(request, ctx),
  }), 'session-workbench: /api/workbench.file')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_GIT_STATUS_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => handleWorkbenchGitStatus(request, ctx),
  }), 'session-workbench: /api/workbench.git.status')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_GIT_DIFF_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => handleWorkbenchGitDiff(request, ctx),
  }), 'session-workbench: /api/workbench.git.diff')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_GIT_ACT_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: request => handleWorkbenchGitAct(request, ctx),
  }), 'session-workbench: /api/workbench.git.act')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_SNAPSHOT_MATCH_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => handleWorkbenchSnapshotMatch(request, ctx),
  }), 'session-workbench: /api/workbench.snapshot.match')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_WORKTREE_PATH,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: request => handleWorkbenchWorktree(request, ctx),
  }), 'session-workbench: /api/workbench.worktree')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_PROXY_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => handleWorkbenchProxy(request),
  }), 'session-workbench: /api/workbench.proxy')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_ENVIRONMENT_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => Promise.resolve(handleWorkbenchEnvironment(request, ctx)),
  }), 'session-workbench: /api/workbench.environment')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_ENVIRONMENT_LIST_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => handleWorkbenchEnvironmentList(request, ctx),
  }), 'session-workbench: /api/workbench.environment.list')

  ctx.effect(() => ctx.connection.fetch.register({
    path: WORKBENCH_ENVIRONMENT_READ_PATH,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: request => handleWorkbenchEnvironmentRead(request, ctx),
  }), 'session-workbench: /api/workbench.environment.read')
}
