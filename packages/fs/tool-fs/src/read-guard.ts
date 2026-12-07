/**
 * In-process enforcement of the calling Session's read denial for model-facing file tools.
 * @module @moonweaveai/cantilune-tool-fs/src/read-guard
 */

import type { Context } from '@moonweaveai/cordis'
import { FsError } from '@moonweaveai/cantilune-fs'
import type { FsTarget } from '@moonweaveai/cantilune-fs'
import { isReadDenied } from '@moonweaveai/cantilune-sandbox'
import type {} from '@moonweaveai/cantilune-sandbox-policy'
import type { ToolExecution } from '@moonweaveai/cantilune-tools'

/**
 * Refuse a target the calling Session must not read, before any I/O reveals
 * whether it exists. Mutations are refused too, in every sandbox mode.
 * @param ctx - the plugin context providing `fs` and the optional sandbox policy.
 * @param exec - the current tool execution, including the owning Agent.
 * @param target - the resolved target.
 * @throws FsError `FS_SANDBOX_DENIED` for a protected Host path.
 */
export function assertSessionMayAccess(ctx: Context, exec: ToolExecution, target: FsTarget): void {
  if (exec.agent === undefined) return
  const deny = ctx.get('sandboxPolicy')?.fileReadDenyOf(exec.agent.session)
  if (deny !== undefined && isReadDenied(ctx.fs.processPath(target), deny)) {
    throw new FsError(
      `cannot access "${target.displayPath}": this Session may not access Harness secret or state files`,
      'FS_SANDBOX_DENIED',
    )
  }
}
