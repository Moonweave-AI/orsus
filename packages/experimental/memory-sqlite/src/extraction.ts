/**
 * Deterministic post-turn extraction of high-signal user preferences, explicit decisions, entity-relation triples,
 * recurring procedural workflows, and episodic summaries.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/extraction
 */

import type { EpisodeCommitment, MemoryKind, MemoryRelationLink, MemoryScopeLayer } from '@moonweaveai/orsus-experimental-memory'

/** One structured fact candidate produced by {@link extractTurnSignals}. */
export interface ExtractedFactCandidate {
  readonly statement: string
  readonly kind: MemoryKind
  readonly entities: readonly string[]
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly relations: readonly MemoryRelationLink[]
  /** Preferred scope layer hint (`global`, `space`, `project`, `agent`, `session`, or undefined to inherit turn scope). */
  readonly suggestedLayer?: MemoryScopeLayer | undefined
  /** True when the turn expresses an explicit retraction / negation targeting an existing active fact. */
  readonly retract?: boolean | undefined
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
  + '|Never\\s+use|My\\s+preferred\\s+[\\w\\s-]+is|Remember\\s+that\\s+I|Call\\s+me|My\\s+timezone\\s+is|Reply\\s+in)'

const PREFERENCE_PATTERNS: readonly RegExp[] = [
  new RegExp(`(?:^\\s*|[.!?;\n]\\s*)(${PREFERENCE_LEAD_EN}\\s+[^.!?\n]{3,220})`, 'giu'),
  /(?:^\s*|[。！？；\n]\s*)((?:我偏好|我习惯|我喜欢用|我喜欢|我的首选|请总是|请始终|请统一用|请用中文|请用英文|永远不要使用|记住我|以后都用|别再用)[^。！？\n]{2,180})/gu,
]

const STRUCTURED_PREFERENCE_EN = /^My\s+preferred\s+([a-z0-9_ -]{2,40}?)\s+is\s+([^.!?\n;]{2,80})$/iu
const STRUCTURED_PREFERENCE_ZH = /^我的首选([\p{Script=Han}A-Za-z0-9_-]{1,24})是([^\s。！？；，]{1,48})/u

const RETRACTION_PATTERNS: readonly RegExp[] = [
  /(?:^|[.!?;\n]\s*)((?:Forget\s+that|Retract:|We\s+no\s+longer\s+use|No\s+longer\s+use|Stop\s+using)\s+[^.!?\n]{3,200})/giu,
  /(?:^|[。！？；\n]\s*)((?:不再使用|撤回：|忘掉|取消约定)[^。！？\n]{2,160})/gu,
]

const SPACE_POLICY_PATTERNS: readonly RegExp[] = [
  new RegExp(
    '(?:^|[.!?;\n]\\s*)((?:In\\s+this\\s+space,?|Team\\s+(?:policy|norm|rule):'
      + '|Org\\s+(?:policy|standard):|Workspace\\s+rule:)\\s+[^.!?\n]{4,240})',
    'giu',
  ),
  /(?:^|[。！？；\n]\s*)((?:团队约定|空间规范|组织规范|团队统一|本空间)[^。！？\n]{3,180})/gu,
]

const DECISION_PATTERNS: readonly RegExp[] = [
  new RegExp(
    '(?:^|[.!?;\n]\\s*)((?:We\\s+decided\\s+to|Decision:|Architecture:|Convention:|Rule:|Policy:'
      + '|Going\\s+forward,?\\s+we|Tech\\s+stack:|Project\\s+uses)\\s+[^.!?\n]{4,240})',
    'giu',
  ),
  /(?:^|[。！？；\n]\s*)((?:我们决定|项目决定|决策：|架构约定：|架构决策：|规范：|技术栈：|以后统一|本项目使用)[^。！？\n]{3,180})/gu,
]

const AGENT_ROLE_PATTERNS: readonly RegExp[] = [
  /(?:^|[.!?;\n]\s*)((?:Your\s+role\s+is|As\s+the\s+[\w\s-]{2,32}\s+agent,?\s+you|Remember\s+your\s+responsibility)\s+[^.!?\n]{4,220})/giu,
  /(?:^|[。！？；\n]\s*)((?:你的职责是|作为本团队的|请记住你的角色)[^。！？\n]{3,180})/gu,
]

const SESSION_FACT_PATTERNS: readonly RegExp[] = [
  /(?:^|[.!?;\n]\s*)((?:For\s+this\s+task,?|In\s+this\s+session,?|Current\s+branch\s+is|Target\s+environment\s+is)\s+[^.!?\n]{4,220})/giu,
  /(?:^|[。！？；\n]\s*)((?:本次任务|当前会话|当前分支是|本次目标)[^。！？\n]{3,180})/gu,
]

const ORSUS_URI_RE = /\borsus:\/\/([a-z0-9_-]+)\/([a-z0-9._:/-]{1,120})/giu

const ENTITY_TOKEN_EN = '[A-Z](?:[A-Za-z0-9_-]|\\.(?=[A-Za-z0-9_-])){1,40}(?:\\s+[A-Z0-9](?:[A-Za-z0-9_-]|\\.(?=[A-Za-z0-9_-])){1,24})?'
const HOST_TOKEN_EN = '[A-Za-z0-9_-](?:[A-Za-z0-9_-]|\\.(?=[A-Za-z0-9_-])){1,40}(?:\\s+[A-Za-z0-9_-](?:[A-Za-z0-9_-]|\\.(?=[A-Za-z0-9_-])){1,24})?'

const TRIPLE_PATTERNS: readonly { readonly regex: RegExp; readonly relation: string }[] = [
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+depends\\s+on\\s+(${ENTITY_TOKEN_EN})`, 'gu'), relation: 'depends_on' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+uses\\s+(${ENTITY_TOKEN_EN})`, 'gu'), relation: 'uses' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+runs\\s+on\\s+(${HOST_TOKEN_EN})`, 'gu'), relation: 'runs_on' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+owns\\s+(${ENTITY_TOKEN_EN})`, 'gu'), relation: 'owns' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+deploys\\s+to\\s+(${HOST_TOKEN_EN})`, 'gu'), relation: 'deploys_to' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+hosted\\s+(?:in|on)\\s+(${HOST_TOKEN_EN})`, 'gu'), relation: 'hosted_on' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+integrates\\s+with\\s+(${ENTITY_TOKEN_EN})`, 'gu'), relation: 'integrates_with' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+replaces\\s+(${ENTITY_TOKEN_EN})`, 'gu'), relation: 'replaces' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*依赖\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'depends_on' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*使用\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'uses' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*负责\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'owns' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:运行在|部署在|部署到)\s*([\p{Script=Han}A-Za-z0-9_.-]{2,24})/gu, relation: 'deploys_to' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:属于|归属)\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'belongs_to' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*集成\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'integrates_with' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:替代|取代)\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'replaces' },
]

const EXPLICIT_ARROW_RE = /\b([A-Za-z0-9_.-]{2,40})\s*(?:->|--)\s*([a-z_]{2,32})\s*(?:->|-->)\s*([A-Za-z0-9_.-]{2,40})\b/gu
const PROCEDURE_HEADER_RE = /(?:^|\n)(?:Workflow|Runbook|Procedure|Playbook|SOP|流程|步骤|发布流程|操作手册)\s*[:：]\s*([^\n]{3,80})/iu
const NUMBERED_STEPS_RE = new RegExp(
  '(?:^|[\n：:]\\s*)\\s*1[.、]\\s+([^\n]{3,140}?)(?:\n|\\s+)2[.、]\\s+([^\n]{3,140}?)'
    + '(?:(?:\n|\\s+)3[.、]\\s+([^\n]{3,140}))?(?=\n|$)',
  'u',
)
const COMMITMENT_RE = /(?:I\s+will|We\s+will|Action\s+item:|Follow-up:|接下来我会|待办：)\s*([^.!?\n。！？]{4,160})/giu

const STOP_CAPITALIZED_ENTITIES = new Set([
  'The', 'This', 'That', 'These', 'Those', 'Please', 'Always', 'Never', 'Remember',
  'Decision', 'Architecture', 'Convention', 'Workflow', 'Runbook', 'Procedure',
  'Going', 'When', 'Where', 'What',
])

function cleanSentence(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().replace(/[;,\s]+$/u, '')
}

function cleanEntityName(text: string): string {
  return cleanSentence(text).replace(/[.。!！?？:：;；,，]+$/u, '').trim()
}

function extractOrsusLinks(text: string): string[] {
  const links = new Set<string>()
  for (const match of text.matchAll(ORSUS_URI_RE)) {
    const uri = match[0].trim()
    if (uri.length > 0) links.add(uri)
    if (links.size >= 8) break
  }
  return [...links]
}

function extractEntitiesWithLinks(text: string): string[] {
  const found = new Set<string>(extractOrsusLinks(text))
  for (const entity of extractCapitalizedEntities(text)) {
    found.add(entity)
    if (found.size >= 10) break
  }
  return [...found]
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

  // 1. User preferences (from userText) -> global layer
  for (const pattern of PREFERENCE_PATTERNS) {
    for (const match of userText.matchAll(pattern)) {
      const statement = cleanSentence(match[1] ?? '')
      if (statement.length < 6) continue
      const structuredEn = STRUCTURED_PREFERENCE_EN.exec(statement)
      const structuredZh = structuredEn === null ? STRUCTURED_PREFERENCE_ZH.exec(statement) : null
      const slotRaw = structuredEn?.[1] ?? structuredZh?.[1]
      const valueRaw = structuredEn?.[2] ?? structuredZh?.[2]
      if (slotRaw !== undefined && valueRaw !== undefined) {
        const slotKey = slugify(slotRaw).replaceAll('-', '_')
        const target = cleanEntityName(valueRaw)
        const relation = `prefers_${slotKey}`
        const entities = [...new Set(['User', target, ...extractEntitiesWithLinks(statement)])]
        pushFact({
          statement,
          kind: 'preference',
          entities,
          entity: 'User',
          predicate: `preferred_${slotKey}`,
          relations: [{ sourceEntity: 'User', relation, targetEntity: target, weight: 1 }],
          suggestedLayer: 'global',
        })
        continue
      }
      pushFact({
        statement,
        kind: 'preference',
        entities: extractEntitiesWithLinks(statement),
        relations: [],
        suggestedLayer: 'global',
      })
    }
  }

  // 1b. Explicit user retractions / negations -> DELETE reconciliation
  for (const pattern of RETRACTION_PATTERNS) {
    for (const match of userText.matchAll(pattern)) {
      const statement = cleanSentence(match[1] ?? '')
      if (statement.length < 6) continue
      pushFact({
        statement,
        kind: 'fact',
        entities: extractEntitiesWithLinks(statement),
        relations: [],
        retract: true,
      })
    }
  }

  // 2. Space / team norms, project decisions, agent role facts, and session working facts
  const combined = `${userText}\n${assistantText}`
  for (const pattern of SPACE_POLICY_PATTERNS) {
    for (const match of combined.matchAll(pattern)) {
      const statement = cleanSentence(match[1] ?? '')
      if (statement.length < 8) continue
      pushFact({
        statement,
        kind: 'fact',
        entities: extractEntitiesWithLinks(statement),
        relations: [],
        suggestedLayer: 'space',
      })
    }
  }

  for (const pattern of DECISION_PATTERNS) {
    for (const match of combined.matchAll(pattern)) {
      const statement = cleanSentence(match[1] ?? '')
      if (statement.length < 8) continue
      pushFact({
        statement,
        kind: 'fact',
        entities: extractEntitiesWithLinks(statement),
        relations: [],
        suggestedLayer: 'project',
      })
    }
  }

  for (const pattern of AGENT_ROLE_PATTERNS) {
    for (const match of userText.matchAll(pattern)) {
      const statement = cleanSentence(match[1] ?? '')
      if (statement.length < 8) continue
      pushFact({
        statement,
        kind: 'fact',
        entities: extractEntitiesWithLinks(statement),
        relations: [],
        suggestedLayer: 'agent',
      })
    }
  }

  for (const pattern of SESSION_FACT_PATTERNS) {
    for (const match of combined.matchAll(pattern)) {
      const statement = cleanSentence(match[1] ?? '')
      if (statement.length < 8) continue
      pushFact({
        statement,
        kind: 'fact',
        entities: extractEntitiesWithLinks(statement),
        relations: [],
        suggestedLayer: 'session',
      })
    }
  }

  // 2b. Explicit orsus:// entity links referenced in the turn
  const orsusLinks = extractOrsusLinks(combined)
  if (orsusLinks.length >= 2) {
    const [first, second] = orsusLinks
    if (first !== undefined && second !== undefined) {
      const link: MemoryRelationLink = { sourceEntity: first, relation: 'references', targetEntity: second, weight: 1 }
      pushFact({
        statement: `Referenced Orsus resources ${first} and ${second}`,
        kind: 'fact',
        entities: orsusLinks,
        entity: first,
        predicate: 'references',
        relations: [link],
        suggestedLayer: 'space',
      })
    }
  } else if (orsusLinks.length === 1 && orsusLinks[0] !== undefined && facts.length === 0) {
    const uri = orsusLinks[0]
    const snippet = cleanSentence(userText || assistantText).slice(0, 180)
    if (snippet.length >= 8) {
      pushFact({
        statement: snippet,
        kind: 'fact',
        entities: [uri, ...extractCapitalizedEntities(snippet)],
        relations: [],
        suggestedLayer: 'space',
      })
    }
  }

  // 3. Entity-relation triples (arrow syntax + natural verb patterns)
  const tripleRelations: MemoryRelationLink[] = []
  const seenTriples = new Set<string>()
  const addTriple = (sourceEntity: string, relation: string, targetEntity: string, statement: string): void => {
    const src = cleanEntityName(sourceEntity)
    const dst = cleanEntityName(targetEntity)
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
