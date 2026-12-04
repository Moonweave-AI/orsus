/** The production file tools over the real local file system, mounted into a taint test Host. */

import type { Context } from '@moonweaveai/cordis'
import LocalSubprocessRuntime from '@moonweaveai/dsh-subprocess-local'
import * as ToolFs from '@moonweaveai/dsh-tool-fs'
import * as ToolFsSearch from '@moonweaveai/dsh-tool-fs-search'
import * as ToolStrReplaceEditor from '@moonweaveai/dsh-tool-str-replace-editor'

/**
 * Mount `read`, `write`, `edit`, `grep`, `glob`, and `str_replace_editor`.
 * @param ctx - the Host context, before the taint plugin loads.
 * */
export async function mountFileTools(ctx: Context): Promise<void> {
  if (ctx.get('subprocess') === undefined) await ctx.plugin(LocalSubprocessRuntime)
  await ctx.plugin(ToolFs)
  await ctx.plugin(ToolFsSearch, { sampleOverCapGlobResults: true })
  await ctx.plugin(ToolStrReplaceEditor)
}
