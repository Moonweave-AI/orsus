/**
 * Attribution of request content to the source a person can recognize: MCP
 * servers' tools, skills, and instruction files. Every figure uses the meter's
 * fixed heuristic.
 *
 * @module @moonweaveai/orsus-token-meter/context-sources
 */

import type { Message } from '@moonweaveai/orsus-llm'
import type { EpochHeader } from '@moonweaveai/orsus-session'
import { estimateTextTokens, estimateToolTokens } from './estimate.ts'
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
    tokens: estimateTextTokens(text.slice(heading.index, headings[index + 1]?.index ?? text.length)),
  }))
}

/** The `{name, description}` entries a skill catalog source records; an unreadable record names none. */
function catalogEntries(source: object): ContextEntry[] {
  const entries: unknown = 'entries' in source ? source.entries : undefined
  if (!Array.isArray(entries)) return []
  return entries.flatMap((entry: unknown) => (
    typeof entry === 'object' && entry !== null && 'name' in entry && typeof entry.name === 'string'
      && 'description' in entry && typeof entry.description === 'string'
      ? [{ name: entry.name, tokens: estimateTextTokens(entry.name + entry.description) }]
      : []
  ))
}

/** The text of the memory sections a runtime-context snapshot records. */
function memorySections(source: object): string {
  const sections: unknown = 'sections' in source ? source.sections : undefined
  if (!Array.isArray(sections)) return ''
  return sections.map((section: unknown) => (
    typeof section === 'object' && section !== null && 'name' in section && typeof section.name === 'string'
      && section.name.startsWith('memory') && 'text' in section && typeof section.text === 'string'
      ? section.text
      : ''
  )).join('')
}

/**
 * Attribute one surface message to skills, memory, or instruction files.
 * @param message - model-visible message.
 * @returns its kind and named shares, or undefined for conversation content. `tokens` is set when only
 *   part of the message belongs to the kind; otherwise the whole message does.
 */
export function attributeMessage(
  message: Message,
): { kind: 'skills' | 'memory'; entries: ContextEntry[]; tokens?: number } | undefined {
  if (message.role !== 'user') return undefined
  const source: { kind: string } = message.source
  const text = message.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
  if (source.kind === 'skill-catalog') return { kind: 'skills', entries: catalogEntries(source) }
  if (source.kind === 'skill-invocation' && 'name' in source && typeof source.name === 'string') {
    return { kind: 'skills', entries: [{ name: source.name, tokens: estimateTextTokens(text) }] }
  }
  if (source.kind === 'agent-instructions') return { kind: 'memory', entries: instructionFiles(text) }
  if (source.kind === 'memory-recall') return { kind: 'memory', entries: [] }
  if (source.kind === 'runtime-context') {
    const memory = memorySections(source)
    return memory === '' ? undefined : { kind: 'memory', entries: [], tokens: estimateTextTokens(memory) }
  }
  return undefined
}
