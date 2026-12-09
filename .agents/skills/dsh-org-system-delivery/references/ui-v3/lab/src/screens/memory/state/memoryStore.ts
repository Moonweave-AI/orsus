/**
 * Unified Memory Store & Dataset Projection (`memoryStore.ts`).
 * Maps real workspace memory records, typed entities, bi-temporal relationships, sources,
 * and communities into a clean graph/list model, plus a deterministic Barabasi-Albert
 * small-world benchmark generator for 100 / 1,000 / 10,000 node performance verification.
 */
import { useMemo } from 'react'
import { usePeople, useStore, type Id, type Loc, type Text } from '../../../store/index.ts'
import {
  getMem,
  type MemoryCommunity,
  type MemoryConflict,
  type MemoryEdge,
  type MemoryEntity,
  type MemoryKind,
  type MemoryLayer,
  type MemoryRecord,
  type MemoryRelationKind,
  type MemorySourceDoc,
} from '../../../store/domains/memory.ts'
import { loc } from '../../../i18n/index.ts'
import type { Lang } from '../../../shared.ts'
import type { LucideIconName } from '../design/icons.tsx'
import { iconForObjectKind } from '../design/icons.tsx'

export type MemoryCategory = 'knowledge' | 'preference' | 'episode' | 'procedure'
export type DatasetScale = 'workspace' | 100 | 1000 | 10000

export type UnifiedNodeType =
  | MemoryCategory
  | 'person'
  | 'project'
  | 'agent'
  | 'document'
  | 'system'
  | 'concept'

export interface UnifiedSourceRef {
  readonly id: string
  readonly title: string
  readonly subtitle: string
  readonly kind: string
  readonly route?: string | undefined
  readonly at: number
}

export interface UnifiedHistoryItem {
  readonly id: string
  readonly version: number
  readonly title: string
  readonly statement: string
  readonly validFrom: number
  readonly invalidAt?: number | undefined
  readonly current: boolean
}

export interface GraphNodeData {
  readonly id: string
  readonly isMemory: boolean
  readonly recordId?: string | undefined
  readonly entityId?: string | undefined
  readonly title: string
  readonly summary: string
  readonly content: string
  readonly category?: MemoryCategory | undefined
  readonly objectType: UnifiedNodeType
  readonly icon: LucideIconName
  readonly scopeLayer: MemoryLayer
  readonly scopeId: string
  readonly createdBy: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly status: 'active' | 'pinned' | 'paused' | 'archived'
  readonly pinned: boolean
  readonly paused: boolean
  readonly communityId: string
  readonly communityIndex: number
  readonly degree: number
  readonly importance: number
  readonly accessCount?: number | undefined
  readonly tokenCount?: number | undefined
  readonly validFrom: number
  readonly invalidAt?: number | undefined
  readonly sources: readonly UnifiedSourceRef[]
  readonly history: readonly UnifiedHistoryItem[]
  readonly linkedRoute?: string | undefined
  readonly rawRecord?: MemoryRecord | undefined
}

export interface GraphEdgeData {
  readonly id: string
  readonly source: string
  readonly target: string
  readonly predicate: string
  readonly relationKind: MemoryRelationKind
  readonly explicit: boolean
  readonly weight: number
  readonly validFrom: number
  readonly invalidAt?: number | undefined
  readonly evidenceIds: readonly string[]
}

export interface CommunityData {
  readonly id: string
  readonly label: string
  readonly summary: string
  readonly colorIndex: number
  readonly nodeIds: readonly string[]
  readonly edgeCount: number
  readonly representativeIds: readonly string[]
}

export interface ConflictItem {
  readonly id: string
  readonly entityName: string
  readonly predicate: string
  readonly reason: string
  readonly existing: MemoryRecord
  readonly candidate: MemoryRecord
  readonly createdAt: number
}

export interface MemoryDataset {
  readonly scale: DatasetScale
  readonly nodes: readonly GraphNodeData[]
  readonly nodeById: ReadonlyMap<string, GraphNodeData>
  readonly edges: readonly GraphEdgeData[]
  readonly edgeById: ReadonlyMap<string, GraphEdgeData>
  readonly memories: readonly GraphNodeData[]
  readonly communities: readonly CommunityData[]
  readonly communityById: ReadonlyMap<string, CommunityData>
  readonly conflicts: readonly ConflictItem[]
  readonly adjacency: ReadonlyMap<string, readonly { edgeId: string; neighborId: string; direction: 'out' | 'in' }[]>
}

export function mapMemoryCategory(kind: MemoryKind): MemoryCategory {
  if (kind === 'preference') return 'preference'
  if (kind === 'episode') return 'episode'
  if (kind === 'procedure') return 'procedure'
  return 'knowledge'
}

export function unmapMemoryCategory(cat: MemoryCategory): MemoryKind {
  if (cat === 'knowledge') return 'fact'
  return cat
}

function resolveText(t: Text, lang: Lang): string {
  return loc(t, lang)
}

function buildAdjacency(
  nodes: readonly GraphNodeData[],
  edges: readonly GraphEdgeData[],
): Map<string, { edgeId: string; neighborId: string; direction: 'out' | 'in' }[]> {
  const adj = new Map<string, { edgeId: string; neighborId: string; direction: 'out' | 'in' }[]>()
  for (const n of nodes) adj.set(n.id, [])
  for (const e of edges) {
    const sList = adj.get(e.source)
    const tList = adj.get(e.target)
    if (sList && tList) {
      sList.push({ edgeId: e.id, neighborId: e.target, direction: 'out' })
      tList.push({ edgeId: e.id, neighborId: e.source, direction: 'in' })
    }
  }
  return adj
}

/** Build the live workspace dataset from the Cantilune Design Lab store. */
function buildWorkspaceDataset(
  spaceId: Id,
  lang: Lang,
  mem: ReturnType<typeof getMem>,
  peopleById: ReadonlyMap<string, string>,
): MemoryDataset {
  const spaceComms = mem.communities.filter((c) => c.spaceId === spaceId)
  const commIndexMap = new Map<string, number>()
  spaceComms.forEach((c, idx) => { commIndexMap.set(c.id, idx % 5) })
  const defaultCommId = spaceComms[0]?.id ?? 'comm-default'

  const spaceSources = new Map<string, MemorySourceDoc>()
  for (const src of mem.sources) {
    if (src.spaceId === spaceId) spaceSources.set(src.id, src)
  }

  const allSpaceMemories = mem.memories.filter((m) => m.spaceId === spaceId)
  const memById = new Map(allSpaceMemories.map((m) => [m.id, m]))
  const activeMemories = allSpaceMemories.filter((m) => !m.archivedAt && !m.supersededById)
  const spaceEntities = mem.entities.filter((e) => e.spaceId === spaceId)
  const entityById = new Map<string, MemoryEntity>(spaceEntities.map((e) => [e.id, e]))

  // Helper: assemble bi-temporal revision chain for a memory record
  const historyOf = (rec: MemoryRecord): UnifiedHistoryItem[] => {
    const chain: MemoryRecord[] = [rec]
    let cur = rec
    let guard = 0
    while (cur.supersedesId && guard < 12) {
      const prev = memById.get(cur.supersedesId)
      if (!prev) break
      chain.push(prev)
      cur = prev
      guard++
    }
    if (chain.length <= 1) return []
    return chain.map((item, idx) => ({
      id: item.id,
      version: item.version,
      title: resolveText(item.title, lang),
      statement: resolveText(item.statement, lang),
      validFrom: item.validFrom,
      invalidAt: item.invalidAt,
      current: idx === 0,
    }))
  }

  const rawNodes: Omit<GraphNodeData, 'degree' | 'importance'>[] = []

  // 1. Add active memory records as primary nodes
  for (const rec of activeMemories) {
    const cat = mapMemoryCategory(rec.kind)
    const primaryEnt = (rec.subjectEntityId ? entityById.get(rec.subjectEntityId) : undefined)
      ?? (rec.entityIds[0] ? entityById.get(rec.entityIds[0]) : undefined)
    const commId = primaryEnt?.communityId ?? defaultCommId
    const srcDoc = spaceSources.get(rec.sourceId)
    const sources: UnifiedSourceRef[] = [
      {
        id: rec.sourceId,
        title: resolveText(srcDoc?.title ?? rec.sourceTitle, lang),
        subtitle: srcDoc ? resolveText(srcDoc.subtitle, lang) : rec.sourceKind,
        kind: rec.sourceKind,
        route: rec.sourceRoute ?? srcDoc?.targetRoute,
        at: srcDoc?.ingestedAt ?? rec.createdAt,
      },
    ]
    const creatorName = rec.agentId
      ? (peopleById.get(rec.agentId) ?? (lang === 'zh' ? '记忆智能体' : 'Memory Agent'))
      : (lang === 'zh' ? '记忆整理引擎' : 'Memory Agent')

    const title = resolveText(rec.title, lang)
    const content = resolveText(rec.statement, lang)
    rawNodes.push({
      id: `mem:${rec.id}`,
      isMemory: true,
      recordId: rec.id,
      title,
      summary: content,
      content,
      category: cat,
      objectType: cat,
      icon: iconForObjectKind(cat),
      scopeLayer: rec.layer,
      scopeId: rec.scopeId,
      createdBy: creatorName,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      status: rec.archivedAt ? 'archived' : rec.paused ? 'paused' : rec.pinned ? 'pinned' : 'active',
      pinned: rec.pinned,
      paused: rec.paused,
      communityId: commId,
      communityIndex: commIndexMap.get(commId) ?? 0,
      accessCount: rec.accessCount,
      tokenCount: rec.tokenCount,
      validFrom: rec.validFrom,
      invalidAt: rec.invalidAt,
      sources,
      history: historyOf(rec),
      rawRecord: rec,
    })
  }

  // 2. Add typed entity objects
  for (const ent of spaceEntities) {
    const relatedMemories = activeMemories.filter((m) => m.entityIds.includes(ent.id))
    const sources: UnifiedSourceRef[] = []
    const seenSrc = new Set<string>()
    for (const m of relatedMemories) {
      if (seenSrc.has(m.sourceId)) continue
      seenSrc.add(m.sourceId)
      const doc = spaceSources.get(m.sourceId)
      sources.push({
        id: m.sourceId,
        title: resolveText(doc?.title ?? m.sourceTitle, lang),
        subtitle: doc ? resolveText(doc.subtitle, lang) : m.sourceKind,
        kind: m.sourceKind,
        route: m.sourceRoute ?? doc?.targetRoute,
        at: doc?.ingestedAt ?? m.createdAt,
      })
    }
    const name = resolveText(ent.name, lang)
    const summary = resolveText(ent.summary, lang)
    rawNodes.push({
      id: ent.id,
      isMemory: false,
      entityId: ent.id,
      title: name,
      summary,
      content: summary,
      objectType: ent.entityType,
      icon: iconForObjectKind(ent.entityType),
      scopeLayer: 'space',
      scopeId: spaceId,
      createdBy: lang === 'zh' ? '实体图谱' : 'Entity Graph',
      createdAt: ent.updatedAt - 86_400_000 * 10,
      updatedAt: ent.updatedAt,
      status: 'active',
      pinned: false,
      paused: false,
      communityId: ent.communityId,
      communityIndex: commIndexMap.get(ent.communityId) ?? 0,
      validFrom: ent.updatedAt - 86_400_000 * 10,
      sources,
      history: [],
      linkedRoute: ent.linkedRoute,
    })
  }

  const nodeIdSet = new Set(rawNodes.map((n) => n.id))
  const edges: GraphEdgeData[] = []
  const edgePairSeen = new Set<string>()

  const pushEdge = (e: GraphEdgeData): void => {
    if (!nodeIdSet.has(e.source) || !nodeIdSet.has(e.target) || e.source === e.target) return
    const key = `${e.source}->${e.target}:${e.predicate}`
    if (edgePairSeen.has(key)) return
    edgePairSeen.add(key)
    edges.push(e)
  }

  // Explicit entity-to-entity and temporal edges
  for (const e of mem.edges) {
    if (e.spaceId !== spaceId || e.invalidAt) continue
    pushEdge({
      id: e.id,
      source: e.sourceId,
      target: e.targetId,
      predicate: resolveText(e.relation, lang),
      relationKind: e.relationKind,
      explicit: true,
      weight: e.weight,
      validFrom: e.validFrom,
      invalidAt: e.invalidAt,
      evidenceIds: e.factId ? [`mem:${e.factId}`] : [],
    })
  }

  // Memory -> referenced Entity links (clean concise predicates, testing long predicates too)
  for (const rec of activeMemories) {
    const mNodeId = `mem:${rec.id}`
    const primaryPredicate = rec.predicate
      ? resolveText(rec.predicate, lang)
      : rec.kind === 'preference'
        ? (lang === 'zh' ? '偏好作用于' : 'prefers')
        : rec.kind === 'procedure'
          ? (lang === 'zh' ? '执行流程' : 'applies to')
          : (lang === 'zh' ? '关联实体' : 'related to')

    rec.entityIds.forEach((eid, idx) => {
      if (!nodeIdSet.has(eid)) return
      const pred = idx === 0
        ? primaryPredicate
        : rec.kind === 'mental-model'
          ? (lang === 'zh' ? '综合归纳' : 'synthesizes')
          : rec.kind === 'episode'
            ? (lang === 'zh' ? '记录来源' : 'derived from')
            : (lang === 'zh' ? '涉及' : 'mentions')
      pushEdge({
        id: `rel:${rec.id}:${eid}`,
        source: mNodeId,
        target: eid,
        predicate: pred,
        relationKind: idx === 0 ? 'semantic' : 'source',
        explicit: idx === 0,
        weight: idx === 0 ? 0.85 : 0.55,
        validFrom: rec.validFrom,
        evidenceIds: [mNodeId],
      })
    })
  }

  // Compute degree and importance
  const degMap = new Map<string, number>()
  for (const e of edges) {
    degMap.set(e.source, (degMap.get(e.source) ?? 0) + 1)
    degMap.set(e.target, (degMap.get(e.target) ?? 0) + 1)
  }
  const maxDeg = Math.max(1, ...degMap.values())

  const nodes: GraphNodeData[] = rawNodes.map((n) => {
    const deg = degMap.get(n.id) ?? 0
    const pinBoost = n.pinned ? 0.22 : 0
    const kindBoost = !n.isMemory ? 0.14 : n.rawRecord?.kind === 'mental-model' ? 0.18 : 0
    const importance = Math.min(1, (deg / maxDeg) * 0.72 + pinBoost + kindBoost)
    return { ...n, degree: deg, importance }
  })

  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const edgeById = new Map(edges.map((e) => [e.id, e]))
  const adjacency = buildAdjacency(nodes, edges)

  // Communities with member stats & top representative concepts
  const communities: CommunityData[] = spaceComms.map((c: MemoryCommunity, idx: number) => {
    const members = nodes.filter((n) => n.communityId === c.id)
    const memberSet = new Set(members.map((m) => m.id))
    let edgeCount = 0
    for (const e of edges) {
      if (memberSet.has(e.source) || memberSet.has(e.target)) edgeCount++
    }
    const reps = [...members]
      .sort((a, b) => b.degree - a.degree || b.importance - a.importance)
      .slice(0, 5)
      .map((m) => m.id)
    return {
      id: c.id,
      label: resolveText(c.label, lang),
      summary: resolveText(c.summary, lang),
      colorIndex: idx % 5,
      nodeIds: members.map((m) => m.id),
      edgeCount,
      representativeIds: reps,
    }
  })

  // Pending conflicts for Review Queue
  const conflicts: ConflictItem[] = mem.conflicts
    .filter((c: MemoryConflict) => c.spaceId === spaceId && c.status === 'pending')
    .map((c) => {
      const existing = memById.get(c.existingFactId)
      const candidate = memById.get(c.candidateFactId)
      if (!existing || !candidate) return null
      const ent = entityById.get(c.entityId)
      return {
        id: c.id,
        entityName: ent ? resolveText(ent.name, lang) : c.entityId,
        predicate: resolveText(c.predicate, lang),
        reason: resolveText(c.reason, lang),
        existing,
        candidate,
        createdAt: c.createdAt,
      }
    })
    .filter((x): x is ConflictItem => x !== null)

  return {
    scale: 'workspace',
    nodes,
    nodeById,
    edges,
    edgeById,
    memories: nodes.filter((n) => n.isMemory),
    communities,
    communityById: new Map(communities.map((c) => [c.id, c])),
    conflicts,
    adjacency,
  }
}

/* ---- Deterministic 100 / 1,000 / 10,000 node Scale-Free Benchmark Generator ---- */

const benchmarkCache = new Map<string, MemoryDataset>()

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const BENCH_TOPICS: readonly { id: string; en: string; zh: string; summaryEn: string; summaryZh: string; seedsEn: readonly string[]; seedsZh: readonly string[] }[] = [
  {
    id: 'bench-arch',
    en: 'Distributed Runtime & Storage',
    zh: '分布式运行时与持久化',
    summaryEn: 'Bi-temporal storage, WAL indexing, sandbox boundaries, and retrieval pipelines.',
    summaryZh: '双时态存储、WAL 索引、沙箱边界与混合检索管线。',
    seedsEn: ['SQLite WAL Compaction', 'Bi-Temporal Indexing', 'Seatbelt Read Isolation', 'Hybrid RRF Scoring', 'Zero-Downtime Migration', 'Embedding Cache Invalidation'],
    seedsZh: ['跨地域分布式记忆同步与双时态冲突仲裁机制', 'SQLite WAL 增量压缩策略', 'Seatbelt 敏感凭证只读隔离边界', '多跳实体图谱个性化召回', '零停机热升级状态迁移', '语义向量索引缓存失效协议'],
  },
  {
    id: 'bench-ux',
    en: 'Interface Craft & Visual Systems',
    zh: '界面秩序与视觉设计系统',
    summaryEn: 'Typography tokens, monochrome craft, semantic zoom, and progressive disclosure.',
    summaryZh: '统一排版规范、极简灰阶克制审美、语义缩放与渐进式信息披露。',
    seedsEn: ['Visual preferences', 'Semantic Zoom LOD', 'Label Deconfliction Engine', 'Monochrome Surface Scale', 'Contextual Inspector Flow', 'Keyboard Command Grammar'],
    seedsZh: ['极简黑白灰界面视觉与低饱和紫强调偏好', '空间感知语义缩放多层级细节渲染', '屏幕空间标签避碰与迟滞稳定机制', '上下文敏感详情侧栏属性布局', '无边框平铺列表信息密度准则', '键盘优先命令面板交互规范'],
  },
  {
    id: 'bench-ops',
    en: 'Release & Multi-Agent Coordination',
    zh: '发布流水线与多智能体协作',
    summaryEn: 'Automated rollbacks, release freeze windows, escalation caps, and agent handoffs.',
    summaryZh: '自动回滚预案、发布冻结窗口、审批阈值与智能体交接。',
    seedsEn: ['Rollback Trigger Policy', 'Release Freeze Window', 'Overnight Triage Playbook', 'Refund Approval Cap', 'Fixture Hash Determinism', 'Agent Offboarding Protocol'],
    seedsZh: ['持续十分钟错误率超阈值自动回滚操作手册', '每周发布冻结窗口与紧急热修审批流', '夜间客户工单分级与退款升级规则', '超过两百美元支出人工复核上限', '导出快照夹具确定性路径排序流程', '常驻智能体下线与记忆交接检查单'],
  },
  {
    id: 'bench-research',
    en: 'Customer Research & Growth',
    zh: '企业客户调研与市场洞察',
    summaryEn: 'Enterprise SSO blockers, metered billing transition, and pilot synthesis.',
    summaryZh: '企业 SSO 阻塞项、按量计费迁移与试点客户反馈综合。',
    seedsEn: ['Enterprise SAML SSO', 'Usage-Based Proration', 'Northwind Pilot Notes', 'Audit Log Compliance', 'Competitor Pricing Matrix', 'Onboarding Friction Study'],
    seedsZh: ['企业级单点登录前置配置与权限审计强需求', '按量计费按月折算与发票对账重构', 'Northwind 企业试点工单与计费复盘', '企业买家合规日志验收关键指标', '头部竞品定价向按量迁移基准调研', '新团队管理员首次引导阻塞访谈记录'],
  },
  {
    id: 'bench-science',
    en: 'Evaluation & Retrieval Metrics',
    zh: '检索评测与模型基准',
    summaryEn: 'Recall latency budgets, contradiction precision, and long-horizon memory retention.',
    summaryZh: '召回延迟预算、冲突检测精确率与长周期记忆保持。',
    seedsEn: ['Multi-Hop Recall Eval', 'Contradiction Detection', 'Token Budget Packing', 'Long-Horizon Retention', 'Graph Density Benchmark', 'Latency P99 Guardrail'],
    seedsZh: ['长周期多跳记忆召回准确率评测基线', '事实冲突自动识别与人工仲裁闭环', '严格上下文窗口预算内记忆打包策略', '万级节点力导向渲染帧率与内存监控', '高密度子图标签空间裕度自适应评估', '端到端混合检索 P99 延迟护栏'],
  },
]

const BENCH_PREDICATES: readonly { en: string; zh: string; kind: MemoryRelationKind }[] = [
  { en: 'supports', zh: '支撑', kind: 'semantic' },
  { en: 'prefers', zh: '偏好', kind: 'semantic' },
  { en: 'derived from', zh: '源自', kind: 'source' },
  { en: 'applies to', zh: '适用于', kind: 'semantic' },
  { en: 'supersedes legacy policy', zh: '替代旧策略', kind: 'temporal' },
  { en: 'depends on', zh: '依赖于', kind: 'causal' },
  { en: 'validates against', zh: '校验于', kind: 'causal' },
  { en: 'related to', zh: '关联', kind: 'semantic' },
]

const BENCH_CATS: readonly MemoryCategory[] = ['knowledge', 'preference', 'episode', 'procedure']
const BENCH_LAYERS: readonly MemoryLayer[] = ['global', 'space', 'project', 'agent', 'session']

function buildBenchmarkDataset(count: 100 | 1000 | 10000, lang: Lang): MemoryDataset {
  const key = `${count}:${lang}`
  const hit = benchmarkCache.get(key)
  if (hit) return hit

  const rng = mulberry32(count * 7919 + 42)
  const now = Date.now()
  const rawNodes: Omit<GraphNodeData, 'degree' | 'importance'>[] = []
  const commMembers: number[][] = BENCH_TOPICS.map(() => [])

  for (let i = 0; i < count; i++) {
    const commIdx = i % BENCH_TOPICS.length
    const topic = BENCH_TOPICS[commIdx]!
    const seeds = lang === 'zh' ? topic.seedsZh : topic.seedsEn
    const seedTitle = seeds[Math.floor(i / BENCH_TOPICS.length) % seeds.length]!
    const seq = Math.floor(i / (BENCH_TOPICS.length * seeds.length))
    const title = seq === 0 ? seedTitle : `${seedTitle} #${seq + 1}`
    const cat = BENCH_CATS[i % BENCH_CATS.length]!
    const layer = BENCH_LAYERS[i % BENCH_LAYERS.length]!
    const isEntity = i < Math.min(25, Math.floor(count * 0.12))
    const objType: UnifiedNodeType = isEntity ? (['project', 'agent', 'system', 'person', 'concept'][i % 5] as UnifiedNodeType) : cat
    const ageMs = Math.floor(rng() * 14 * 86_400_000)
    const updatedAt = now - ageMs
    const summary = lang === 'zh'
      ? `${topic.summaryZh}（节点 #${i + 1}，包含语义与上下文关联记录）`
      : `${topic.summaryEn} (Record #${i + 1} with semantic and source links.)`

    commMembers[commIdx]!.push(i)
    rawNodes.push({
      id: `bn-${i}`,
      isMemory: !isEntity,
      recordId: !isEntity ? `bn-${i}` : undefined,
      entityId: isEntity ? `bn-${i}` : undefined,
      title,
      summary,
      content: summary,
      category: isEntity ? undefined : cat,
      objectType: objType,
      icon: iconForObjectKind(objType),
      scopeLayer: layer,
      scopeId: `${layer}:bench`,
      createdBy: lang === 'zh' ? '记忆整理引擎' : 'Memory Agent',
      createdAt: updatedAt - 3_600_000 * 6,
      updatedAt,
      status: i < 4 ? 'pinned' : 'active',
      pinned: i < 4,
      paused: false,
      communityId: topic.id,
      communityIndex: commIdx,
      accessCount: Math.floor(rng() * 40),
      tokenCount: 24 + Math.floor(rng() * 48),
      validFrom: updatedAt - 3_600_000 * 6,
      sources: [
        {
          id: `bsrc-${commIdx}`,
          title: lang === 'zh' ? `${topic.zh} · 原始记录` : `${topic.en} · Source log`,
          subtitle: lang === 'zh' ? '会话证据' : 'Conversation · Verified',
          kind: 'session',
          at: updatedAt,
        },
      ],
      history: [],
    })
  }

  // Natural Barabasi-Albert preferential attachment inside communities + sparse bridges
  const edges: GraphEdgeData[] = []
  const deg = new Int32Array(count)
  const targetEdgesPerNode = count >= 10000 ? 1.6 : count >= 1000 ? 1.9 : 2.2

  for (let i = 1; i < count; i++) {
    const commIdx = i % BENCH_TOPICS.length
    const members = commMembers[commIdx]!
    const localPos = Math.floor(i / BENCH_TOPICS.length)
    const mEdges = rng() < (targetEdgesPerNode - Math.floor(targetEdgesPerNode))
      ? Math.ceil(targetEdgesPerNode)
      : Math.floor(targetEdgesPerNode)

    for (let k = 0; k < mEdges; k++) {
      let targetIdx: number
      if (localPos > 0 && rng() < 0.86) {
        // Preferential hub sampling within the same community
        const hubPick = Math.floor(Math.pow(rng(), 2.2) * localPos)
        targetIdx = members[hubPick]!
      } else {
        // Cross-community bridge edge
        const hubPick = Math.floor(Math.pow(rng(), 2.0) * i)
        targetIdx = hubPick
      }
      if (targetIdx === i || targetIdx < 0) continue
      const pred = BENCH_PREDICATES[(i + k) % BENCH_PREDICATES.length]!
      deg[i] = (deg[i] ?? 0) + 1
      deg[targetIdx] = (deg[targetIdx] ?? 0) + 1
      edges.push({
        id: `be-${edges.length}`,
        source: `bn-${i}`,
        target: `bn-${targetIdx}`,
        predicate: lang === 'zh' ? pred.zh : pred.en,
        relationKind: pred.kind,
        explicit: k === 0,
        weight: k === 0 ? 0.85 : 0.5,
        validFrom: now - 86_400_000,
        evidenceIds: [`bn-${i}`],
      })
    }
  }

  let maxDeg = 1
  for (let i = 0; i < count; i++) {
    if ((deg[i] ?? 0) > maxDeg) maxDeg = deg[i]!
  }

  const nodes: GraphNodeData[] = rawNodes.map((n, idx) => {
    const d = deg[idx] ?? 0
    const imp = Math.min(1, Math.log1p(d) / Math.log1p(maxDeg) * 0.85 + (n.pinned ? 0.15 : 0))
    return { ...n, degree: d, importance: imp }
  })

  const nodeById = new Map(nodes.map((n) => [n.id, n]))
  const edgeById = new Map(edges.map((e) => [e.id, e]))
  const adjacency = buildAdjacency(nodes, edges)

  const communities: CommunityData[] = BENCH_TOPICS.map((t, idx) => {
    const ids = commMembers[idx]!.map((ni) => `bn-${ni}`)
    const reps = [...commMembers[idx]!]
      .sort((a, b) => (deg[b] ?? 0) - (deg[a] ?? 0))
      .slice(0, 5)
      .map((ni) => `bn-${ni}`)
    return {
      id: t.id,
      label: lang === 'zh' ? t.zh : t.en,
      summary: lang === 'zh' ? t.summaryZh : t.summaryEn,
      colorIndex: idx % 5,
      nodeIds: ids,
      edgeCount: Math.round(ids.length * targetEdgesPerNode),
      representativeIds: reps,
    }
  })

  const dataset: MemoryDataset = {
    scale: count,
    nodes,
    nodeById,
    edges,
    edgeById,
    memories: nodes.filter((n) => n.isMemory),
    communities,
    communityById: new Map(communities.map((c) => [c.id, c])),
    conflicts: [],
    adjacency,
  }
  benchmarkCache.set(key, dataset)
  return dataset
}

/** Reactive hook returning the active MemoryDataset (live workspace or benchmark scale). */
export function useMemoryDataset(scale: DatasetScale, lang: Lang): MemoryDataset {
  const spaceId = useStore((s) => s.currentSpaceId)
  const memRaw = useStore((s) => s.mem)
  const people = usePeople()

  const peopleById = useMemo(() => {
    const m = new Map<string, string>()
    for (const p of people) m.set(p.id, resolveText(p.name, lang))
    return m
  }, [people, lang])

  return useMemo(() => {
    if (scale !== 'workspace') {
      return buildBenchmarkDataset(scale, lang)
    }
    const mem = getMem(memRaw)
    return buildWorkspaceDataset(spaceId ?? 'sp-moonloom', lang, mem, peopleById)
  }, [scale, spaceId, memRaw, peopleById, lang])
}

export type { MemoryLayer, MemoryRelationKind, Loc }
