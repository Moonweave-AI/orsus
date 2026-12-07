/**
 * Deterministic post-turn extraction of high-signal user preferences, explicit decisions, entity-relation triples,
 * recurring procedural workflows, and episodic summaries.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/extraction
 */

import type { EpisodeCommitment, MemoryKind, MemoryRelationLink } from '@moonweaveai/orsus-experimental-memory'

/** One structured fact candidate produced by {@link extractTurnSignals}. */
export interface ExtractedFactCandidate {
  readonly statement: string
  readonly kind: MemoryKind
  readonly entities: readonly string[]
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly relations: readonly MemoryRelationLink[]
  /** Preferred scope layer hint (`global` for personal preferences, undefined to inherit turn scope). */
  readonly suggestedLayer?: 'global' | 'project' | undefined
}

/** One structured procedure candidate produced by {@link extractTurnSignals}. */
export interface ExtractedProcedureCandidate {
  readonly name: string
  readonly skill: string
  readonly description: string
}

/** Complete deterministic extraction output for one conversation turn. */
export interface ExtractedTurnSignals {
  readonly facts: readonly ExtractedFactCandidate[]
  readonly procedures: readonly ExtractedProcedureCandidate[]
  readonly episodeSummary?: string | undefined
  readonly commitments: readonly EpisodeCommitment[]
}

const PREFERENCE_LEAD_EN = '(?:I\\s+(?:always\\s+)?prefer|I\\s+like\\s+to\\s+use|Please\\s+always|Always\\s+use'
  + '|Never\\s+use|My\\s+preferred\\s+[\\w\\s-]+is|Remember\\s+that\\s+I)'

const PREFERENCE_PATTERNS: readonly RegExp[] = [
  new RegExp(`(?:^|[.!?;\n]\\s*)(${PREFERENCE_LEAD_EN}\\s+[^.!?\n]{4,220})`, 'giu'),
  /(?:^|[。！？；\n]\s*)((?:我偏好|我习惯|我喜欢用|请总是|请始终|永远不要使用|记住我)[^。！？\n]{3,160})/gu,
]

const DECISION_PATTERNS: readonly RegExp[] = [
  /(?:^|[.!?;\n]\s*)((?:We\s+decided\s+to|Decision:|Architecture:|Convention:|Rule:|Policy:|Going\s+forward,?\s+we)\s+[^.!?\n]{4,240})/giu,
  /(?:^|[。！？；\n]\s*)((?:我们决定|决策：|架构约定：|规范：|以后统一)[^。！？\n]{3,180})/gu,
]

const TRIPLE_PATTERNS: readonly { readonly regex: RegExp; readonly relation: string }[] = [
  { regex: /\b([A-Z][A-Za-z0-9_.-]{1,40}(?:\s+[A-Z][A-Za-z0-9_.-]{1,24})?)\s+depends\s+on\s+([A-Z][A-Za-z0-9_.-]{1,40}(?:\s+[A-Z0-9][A-Za-z0-9_.-]{1,24})?)/gu, relation: 'depends_on' },
  { regex: /\b([A-Z][A-Za-z0-9_.-]{1,40}(?:\s+[A-Z][A-Za-z0-9_.-]{1,24})?)\s+uses\s+([A-Z][A-Za-z0-9_.-]{1,40}(?:\s+[A-Z0-9][A-Za-z0-9_.-]{1,24})?)/gu, relation: 'uses' },
  { regex: /\b([A-Z][A-Za-z0-9_.-]{1,40}(?:\s+[A-Z][A-Za-z0-9_.-]{1,24})?)\s+runs\s+on\s+([A-Za-z0-9_.-]{2,40}(?:\s+[A-Za-z0-9_.-]{1,24})?)/gu, relation: 'runs_on' },
  { regex: /\b([A-Z][A-Za-z0-9_.-]{1,40}(?:\s+[A-Z][A-Za-z0-9_.-]{1,24})?)\s+owns\s+([A-Z][A-Za-z0-9_.-]{1,40}(?:\s+[A-Z0-9][A-Za-z0-9_.-]{1,24})?)/gu, relation: 'owns' },
  { regex: /\b([A-Z][A-Za-z0-9_.-]{1,40}(?:\s+[A-Z][A-Za-z0-9_.-]{1,24})?)\s+deploys\s+to\s+([A-Za-z0-9_.-]{2,40})/gu, relation: 'deploys_to' },
  { regex: /\b([A-Z][A-Za-z0-9_.-]{1,40}(?:\s+[A-Z][A-Za-z0-9_.-]{1,24})?)\s+hosted\s+(?:in|on)\s+([A-Za-z0-9_.-]{2,40})/gu, relation: 'hosted_on' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*依赖\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'depends_on' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*使用\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'uses' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*负责\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'owns' },
]

const EXPLICIT_ARROW_RE = /\b([A-Za-z0-9_.-]{2,40})\s*(?:->|--)\s*([a-z_]{2,32})\s*(?:->|-->)\s*([A-Za-z0-9_.-]{2,40})\b/gu
const PROCEDURE_HEADER_RE = /(?:^|\n)(?:Workflow|Runbook|Procedure|Playbook|流程|步骤)\s*[:：]\s*([^\n]{3,80})/iu
const NUMBERED_STEPS_RE = /(?:^|\n)\s*1\.\s+([^\n]{4,140})\n\s*2\.\s+([^\n]{4,140})(?:\n\s*3\.\s+([^\n]{4,140}))?/u
const COMMITMENT_RE = /(?:I\s+will|We\s+will|Action\s+item:|Follow-up:|接下来我会)\s+([^.!?\n。！？]{4,160})/giu

const STOP_CAPITALIZED_ENTITIES = new Set([
  'The', 'This', 'That', 'These', 'Those', 'Please', 'Always', 'Never', 'Remember',
  'Decision', 'Architecture', 'Convention', 'Workflow', 'Runbook', 'Procedure',
  'Going', 'When', 'Where', 'What',
])

function cleanSentence(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().replace(/[;,\s]+$/u, '')
}

function extractCapitalizedEntities(text: string): string[] {
  const found = new Set<string>()
  const matches = text.matchAll(/\b([A-Z][A-Za-z0-9_.-]{2,32}(?:\s+[A-Z][A-Za-z0-9_.-]{2,20})?)\b/gu)
  for (const match of matches) {
    const candidate = match[1]?.trim()
    if (candidate === undefined || candidate.length < 3) continue
    if (STOP_CAPITALIZED_ENTITIES.has(candidate)) continue
    found.add(candidate)
    if (found.size >= 8) break
  }
  return [...found]
}

function slugify(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9\p{Script=Han}]+/gu, '-').replace(/^-+|-+$/gu, '')
  return slug === '' ? 'learned-workflow' : slug.slice(0, 48)
}

/**
 * Extract high-signal facts, preferences, entity-relation triples, procedures, and an episodic summary from a turn.
 * Pure and deterministic: requires no LLM call and produces stable results across replays.
 * @param userText - user prompt text from the turn.
 * @param assistantText - assistant reply text from the turn.
 * @returns structured memory candidates ready for deduplicated persistence.
 */
export function extractTurnSignals(userText: string, assistantText: string): ExtractedTurnSignals {
  const facts: ExtractedFactCandidate[] = []
  const seenStatements = new Set<string>()
  const pushFact = (candidate: ExtractedFactCandidate): void => {
    const normalized = candidate.statement.normalize('NFC').toLowerCase()
    if (candidate.statement.length < 8 || seenStatements.has(normalized)) return
    seenStatements.add(normalized)
    facts.push(candidate)
  }

  // 1. User preferences (from userText) -> suggest global layer
  for (const pattern of PREFERENCE_PATTERNS) {
    for (const match of userText.matchAll(pattern)) {
      const statement = cleanSentence(match[1] ?? '')
      if (statement.length < 8) continue
      pushFact({
        statement,
        kind: 'preference',
        entities: extractCapitalizedEntities(statement),
        relations: [],
        suggestedLayer: 'global',
      })
    }
  }

  // 2. Explicit decisions & conventions (from userText and assistantText)
  const combined = `${userText}\n${assistantText}`
  for (const pattern of DECISION_PATTERNS) {
    for (const match of combined.matchAll(pattern)) {
      const statement = cleanSentence(match[1] ?? '')
      if (statement.length < 8) continue
      pushFact({
        statement,
        kind: 'fact',
        entities: extractCapitalizedEntities(statement),
        relations: [],
        suggestedLayer: 'project',
      })
    }
  }

  // 3. Entity-relation triples (arrow syntax + natural verb patterns)
  const tripleRelations: MemoryRelationLink[] = []
  const seenTriples = new Set<string>()
  const addTriple = (sourceEntity: string, relation: string, targetEntity: string, statement: string): void => {
    const src = cleanSentence(sourceEntity)
    const dst = cleanSentence(targetEntity)
    if (src.length < 2 || dst.length < 2 || src.toLowerCase() === dst.toLowerCase()) return
    const key = `${src.toLowerCase()}|${relation}|${dst.toLowerCase()}`
    if (seenTriples.has(key)) return
    seenTriples.add(key)
    const link: MemoryRelationLink = { sourceEntity: src, relation, targetEntity: dst, weight: 1 }
    tripleRelations.push(link)
    pushFact({
      statement,
      kind: 'fact',
      entities: [src, dst],
      entity: src,
      predicate: relation,
      relations: [link],
    })
  }

  for (const match of combined.matchAll(EXPLICIT_ARROW_RE)) {
    const src = match[1] ?? ''
    const rel = match[2] ?? ''
    const dst = match[3] ?? ''
    addTriple(src, rel, dst, `${src} ${rel.replaceAll('_', ' ')} ${dst}`)
  }

  for (const { regex, relation } of TRIPLE_PATTERNS) {
    for (const match of combined.matchAll(regex)) {
      const src = match[1] ?? ''
      const dst = match[2] ?? ''
      addTriple(src, relation, dst, cleanSentence(match[0]))
    }
  }

  // 4. Recurring procedural steps / playbooks
  const procedures: ExtractedProcedureCandidate[] = []
  const headerMatch = PROCEDURE_HEADER_RE.exec(combined)
  const stepsMatch = NUMBERED_STEPS_RE.exec(combined)
  if (stepsMatch !== null) {
    const steps = [stepsMatch[1], stepsMatch[2], stepsMatch[3]].filter((s): s is string => s !== undefined && s.trim() !== '')
    const name = cleanSentence(headerMatch?.[1] ?? steps[0] ?? 'Learned workflow').slice(0, 64)
    const description = steps.map((step, idx) => `${idx + 1}. ${cleanSentence(step)}`).join(' ')
    procedures.push({
      name,
      skill: slugify(name),
      description,
    })
    pushFact({
      statement: `Procedure "${name}": ${description}`,
      kind: 'procedure',
      entities: extractCapitalizedEntities(`${name} ${description}`),
      relations: [],
    })
  }

  // 5. Commitments & episodic summary
  const commitments: EpisodeCommitment[] = []
  for (const match of combined.matchAll(COMMITMENT_RE)) {
    const what = cleanSentence(match[1] ?? '')
    if (what.length >= 4 && commitments.length < 5) {
      commitments.push({ to: 'user', what })
    }
  }

  const trimmedUser = cleanSentence(userText)
  const trimmedAssistant = cleanSentence(assistantText)
  const hasSubstantiveTurn = trimmedUser.length >= 12 || trimmedAssistant.length >= 24
  const episodeSummary = hasSubstantiveTurn
    ? `User: ${trimmedUser.slice(0, 160)}${trimmedAssistant !== '' ? ` | Assistant: ${trimmedAssistant.slice(0, 200)}` : ''}`
    : undefined

  return {
    facts,
    procedures,
    ...(episodeSummary === undefined ? {} : { episodeSummary }),
    commitments,
  }
}
