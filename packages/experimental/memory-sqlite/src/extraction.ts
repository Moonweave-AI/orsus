/**
 * High-recall deterministic multilingual (Chinese + English) semantic and structural extractor for
 * conversation turns, Space pages, Comms threads, Projects/Tasks, and Goals.
 * Produces structured facts, typed entities, bi-temporal relation triples, procedures, and episodes.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/extraction
 */

import type { EpisodeCommitment, MemoryKind, MemoryRelationLink, MemoryScopeLayer } from '@moonweaveai/orsus-experimental-memory'

/** Semantic entity classification maintained in Zep-style `entity_summaries`. */
export type ExtractedEntityType = 'person' | 'agent' | 'project' | 'document' | 'technology' | 'concept'

/** One typed entity mention extracted from text alongside local narrative context. */
export interface ExtractedEntityMention {
  readonly name: string
  readonly type: ExtractedEntityType
  readonly context: string
}

/** One structured fact candidate produced by {@link extractTurnSignals} or {@link extractDocumentSignals}. */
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
  readonly entityMentions: readonly ExtractedEntityMention[]
}

/** Input document or workspace item passed to {@link extractDocumentSignals}. */
export interface DocumentExtractionInput {
  readonly sourceKind: 'page' | 'comms' | 'project' | 'task' | 'goal'
  readonly title: string
  readonly body: string
  readonly sourceId: string
  readonly defaultLayer?: MemoryScopeLayer | undefined
  readonly extraEntities?: readonly string[] | undefined
}

/** Complete deterministic extraction output for one workspace document, comms thread, task, or goal. */
export interface ExtractedDocumentSignals {
  readonly facts: readonly ExtractedFactCandidate[]
  readonly episodeSummary: string
  readonly entityMentions: readonly ExtractedEntityMention[]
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
      + '|Going\\s+forward,?\\s+we|Tech\\s+stack:|Project\\s+uses|Finding:|Key\\s+finding:|Conclusion:'
      + '|Goal:|Plan:|Milestone:|Deliverable:|Risk:|Blocker:|Summary:)\\s+[^.!?\n]{4,240})',
    'giu',
  ),
  new RegExp(
    '(?:^|[。！？；\n]\\s*)((?:我们决定|项目决定|决策[：:]|架构约定[：:]|架构决策[：:]|规范[：:]'
      + '|技术栈[：:]|以后统一|本项目使用|结论[：:]|核心发现[：:]|发现[：:]|目标[：:]|计划[：:]'
      + '|方案[：:]|风险[：:]|阻塞[：:]|里程碑[：:]|交付物[：:]|总结[：:])[^。！？\n]{3,200})',
    'gu',
  ),
]

const AGENT_ROLE_PATTERNS: readonly RegExp[] = [
  /(?:^|[.!?;\n]\s*)((?:Your\s+role\s+is|As\s+the\s+[\w\s-]{2,32}\s+agent,?\s+you|Remember\s+your\s+responsibility)\s+[^.!?\n]{4,220})/giu,
  /(?:^|[。！？；\n]\s*)((?:你的职责是|作为本团队的|请记住你的角色)[^。！？\n]{3,180})/gu,
]

const SESSION_FACT_PATTERNS: readonly RegExp[] = [
  /(?:^|[.!?;\n]\s*)((?:For\s+this\s+task,?|In\s+this\s+session,?|Current\s+branch\s+is|Target\s+environment\s+is)\s+[^.!?\n]{4,220})/giu,
  /(?:^|[。！？；\n]\s*)((?:本次任务|当前会话|当前分支是|本次目标)[^。！？\n]{3,180})/gu,
]

const HIGH_RECALL_DECLARATIVE_EN = new RegExp(
  '\\b(?:implemented|completed|migrated\\s+to|switched\\s+to|adopted|blocked\\s+by'
    + '|assigned\\s+to|responsible\\s+for|launched|released|shipped|configured|supports'
    + '|requires|targets|built\\s+with|owned\\s+by|managed\\s+by|scheduled\\s+for|depends\\s+on)\\b',
  'iu',
)
const HIGH_RECALL_DECLARATIVE_ZH = /(?:完成了|实现了|采用了|迁移到|切换为|切换到|负责|阻塞于|已定稿|已上线|已发布|已修复|目标是|基于|交付了|分配给|确定了|支持|需要|集成|包含|规划了)/u

const ORSUS_URI_RE = /\borsus:\/\/([a-z0-9_-]+)\/([a-z0-9._:/-]{1,120})/giu
const TASK_KEY_RE = /\b([A-Z]{2,6}-\d{1,5})\b/gu
const MENTION_RE = /@([A-Za-z0-9_\p{Script=Han}-]{2,32})/gu
const QUOTED_DOC_RE = /[《「【]([^》」】]{2,48})[》」】]/gu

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
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+blocked\\s+by\\s+(${HOST_TOKEN_EN})`, 'gu'), relation: 'blocked_by' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+assigned\\s+to\\s+(${HOST_TOKEN_EN})`, 'gu'), relation: 'assigned_to' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+built\\s+with\\s+(${ENTITY_TOKEN_EN})`, 'gu'), relation: 'built_with' },
  { regex: new RegExp(`\\b(${ENTITY_TOKEN_EN})\\s+migrated\\s+to\\s+(${ENTITY_TOKEN_EN})`, 'gu'), relation: 'migrated_to' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*依赖\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'depends_on' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*使用\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'uses' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*负责\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'owns' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:运行在|部署在|部署到)\s*([\p{Script=Han}A-Za-z0-9_.-]{2,24})/gu, relation: 'deploys_to' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:属于|归属)\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'belongs_to' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*集成\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'integrates_with' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:替代|取代)\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'replaces' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:阻塞于|受阻于)\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'blocked_by' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:分配给|指派给)\s*([\p{Script=Han}A-Za-z0-9_-]{2,20})/gu, relation: 'assigned_to' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:基于|采用)\s*([\p{Script=Han}A-Za-z0-9_.-]{2,24})/gu, relation: 'uses' },
  { regex: /([\p{Script=Han}A-Za-z0-9_-]{2,20})\s*(?:迁移到|切换为|切换到)\s*([\p{Script=Han}A-Za-z0-9_.-]{2,24})/gu, relation: 'migrated_to' },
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
  'Going', 'When', 'Where', 'What', 'Here', 'There', 'With', 'From', 'Into',
  'Note', 'Summary', 'Overview', 'Status', 'Owner', 'Goal', 'Plan', 'Risk',
  'Finding', 'Conclusion', 'Action', 'Update', 'Done', 'Todo', 'Progress',
])

const TECHNOLOGY_KEYWORDS = new Set([
  'postgresql', 'postgres', 'sqlite', 'mysql', 'clickhouse', 'redis', 'mongodb', 'duckdb',
  'typescript', 'javascript', 'react', 'vite', 'vitest', 'node', 'nodejs', 'python', 'rust',
  'golang', 'swift', 'docker', 'kubernetes', 'k8s', 'graphql', 'rest', 'grpc', 'jsonrpc',
  'mcp', 'fts5', 'wasm', 'electron', 'tailwind', 'css', 'html', 'aws', 'gcp', 'cloudflare',
  'openai', 'anthropic', 'gemini', 'claude', 'zep', 'graphiti', 'mem0', 'cordis', 'pnpm',
])

const CHINESE_STOP_PHRASES = new Set([
  '我们', '你们', '他们', '这里', '那里', '这个', '那个', '目前', '现在', '已经',
  '可以', '需要', '进行', '通过', '以及', '如果', '因为', '所以', '但是', '然后',
  '主要', '相关', '所有', '每个', '以下', '以上', '如下', '关于', '对于',
])

function cleanSentence(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().replace(/[;,\s]+$/u, '')
}

function cleanEntityName(text: string): string {
  return cleanSentence(text).replace(/[.。!！?？:：;；,，]+$/u, '').trim()
}

function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/`([^`]{1,80})`/gu, '$1')
    .replace(/\[([^\]]{1,80})\]\([^)]+\)/gu, '$1')
    .replace(/^[#>*\-\s]+/gmu, '')
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/__([^_]+)__/gu, '$1')
}

/**
 * Classify an extracted entity name into a semantic Zep entity type using lexical & contextual cues.
 * @param name - entity display name.
 * @param context - surrounding sentence or document snippet.
 * @returns entity type tag (`person`, `agent`, `project`, `document`, `technology`, or `concept`).
 */
export function classifyEntityType(name: string, context = ''): ExtractedEntityType {
  const lower = name.trim().toLowerCase()
  if (lower.startsWith('orsus://page/') || /\.(?:md|mdx|pdf|docx|txt)$/iu.test(lower)
    || /(?:prd|rfc|spec|doc|guide|manual|readme|文档|手册|报告|方案|规范)/iu.test(name)) {
    return 'document'
  }
  if (TECHNOLOGY_KEYWORDS.has(lower) || /(?:sql|db|api|sdk|cli|llm|rpc|http|auth|kms|cloud)/iu.test(lower)) {
    return 'technology'
  }
  if (/(?:agent|assistant|resident|bot|智能体|助手|专员|顾问)/iu.test(name)) {
    return 'agent'
  }
  if (TASK_KEY_RE.test(name) || /(?:project|space|sprint|milestone|项目|空间|工作区|里程碑)/iu.test(name)) {
    TASK_KEY_RE.lastIndex = 0
    return 'project'
  }
  if (name.startsWith('@') || /(?:owner|lead|manager|engineer|designer|负责人|成员|作者)/iu.test(context)) {
    return 'person'
  }
  return 'concept'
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
  for (const match of text.matchAll(TASK_KEY_RE)) {
    const key = match[1]?.trim()
    if (key !== undefined && key.length >= 4) found.add(key)
    if (found.size >= 10) break
  }
  for (const match of text.matchAll(MENTION_RE)) {
    const handle = match[1]?.trim()
    if (handle !== undefined && handle.length >= 2) found.add(handle)
    if (found.size >= 10) break
  }
  for (const match of text.matchAll(QUOTED_DOC_RE)) {
    const quoted = match[1]?.trim()
    if (quoted !== undefined && quoted.length >= 2 && !CHINESE_STOP_PHRASES.has(quoted)) found.add(quoted)
    if (found.size >= 10) break
  }
  return [...found]
}

function extractEntitiesWithLinks(text: string): string[] {
  const found = new Set<string>(extractOrsusLinks(text))
  for (const entity of extractCapitalizedEntities(text)) {
    found.add(entity)
    if (found.size >= 10) break
  }
  return [...found]
}

function slugify(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9\p{Script=Han}]+/gu, '-').replace(/^-+|-+$/gu, '')
  return slug === '' ? 'learned-workflow' : slug.slice(0, 48)
}

function splitMeaningfulSentences(text: string): string[] {
  return text
    .split(/(?:[\n\r]+|(?<=[.!?。！？;；])\s*)/u)
    .map(part => cleanSentence(part))
    .filter(part => part.length >= 14 && part.length <= 280)
}

function collectEntityMentions(facts: readonly ExtractedFactCandidate[]): ExtractedEntityMention[] {
  const byKey = new Map<string, ExtractedEntityMention>()
  for (const fact of facts) {
    for (const rawName of fact.entities) {
      const name = cleanEntityName(rawName)
      if (name.length < 2) continue
      const key = name.toLowerCase()
      if (byKey.has(key)) continue
      byKey.set(key, {
        name,
        type: classifyEntityType(name, fact.statement),
        context: fact.statement.slice(0, 220),
      })
    }
    for (const rel of fact.relations) {
      for (const endpoint of [rel.sourceEntity, rel.targetEntity]) {
        const name = cleanEntityName(endpoint)
        if (name.length < 2) continue
        const key = name.toLowerCase()
        if (byKey.has(key)) continue
        byKey.set(key, {
          name,
          type: classifyEntityType(name, fact.statement),
          context: fact.statement.slice(0, 220),
        })
      }
    }
  }
  return [...byKey.values()]
}

/**
 * Extract high-signal facts, preferences, entity-relation triples, procedures, typed entities, and an episodic
 * summary from a conversation turn. Pure and deterministic: requires no LLM call and produces stable results across
 * replays in both Chinese and English.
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
  const seenTriples = new Set<string>()
  const addTriple = (sourceEntity: string, relation: string, targetEntity: string, statement: string): void => {
    const src = cleanEntityName(sourceEntity)
    const dst = cleanEntityName(targetEntity)
    if (src.length < 2 || dst.length < 2 || src.toLowerCase() === dst.toLowerCase()) return
    if (CHINESE_STOP_PHRASES.has(src) || CHINESE_STOP_PHRASES.has(dst)) return
    const key = `${src.toLowerCase()}|${relation}|${dst.toLowerCase()}`
    if (seenTriples.has(key)) return
    seenTriples.add(key)
    const link: MemoryRelationLink = { sourceEntity: src, relation, targetEntity: dst, weight: 1 }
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

  // 4b. High-recall declarative fallback when a substantive turn carries concrete decisions/deliverables/entities
  //     without matching one of the rigid prefix templates above.
  if (facts.length === 0) {
    const sentences = splitMeaningfulSentences(stripMarkdownFormatting(combined))
    let addedFallback = 0
    for (const sentence of sentences) {
      if (addedFallback >= 3) break
      if (sentence.endsWith('?') || sentence.endsWith('？')) continue
      const matchesAction = HIGH_RECALL_DECLARATIVE_EN.test(sentence) || HIGH_RECALL_DECLARATIVE_ZH.test(sentence)
      if (!matchesAction) continue
      const entities = extractEntitiesWithLinks(sentence)
      if (entities.length === 0 && sentence.length < 22) continue
      pushFact({
        statement: sentence,
        kind: 'fact',
        entities,
        relations: [],
      })
      addedFallback += 1
    }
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
    entityMentions: collectEntityMentions(facts),
  }
}

const SOURCE_EPISODE_TAG: Readonly<Record<DocumentExtractionInput['sourceKind'], string>> = {
  page: '[文档]',
  comms: '[对话]',
  project: '[项目]',
  task: '[任务]',
  goal: '[目标]',
}

/**
 * Extract structured facts, entity-relation triples, typed entity mentions, and a human-readable episodic summary
 * from a workspace Space page, Comms channel thread, Project, Task, or Goal.
 * @param input - source kind, title, markdown/plain text body, and optional entity hints.
 * @returns bounded, deduplicated facts, entity mentions, and tagged episode summary.
 */
export function extractDocumentSignals(input: DocumentExtractionInput): ExtractedDocumentSignals {
  const title = cleanSentence(input.title).slice(0, 120)
  const defaultLayer = input.defaultLayer ?? (input.sourceKind === 'page' || input.sourceKind === 'goal' ? 'space' : 'project')
  const cleanedBody = stripMarkdownFormatting(input.body)
  const baseSignals = extractTurnSignals(`${title}\n${input.body}`, '')
  const facts: ExtractedFactCandidate[] = []
  const seen = new Set<string>()
  const baseEntities = [...new Set([
    ...(title.length >= 2 ? [title] : []),
    ...(input.extraEntities ?? []).map(cleanEntityName).filter(e => e.length >= 2),
  ])]

  const addFact = (candidate: ExtractedFactCandidate): void => {
    const norm = candidate.statement.normalize('NFC').toLowerCase()
    if (candidate.statement.length < 8 || seen.has(norm) || facts.length >= 8) return
    seen.add(norm)
    const mergedEntities = [...new Set([...candidate.entities, ...baseEntities])].slice(0, 10)
    facts.push({
      ...candidate,
      entities: mergedEntities,
      suggestedLayer: candidate.suggestedLayer ?? defaultLayer,
    })
  }

  for (const fact of baseSignals.facts) {
    addFact(fact)
  }

  // Extract structured markdown headings, key-value lines, and substantive bullet items.
  const lines = input.body.split(/\r?\n/u)
  let currentHeading = title
  for (const rawLine of lines) {
    if (facts.length >= 8) break
    const line = rawLine.trim()
    if (line.length === 0) continue
    const headingMatch = /^#{1,3}\s+(.{2,100})$/u.exec(line)
    if (headingMatch?.[1] !== undefined) {
      currentHeading = cleanSentence(headingMatch[1])
      continue
    }
    const bulletMatch = /^(?:[-*•]|\d+[.)、])\s+(.{10,240})$/u.exec(line)
    const kvMatch = bulletMatch === null ? /^([\p{Script=Han}A-Za-z0-9_ /]{2,28})\s*[:：]\s*(.{4,200})$/u.exec(line) : null
    if (kvMatch?.[1] !== undefined && kvMatch[2] !== undefined) {
      const key = cleanSentence(kvMatch[1])
      const val = cleanSentence(stripMarkdownFormatting(kvMatch[2]))
      if (val.length >= 4) {
        const entities = [...new Set([...extractEntitiesWithLinks(`${key} ${val}`), ...baseEntities])]
        const predicate = slugify(key).replaceAll('-', '_')
        const subject = title.length >= 2 ? title : currentHeading
        const firstEntity = entities[0]
        addFact({
          statement: `${subject} — ${key}: ${val}`,
          kind: 'fact',
          entities,
          entity: subject.length >= 2 ? subject : undefined,
          predicate: predicate.length >= 2 ? predicate : undefined,
          relations: entities.length >= 2 && subject.length >= 2 && firstEntity !== undefined && firstEntity !== subject
            ? [{ sourceEntity: subject, relation: predicate || 'mentions', targetEntity: firstEntity, weight: 0.8 }]
            : [],
          suggestedLayer: defaultLayer,
        })
      }
      continue
    }
    if (bulletMatch?.[1] !== undefined) {
      const text = cleanSentence(stripMarkdownFormatting(bulletMatch[1]))
      if (text.length >= 12) {
        const entities = extractEntitiesWithLinks(text)
        const prefix = currentHeading !== '' && !text.includes(currentHeading) ? `${currentHeading}: ` : ''
        addFact({
          statement: `${prefix}${text}`.slice(0, 260),
          kind: 'fact',
          entities,
          relations: [],
          suggestedLayer: defaultLayer,
        })
      }
    }
  }

  // Fallback to top informative sentences from the document body so non-bulleted pages & threads always yield facts.
  if (facts.length === 0) {
    const sentences = splitMeaningfulSentences(cleanedBody)
    for (const sentence of sentences.slice(0, 3)) {
      const entities = extractEntitiesWithLinks(sentence)
      const statement = title !== '' && !sentence.includes(title) ? `${title}: ${sentence}`.slice(0, 260) : sentence
      addFact({
        statement,
        kind: 'fact',
        entities,
        relations: [],
        suggestedLayer: defaultLayer,
      })
    }
  }

  // Connect document/project/task title to the top extracted entity when no explicit relation edge exists yet.
  const hasAnyRelation = facts.some(f => f.relations.length > 0)
  const firstFact = facts[0]
  if (!hasAnyRelation && firstFact !== undefined && title.length >= 2) {
    const target = firstFact.entities.find(entity => entity.toLowerCase() !== title.toLowerCase())
    if (target !== undefined) {
      const relName = input.sourceKind === 'page'
        ? 'documents'
        : input.sourceKind === 'comms'
          ? 'discusses'
          : input.sourceKind === 'goal'
            ? 'targets'
            : 'relates_to'
      facts[0] = {
        ...firstFact,
        relations: [{ sourceEntity: title, relation: relName, targetEntity: target, weight: 0.85 }],
      }
    }
  }

  const tag = SOURCE_EPISODE_TAG[input.sourceKind]
  const preview = cleanSentence(cleanedBody).slice(0, 220)
  const episodeSummary = preview.length > 0
    ? `${tag} ${title || input.sourceId} — ${preview}`
    : `${tag} ${title || input.sourceId}`

  const mentions = collectEntityMentions(facts)
  const seenMentionKeys = new Set(mentions.map(m => m.name.toLowerCase()))
  if (title.length >= 2 && !seenMentionKeys.has(title.toLowerCase())) {
    const titleType: ExtractedEntityType = input.sourceKind === 'page'
      ? 'document'
      : input.sourceKind === 'project' || input.sourceKind === 'task' || input.sourceKind === 'goal'
        ? 'project'
        : 'concept'
    mentions.unshift({ name: title, type: titleType, context: episodeSummary.slice(0, 220) })
  }

  return {
    facts,
    episodeSummary,
    entityMentions: mentions,
  }
}
