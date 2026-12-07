/**
 * Host plugin for the Session right-sidebar workbench: registers authenticated HTTP routes
 * for workspace-confined file edits, Git status/diff/actions, and Browser preview proxying.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-client-connection'
import type {} from '@moonweaveai/cantilune-subprocess'
import { handleWorkbenchEnvironment, handleWorkbenchEnvironmentList, handleWorkbenchEnvironmentRead } from './environment.ts'
import { handleWorkbenchFile } from './files.ts'
import { handleWorkbenchGitAct, handleWorkbenchGitDiff, handleWorkbenchGitStatus } from './git.ts'
import {
  WORKBENCH_ENVIRONMENT_LIST_PATH,
  WORKBENCH_ENVIRONMENT_PATH,
  WORKBENCH_ENVIRONMENT_READ_PATH,
  WORKBENCH_FILE_PATH,
  WORKBENCH_GIT_ACT_PATH,
  WORKBENCH_GIT_DIFF_PATH,
  WORKBENCH_GIT_STATUS_PATH,
  WORKBENCH_PROXY_PATH,
} from './paths.ts'
import { handleWorkbenchProxy } from './proxy.ts'

export { confinePath, PathConfinementError, resolveSessionCwd, type ConfinedPath } from './cwd.ts'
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
export type * from './types.ts'

/** Required Host services: authenticated HTTP route registration and managed subprocesses. */
export const inject = ['connection', 'subprocess']

/**
 * Mount the Session workbench Host HTTP routes.
 * @param ctx - Host Cordis context.
 */
export function apply(ctx: Context): void {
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
