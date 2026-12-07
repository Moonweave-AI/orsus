/**
 * The `mcp-call` executor. It calls the tool `ctx.tools` already registered for a configured MCP server.
 * @module @moonweaveai/cantilune-experimental-automations/mcp-call
 */

import { publicToolName } from '@moonweaveai/cantilune-mcp-client'
import type { JsonValue } from './types.ts'
import type { ExternalAction, ExternalContext, ExternalExecutor } from './types.ts'

interface McpToolResult {
  readonly isError: boolean
  readonly text: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function aborted(): Error {
  return new Error('the MCP call was aborted; the remote outcome is uncertain')
}

function readText(value: unknown): McpToolResult {
  if (!isRecord(value) || typeof value.isError !== 'boolean' || !Array.isArray(value.content)) {
    throw new Error('the MCP tool returned an unreadable result')
  }
  const text = value.content.map((block: unknown) => {
    if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') return ''
    return block.text
  }).filter(part => part.length > 0).join('\n')
  return { isError: value.isError, text }
}

function readTools(value: unknown): { execute(input: {
  readonly callId: string
  readonly name: string
  readonly arguments: Readonly<Record<string, JsonValue>>
  readonly signal: AbortSignal
}): Promise<unknown> } | undefined {
  if (!isRecord(value) || typeof value.execute !== 'function') return undefined
  const execute = value.execute
  return {
    execute(input) {
      const result: unknown = execute.call(value, input)
      return Promise.resolve(result)
    },
  }
}

async function executeMcpCall(action: ExternalAction, context: ExternalContext, lookup: () => unknown): Promise<string> {
  if (action.kind !== 'mcp-call') throw new Error(`expected an mcp-call action, received '${action.kind}'`)
  if (context.signal.aborted) throw aborted()
  const tools = readTools(lookup())
  if (tools === undefined) throw new Error('ctx.tools is not available')
  const name = publicToolName(action.server, action.tool)
  const result = await tools.execute({
    callId: `automation:${context.runId}:${name}`,
    name,
    arguments: action.args,
    signal: context.signal,
  })
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the call is awaited.
  if (context.signal.aborted) throw aborted()
  const parsed = readText(result)
  if (parsed.isError) throw new Error(parsed.text.length > 0 ? parsed.text : 'the MCP tool failed')
  return parsed.text
}

/**
 * Build the executor the plugin registers for `mcp-call`.
 * The lookup runs at each call, so an MCP server that connects later is still found.
 * @param lookup - reads the current `ctx.tools` value.
 * @returns the executor.
 */
export function createMcpCallExecutor(lookup: () => unknown): ExternalExecutor {
  return {
    run(action, context) {
      return executeMcpCall(action, context, lookup)
    },
  }
}
