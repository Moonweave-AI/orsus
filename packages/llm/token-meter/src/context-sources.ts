/**
 * Attribution of request content to the source a person can recognize: MCP
 * servers' tools, skills, and instruction files. Every figure uses the meter's
 * fixed heuristic.
 *
 * @module @moonweaveai/orsus-token-meter/context-sources
 */

import type { Message } from '@moonweaveai/orsus-llm'
import type { EpochHeader } from '@moonweaveai/orsus-session'
import { CHARS_PER_TOKEN, estimateToolTokens } from './estimate.ts'
import type { ContextEntry } from './projection.ts'

/** The heading each instruction-file section of a workspace-instructions message starts with. */
const INSTRUCTION_HEADING = /^(?:Instructions|Additional instructions|Updated instructions) from: (.+)$/gm

/** Name shown for a published MCP tool: `mcp__<server>__<tool>` reads as `server · tool`. */
function mcpToolName(published: string): string | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(published)
  return match === null ? undefined : `${match[1]} · ${match[2]}`
}

/**
 * Split the tool schemas of a request envelope into MCP and other tools.
 * @param header - canonical envelope.
 * @returns active and deferred MCP tools by name, and the deferred price of the other tools.
 */
export function attributeTools(
  header: EpochHeader,
): { mcpTools: ContextEntry[]; deferredMcpTools: ContextEntry[]; deferredSystemTokens: number } {
  const mcpTools: ContextEntry[] = []
  const deferredMcpTools: ContextEntry[] = []
  let deferredSystemTokens = 0
  for (const tool of header.tools ?? []) {
    const tokens = estimateToolTokens(tool)
    const name = mcpToolName(tool.name)
    if (name !== undefined) (tool.deferLoading === true ? deferredMcpTools : mcpTools).push({ name, tokens })
    else if (tool.deferLoading === true) deferredSystemTokens += tokens
  }
  return { mcpTools, deferredMcpTools, deferredSystemTokens }
}

/** Price each file section of a workspace-instructions message. */
function instructionFiles(text: string): ContextEntry[] {
  const headings = [...text.matchAll(INSTRUCTION_HEADING)]
  return headings.map((heading, index) => ({
    name: String(heading[1]),
    tokens: Math.ceil(((headings[index + 1]?.index ?? text.length) - heading.index) / CHARS_PER_TOKEN),
  }))
}

/** The `{name, description}` entries a skill catalog source records; an unreadable record names none. */
function catalogEntries(source: object): ContextEntry[] {
  const entries: unknown = 'entries' in source ? source.entries : undefined
  if (!Array.isArray(entries)) return []
  return entries.flatMap((entry: unknown) => (
    typeof entry === 'object' && entry !== null && 'name' in entry && typeof entry.name === 'string'
      && 'description' in entry && typeof entry.description === 'string'
      ? [{ name: entry.name, tokens: Math.ceil((entry.name.length + entry.description.length) / CHARS_PER_TOKEN) }]
      : []
  ))
}

/**
 * Attribute one surface message to skills or instruction files.
 * @param message - model-visible message.
 * @returns its kind and named shares, or undefined for conversation content.
 */
export function attributeMessage(
  message: Message,
): { kind: 'skills' | 'memory'; entries: ContextEntry[] } | undefined {
  if (message.role !== 'user') return undefined
  const source: { kind: string } = message.source
  const text = message.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
  if (source.kind === 'skill-catalog') return { kind: 'skills', entries: catalogEntries(source) }
  if (source.kind === 'skill-invocation' && 'name' in source && typeof source.name === 'string') {
    return { kind: 'skills', entries: [{ name: source.name, tokens: Math.ceil(text.length / CHARS_PER_TOKEN) }] }
  }
  if (source.kind === 'agent-instructions') return { kind: 'memory', entries: instructionFiles(text) }
  return undefined
}
