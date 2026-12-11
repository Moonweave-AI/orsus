/**
 * Shared extraction types and structural text-hygiene helpers (opaque UUID filtering, markdown stripping,
 * and readable text normalization) shared by LLM-first semantic distillation and workspace backfill.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/extraction
 */

import type { EpisodeCommitment, MemoryKind, MemoryRelationLink, MemoryScopeLayer } from '@moonweaveai/orsus-experimental-memory'

/** Semantic entity classification maintained in Zep-style `entity_summaries`. */
export type ExtractedEntityType = 'person' | 'agent' | 'project' | 'document' | 'technology' | 'concept'

/** Allowed entity ontology categories accepted from LLM distillation. */
export const VALID_ENTITY_TYPES: ReadonlySet<ExtractedEntityType> = new Set<ExtractedEntityType>([
  'person',
  'agent',
  'project',
  'document',
  'technology',
  'concept',
])

/** One typed entity mention distilled from text alongside local narrative context. */
export interface ExtractedEntityMention {
  readonly name: string
  readonly type: ExtractedEntityType
  readonly context: string
}

/** One atomic fact candidate produced by LLM semantic distillation. */
export interface ExtractedFactCandidate {
  readonly statement: string
  readonly kind: MemoryKind
  readonly entities: readonly string[]
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly relations: readonly MemoryRelationLink[]
  /** Preferred scope layer hint (`global`, `space`, `project`, `agent`, `session`, or undefined to inherit turn scope). */
  readonly suggestedLayer?: MemoryScopeLayer | undefined
  /** True when the candidate expresses an explicit retraction / negation targeting an existing active fact. */
  readonly retract?: boolean | undefined
  /** Existing active fact id targeted by a semantic `UPDATE` or `DELETE` reconciliation action. */
  readonly targetFactId?: string | undefined
  /** Resolved ISO-8601 instant when the fact became valid, when stated in the source. */
  readonly validFromIso?: string | undefined
}

/** One reusable workflow or SOP procedure candidate distilled from a turn or document. */
export interface ExtractedProcedureCandidate {
  readonly name: string
  readonly skill: string
  readonly description: string
}

/** Complete LLM semantic distillation output for one conversation turn. */
export interface ExtractedTurnSignals {
  readonly facts: readonly ExtractedFactCandidate[]
  readonly procedures: readonly ExtractedProcedureCandidate[]
  readonly episodeSummary?: string | undefined
  readonly commitments: readonly EpisodeCommitment[]
  readonly entityMentions: readonly ExtractedEntityMention[]
}

/** Workspace source category passed to document/transcript semantic distillation. */
export type DocumentSourceKind = 'page' | 'comms' | 'project' | 'task' | 'goal' | 'session'

/** Input document, workspace item, or session transcript passed to LLM semantic distillation. */
export interface DocumentExtractionInput {
  readonly sourceKind: DocumentSourceKind
  readonly title: string
  readonly body: string
  readonly sourceId: string
  readonly defaultLayer?: MemoryScopeLayer | undefined
  readonly extraEntities?: readonly string[] | undefined
  /** Optional human-resolved structured record fields (status, owner, assignee, blockers, key results). */
  readonly structuredFields?: Readonly<Record<string, string | readonly string[]>> | undefined
}

/** Complete LLM semantic distillation output for one workspace document, comms thread, task, goal, or session. */
export interface ExtractedDocumentSignals {
  readonly facts: readonly ExtractedFactCandidate[]
  readonly procedures: readonly ExtractedProcedureCandidate[]
  readonly episodeSummary?: string | undefined
  readonly entityMentions: readonly ExtractedEntityMention[]
}

const CANTILUNE_URI_RE = /\b(?:cantilune|orsus):\/\/[^\s)\]]+/giu
const UUID_PART = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const UUID_RE = new RegExp(UUID_PART, 'iu')
const UUID_GLOBAL_RE = new RegExp(
  `\\b(?:(?:account|channel|group|session|local-owner|resident|member|space|page|task|project|goal|doc)[-_:])?${UUID_PART}\\b`,
  'giu',
)
const TECH_ID_PAIR_RE = new RegExp(
  '\\b(?:nodeId|revisionId|pageId|taskId|projectId|spaceId|sessionId|channelId|residentId|accountId|id)'
    + '\\s*[=:]?\\s*[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\\b',
  'giu',
)
const HEX_HASH_RE = new RegExp(`^(?:[0-9a-f]{16,}|${UUID_PART})$`, 'iu')

/**
 * Collapse whitespace and strip trailing stray list separators from one line of prose.
 * @param text - raw string.
 * @returns normalized single-line text.
 */
function cleanSentence(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().replace(/[;,\s]+$/u, '')
}

/**
 * Check whether a string is an opaque machine identifier (UUID, prefixed UUID, hex hash, or UUID-bearing URI)
 * that must never surface as a human-readable entity name or display title.
 * @param value - candidate entity or display token.
 * @returns true when the token is or contains an opaque machine identifier.
 */
export function isOpaqueIdentifier(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) return true
  if (UUID_RE.test(trimmed)) return true
  if (HEX_HASH_RE.test(trimmed)) return true
  if (/^(?:account|channel|group|session|local-owner)-[0-9a-f-]{8,}$/iu.test(trimmed)) return true
  if (/^cantilune:\/\//iu.test(trimmed)) return true
  return false
}

/**
 * Clean a candidate entity display name and reject opaque machine identifiers.
 * @param text - raw entity label.
 * @returns cleaned display name, or empty string when invalid or opaque.
 */
export function cleanEntityName(text: string): string {
  const cleaned = cleanSentence(text).replace(/[.。!！?？:：;；,，]+$/u, '').trim()
  if (cleaned.length < 2 || isOpaqueIdentifier(cleaned)) return ''
  return cleaned
}

const PREFIXED_UUID_STR = '(?:(?:account|channel|group|session|local-owner|resident|member|space|page|task|project|goal|doc)[-_:])?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const EN_TYPED_UUID_PREFIX_RE = new RegExp(
  `\\b(?:Task|Project|Page|Goal|Channel|Session|Resident|Member|Account|Group|Space|Document|Doc)\\s*(?:[#:]?\\s*)?${PREFIXED_UUID_STR}\\b[\\s:：—–\\-]*`,
  'giu',
)
const CJK_TYPED_UUID_PREFIX_RE = new RegExp(
  `(?:任务|项目|页面|文档|目标|频道|会话|成员|账号|空间)\\s*(?:[#:]?\\s*)?${PREFIXED_UUID_STR}[\\s:：—–\\-]*`,
  'giu',
)
const EN_DANGLING_UUID_TAIL_RE = new RegExp(
  `,?\\s*\\b(?:assigned to|owned by|blocked by|created by|updated by|authored by|reported by|belongs to|linked to|in project|in space|in channel|in session|from session|for resident|for member|for task)\\s+${PREFIXED_UUID_STR}\\b`,
  'giu',
)
const CJK_DANGLING_UUID_TAIL_RE = new RegExp(
  `[，,]?\\s*(?:指派给|负责人为?|分配给|归属于|属于项目|位于项目|来自会话|关联任务)\\s*${PREFIXED_UUID_STR}`,
  'giu',
)

/**
 * Strip markdown link URLs, opaque machine UUIDs, typed object+UUID prefixes, dangling UUID relation tails,
 * and internal technical id labels (`nodeId`, `revisionId`) so extracted memory prose stays clean and human-readable.
 * @param text - raw prose or document sentence.
 * @returns human-readable text free of raw opaque UUIDs.
 */
export function sanitizeReadableText(text: string): string {
  const withoutLinks = text
    .replace(/\[([^\]]{1,120})\]\((?:cantilune|orsus|https?):\/\/[^)\s]*\)?/giu, '$1')
    .replace(CANTILUNE_URI_RE, '')
    .replace(EN_DANGLING_UUID_TAIL_RE, '')
    .replace(CJK_DANGLING_UUID_TAIL_RE, '')
    .replace(EN_TYPED_UUID_PREFIX_RE, '')
    .replace(CJK_TYPED_UUID_PREFIX_RE, '')
    .replace(TECH_ID_PAIR_RE, '')
    .replace(UUID_GLOBAL_RE, '')
    .replace(/\(\s*[,，、;；:：-]*\s*\)/gu, '')
    .replace(/\s*[,，、]\s*(?=[,，、。！？.!?]|$)/gu, '')
    .replace(/[ \t]+([.,;!?。，、！？])/gu, '$1')
    .replace(/^[\s:：—–\-·,，、]+/u, '')
  return cleanSentence(withoutLinks)
}

/**
 * Remove markdown formatting syntax (fenced code blocks, inline code ticks, markdown links, heading markers)
 * before sending raw document text to semantic distillation or episode summarization.
 * @param text - raw markdown document body.
 * @returns plain readable text.
 */
export function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/`([^`]{1,80})`/gu, '$1')
    .replace(/\[([^\]]{1,120})\]\([^)\n]+\)/gu, '$1')
    .replace(/\[([^\]]{1,120})\]\((?:cantilune|orsus|https?):\/\/[^\s)]*/giu, '$1')
    .replace(/^[#>*\-\s]+/gmu, '')
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/__([^_]+)__/gu, '$1')
}
