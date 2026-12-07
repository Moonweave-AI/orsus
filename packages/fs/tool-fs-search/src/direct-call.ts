/** Shared top-level-call post-policy selection for search result spill. @module dsh-tool-fs-search/direct-call */

import type { Context } from '@moonweaveai/cordis'
import type { ContentBlock } from '@moonweaveai/cantilune-llm'
import type { PostToolDecision, ToolDefinition, ToolExecution, ToolExecutionResult } from '@moonweaveai/cantilune-tools'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

/**
 * Return the accepted canonical value only when this tool still owns a direct
 * successful top-level call and no downstream policy replaced either projection.
 * @param ctx - the tool plugin context used to resolve the live scoped owner.
 * @param tool - the exact registered definition whose value may be projected.
 * @param exec - the completed execution identity.
 * @param result - the canonical result before post-policy decisions are applied.
 * @param decision - the composed downstream post-policy decision.
 * @returns the canonical value to project, or `undefined` when spill must defer.
 */
function acceptedDirectCallValue(
  ctx: Context,
  tool: ToolDefinition,
  exec: ToolExecution,
  result: ToolExecutionResult,
  decision: PostToolDecision,
): JsonValue | undefined {
  if (decision.kind !== 'accept' || decision.content !== undefined || Object.hasOwn(decision, 'value')
    || exec.parent !== undefined || exec.name !== tool.name || result.isError
    || ctx.tools.get(exec.name, exec.agent) !== tool) return undefined
  return result.value
}

/**
 * Register one read-only search tool and replace the content of its accepted oversized direct-call results.
 * @param ctx - the tool plugin context that owns both registrations.
 * @param tool - search definition, attested as a read.
 * @param overflowContent - content for an accepted canonical value over the inline cap, or `undefined` to keep the decision.
 */
export function registerSearchTool(
  ctx: Context,
  tool: ToolDefinition,
  overflowContent: (value: JsonValue, exec: ToolExecution) => Promise<ContentBlock[] | undefined>,
): void {
  ctx.tools.register(tool)
  ctx.tools.attestEffect(tool, { plugin: '@moonweaveai/cantilune-tool-fs-search', effect: 'read', kind: 'search' })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const value = acceptedDirectCallValue(ctx, tool, exec, result, decision)
    if (value === undefined) return decision
    const content = await overflowContent(value, exec)
    if (content === undefined) return decision
    return {
      kind: 'accept',
      content,
      ...decision.additionalContexts !== undefined ? { additionalContexts: decision.additionalContexts } : {},
    }
  })
}
