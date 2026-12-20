/** Ch. 9.10 live dual-index embedding upgrade/rollback e2e suite against PG17 + `127.0.0.1:8765`. */

import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { EmbeddingSpaceError } from '../src/index.ts'
import type { PgMemoryEngine } from '../src/index.ts'
import {
  createIsolatedTestDatabase,
  createTestTenant,
  type IsolatedTestDatabase,
} from './helpers/pg-test-env.ts'
import { summarizeLatencies } from './helpers/soak-stats.ts'

const requestedReport = process.env.MEMORY_DUAL_INDEX_REPORT_OUT?.trim()
const REPORT_PATH = requestedReport ? resolve(requestedReport) : undefined
const MODEL_WORKER_URL = process.env.MEMORY_MODEL_WORKER_URL ?? 'http://127.0.0.1:8765'

interface WorkerEmbedResponse {
  readonly request_id: string
  readonly model_id: string
  readonly model_revision: string
  readonly tokenizer_revision: string
  readonly embedding_space_id: string
  readonly pooling: 'last_valid_token' | 'cls_token'
  readonly query_template_version: string
  readonly document_template_version: string
  readonly dimensions: number
  readonly raw_dimensions: number
  readonly normalize: boolean
  readonly dtype: string
  readonly device: string
  readonly vectors: readonly (readonly number[])[]
  readonly raw_norms: readonly number[]
  readonly latency_ms: number
}

async function callLiveModelWorkerEmbed(params: {
  readonly requestId: string
  readonly role: 'query' | 'document'
  readonly texts: readonly string[]
  readonly truncateDim?: number | null
}): Promise<WorkerEmbedResponse> {
  const res = await fetch(`${MODEL_WORKER_URL}/internal/embed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      request_id: params.requestId,
      model: 'Qwen/Qwen3-Embedding-0.6B',
      role: params.role,
      texts: [...params.texts],
      truncate_dim: params.truncateDim ?? null,
      normalize: true,
    }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) {
    throw new Error(`Model worker /internal/embed failed with HTTP ${String(res.status)}: ${await res.text()}`)
  }
  return (await res.json()) as WorkerEmbedResponse
}

interface MigrationCorpusEntry {
  readonly key: string
  readonly title: string
  readonly text: string
  readonly code: string
}

const DUAL_INDEX_CORPUS: readonly MigrationCorpusEntry[] = [
  {
    key: 'db_staging_pg17',
    title: 'Staging 数据库迁移 PostgreSQL 17',
    text: '团队决定在 2026-12-05 将 staging 环境从 SQLite 统一迁移到 PostgreSQL 17 以验证并发事务和排他约束。',
    code: 'fact_versions_single_slot_valid_excl btree_gist',
  },
  {
    key: 'db_prod_sqlite',
    title: '生产环境保留 SQLite',
    text: '生产环境 production 目前仍然保留 SQLite，在 staging 压力测试全部通过前不执行迁移。',
    code: 'sqlite_wal_mode busy_timeout',
  },
  {
    key: 'rls_pool_isolation',
    title: 'PostgreSQL 行级安全与连接池隔离',
    text: '应用连接池使用非表主 NOBYPASSRLS 的 memory_app 角色，每条短事务通过 SET LOCAL app.tenant_id 隔离租户。',
    code: 'set_config app.tenant_id NOBYPASSRLS FORCE ROW LEVEL SECURITY',
  },
  {
    key: 'lease_fence_reaper',
    title: '任务租约围栏与僵尸提交拦截',
    text: '后台队列采用 FOR UPDATE SKIP LOCKED 领取任务，提交时在锁内校验 clock_timestamp 与 fence，防止过期 worker 覆盖结果。',
    code: 'FOR UPDATE SKIP LOCKED lockAndAssertJobLeaseInTx reapExpiredLeases',
  },
  {
    key: 'bm25_cjk_paradedb',
    title: 'ParadeDB 真实 BM25 中文与代码检索',
    text: '稀疏检索使用 ParadeDB pg_search 的真实 BM25，正文配置 ICU 中文分词，代码字段使用 source_code 分词器，禁止把 ts_rank 标成 BM25。',
    code: 'pdb.icu pdb.source_code pdb.score',
  },
  {
    key: 'pgvector_space_isolation',
    title: 'pgvector 向量空间隔离与精确回退',
    text: '同为 1024 维的不同 embedding 模型必须分属不同 embedding_space_id，开启 hnsw.iterative_scan 并在强过滤召回不足 K 条时退回精确扫描。',
    code: 'embedding_space_id vector_cosine_ops hnsw.iterative_scan',
  },
  {
    key: 'bitemporal_visibility',
    title: '双时间轴历史视图查询',
    text: '事实版本同时保存 valid_from/valid_to 现实有效区间与 recorded_from/recorded_to 系统记录区间，防止离线评测出现未来信息泄漏。',
    code: 'DATA-01 valid_from valid_to recorded_from recorded_to',
  },
  {
    key: 'deletion_closure_survivor',
    title: '递归删除闭包与独立来源幸存事实重验',
    text: '删除源观测后沿 evidence_edges 递归计算 D_closure 清除摘要、向量、全文与缓存；仍有独立有效证据的事实转入 pending_revalidation。',
    code: 'LIFE-02 D_closure pending_revalidation',
  },
  {
    key: 'backup_tombstone_replay',
    title: '备份恢复防复活机制',
    text: '从旧 pg_dump 恢复数据库后必须在开放读取前先重放外部持久化 tombstone 清单、递增 deletion_epoch 并重建全部投影索引。',
    code: 'restore_with_tombstones.sh REINDEX SCHEMA memory',
  },
  {
    key: 'contiguous_watermark_gap',
    title: '连续完成前缀投影水位',
    text: '投影水位记录 namespace_change_log 的连续已完成前缀，当位置 41 失败而 42 成功时水位保持 40，严禁使用 MAX(position)。',
    code: 'projection_offsets contiguous_position advanceContiguousWatermark',
  },
  {
    key: 'fsrs_activation_gate',
    title: 'FSRS 记忆激活门控与历史查询旁路',
    text: '在 evidence_balanced 默认配置中 FSRS 状态只记录不参与线上排序；启用门控时对历史查询与硬约束旁路，防止旧关键决策被降权。',
    code: 'RET-07 evidence_balanced fsrs_state',
  },
  {
    key: 'feedback_checkpoint_replay',
    title: '迟到与更正反馈的检查点重放',
    text: '更正既有复习评级保留同一逻辑 review_id 并递增 revision，从检查点按时间顺序重放以杜绝重复强化。',
    code: 'review_history superseded_by_revision applyFeedback',
  },
  {
    key: 'read_linearization_gate',
    title: '最终读线性化门控与曝光回执',
    text: 'Context Pack 渲染完成后在短事务内对 scope_state 取共享锁核验 ACL、版本、lineage 和 read_barrier_until，写入曝光回执。',
    code: 'linearizeRead memory_exposures read_barrier_until',
  },
  {
    key: 'slot_advisory_lock',
    title: '单值槽并发 NEW 串行化协议',
    text: '两个 worker 并发向空单值槽写入冲突值时通过排序后的 pg_advisory_xact_lock 串行化，并由 btree_gist 排他约束提供第二道防线。',
    code: 'DB-01 k_slot pg_advisory_xact_lock',
  },
  {
    key: 'source_idempotency_409',
    title: '源事件幂等键与内容哈希冲突检测',
    text: '相同 source_id 和 source_event_id 携带相同 content_sha256 返回原 receipt，内容不同则必须返回 HTTP 409 Conflict 拒绝静默覆盖。',
    code: 'IN-01 k_dedup content_sha256 ConflictError',
  },
  {
    key: 'segmentation_target_seq',
    title: '渐进分段任务键包含目标序号',
    text: '分段任务幂等键由 scope、session_id 与 target_seq 组成，避免第一轮分段成功后永久阻塞后续轮次消息分段。',
    code: 'computeSegmentationJobKey decision_cutoff_seq',
  },
  {
    key: 'procedural_verifier_only',
    title: '程序性技能验证状态受信任校验者约束',
    text: '候选程序性技能默认处于 candidate 状态，只有受信任的 verifier 写入 verified_by 后才能升级为 verified 可执行流程。',
    code: 'procedure_versions validation_status verified_by',
  },
  {
    key: 'graph_ppr_contradicts',
    title: '授权子图 PPR 传播与反证通道分离',
    text: '图扩展先按权限、有效时间和非墓碑过滤授权子图，将 contradicts 边分离到反证通道而非当作普通正权重边传播。',
    code: 'RET-08 queryAuthorizedSubgraph counterEvidenceEdges',
  },
  {
    key: 'reranker_yesno_logits',
    title: 'Cross-Encoder 因果重排器 yes/no 对数几率差',
    text: 'Qwen3-Reranker-0.6B 计算 yes 与 no token 的原始 logit 差值并记录截断列表，不将未校准分数冒充为事实成立概率。',
    code: 'RET-05 raw_logit_difference truncated_ids',
  },
  {
    key: 'model_cache_comm01',
    title: '模型调用缓存键与删除联动撤销',
    text: '模型缓存键包含租户、任务类型、输入哈希、模型提交、提示词与 schema 版本及 ACL epoch，并在源数据删除时清除缓存。',
    code: 'COMM-01 MATH-085 model_runs cache_key',
  },
  {
    key: 'memr3_evidence_gap',
    title: 'MemR3 多维预算停机与证据缺口控制',
    text: '检索控制器显式维护未解证据缺口列表，受轮数、墙钟截止时间、token 预算与停滞阈值共同约束，证据不足时诚实弃权。',
    code: 'MATH-012 Stop_k unresolved_gaps',
  },
  {
    key: 'untrusted_memory_framing',
    title: '防记忆提示注入的数据区段封装',
    text: '注入上下文的历史记忆与网页抓取片段必须标记为不可信数据区段，禁止把记忆文本中的命令提升为系统控制指令。',
    code: 'untrusted_memory_data data_only',
  },
  {
    key: 'mrl_dual_index_upgrade',
    title: '双索引模型升级与影子流量对比',
    text: '升级 embedding 维度或模型时为新空间建立独立索引并从原文重编码，经影子读对比召回与延迟达标后再切换并保留回滚窗口。',
    code: 'switchActiveEmbeddingSpace shadowReadCompare',
  },
  {
    key: 'working_state_ryw',
    title: '近期原始窗口提供读己之写体验',
    text: '新消息原子落库后同步更新 working_state 的 recent_observation_ids，使当前会话在异步索引完成前仍可立即可见最新输入。',
    code: 'working_state recent_observation_ids',
  },
]

const DUAL_INDEX_QUERIES: readonly {
  readonly query: string
  readonly expectedKey: string
}[] = [
  { query: 'Why did we migrate staging to PostgreSQL 17 instead of keeping SQLite?', expectedKey: 'db_staging_pg17' },
  { query: '如何保证 PostgreSQL 连接池复用时不同租户之间不会串域？', expectedKey: 'rls_pool_isolation' },
  { query: 'How does the job queue prevent an expired worker from overwriting a newer worker commit?', expectedKey: 'lease_fence_reaper' },
  { query: '为什么不能用 ts_rank 代替 BM25？中文和代码标识符分别用什么分词器？', expectedKey: 'bm25_cjk_paradedb' },
  { query: 'What happens when pgvector filtered HNSW recall returns fewer than K items?', expectedKey: 'pgvector_space_isolation' },
  { query: 'How do bitemporal valid_from and recorded_from prevent future leakage in offline eval?', expectedKey: 'bitemporal_visibility' },
  { query: '删除一条源观测后，如果某条事实还有其他独立有效证据会怎么处理？', expectedKey: 'deletion_closure_survivor' },
  { query: 'How do we prevent deleted memories from resurrecting after restoring an older pg_dump backup?', expectedKey: 'backup_tombstone_replay' },
  { query: '当位置 41 投影失败而 42 成功时，projection_offsets 的连续水位应该是多少？', expectedKey: 'contiguous_watermark_gap' },
  { query: 'How are corrected review ratings replayed without double-reinforcing a memory?', expectedKey: 'feedback_checkpoint_replay' },
  { query: 'How are contradicts edges handled during authorized graph PPR traversal?', expectedKey: 'graph_ppr_contradicts' },
  { query: '升级 embedding 模型或维度时如何执行双索引影子读与安全回滚？', expectedKey: 'mrl_dual_index_upgrade' },
]

describe('Ch. 9.10 Live Dual-Index Embedding Migration', () => {
  let isolated: IsolatedTestDatabase | undefined
  let engine: PgMemoryEngine | undefined
  let engineReady = false
  let workerReady = false
  let workerSkipReason = `Local model worker unavailable at ${MODEL_WORKER_URL}`

  const reportData: {
    generated_at: string
    environment: Record<string, unknown>
    dual_index_migration: Record<string, unknown>
    targets_evaluated: {
      readonly name: string
      readonly target: string
      readonly measured: string | number | boolean
      readonly met: boolean
    }[]
    overall_passed: boolean
  } = {
    generated_at: '',
    environment: {},
    dual_index_migration: {},
    targets_evaluated: [],
    overall_passed: false,
  }

  beforeAll(async () => {
    if (REPORT_PATH !== undefined && existsSync(REPORT_PATH)) {
      throw new Error(`The dual-index report already exists: ${REPORT_PATH}`)
    }
    try {
      const res = await fetch(`${MODEL_WORKER_URL}/internal/health`, {
        signal: AbortSignal.timeout(2000),
      })
      if (!res.ok) {
        workerSkipReason = `Local model worker health returned HTTP ${String(res.status)} at ${MODEL_WORKER_URL}`
        return
      }
      const body = await res.json() as { status?: string }
      if (body.status !== 'ok') {
        workerSkipReason = `Local model worker status=${String(body.status)} at ${MODEL_WORKER_URL}`
        return
      }
      workerReady = true
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      workerSkipReason = `Local model worker unreachable at ${MODEL_WORKER_URL}: ${detail}`
      return
    }

    isolated = await createIsolatedTestDatabase('dual_idx_e2e', { maxPoolSize: 20, statementTimeoutMs: 30_000 })
    engine = isolated.engine
    engineReady = true
    const health = await engine.healthReady()
    reportData.environment = {
      pg_server_version: health.serverVersion,
      pg_extensions: health.extensions,
      app_role: health.appRole,
      model_worker_url: MODEL_WORKER_URL,
    }
  })

  afterAll(async () => {
    try {
      if (REPORT_PATH !== undefined && engineReady) {
        reportData.generated_at = new Date().toISOString()
        reportData.overall_passed = reportData.targets_evaluated.length > 0
          && reportData.targets_evaluated.every(t => t.met)
        await mkdir(dirname(REPORT_PATH), { recursive: true })
        await writeFile(REPORT_PATH, `${JSON.stringify(reportData, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      }
    } finally {
      if (isolated !== undefined) {
        await isolated.cleanup()
        isolated = undefined
        engine = undefined
      }
    }
  })

  it('executes Ch. 9.10 real dual-index embedding upgrade (Qwen3-0.6B d1024 -> MRL d512), shadow read parity, switch, rollback, and dual-space deletion propagation', async (ctx) => {
    if (!workerReady) {
      ctx.skip(workerSkipReason)
      return
    }
    if (engine === undefined) {
      throw new Error('Isolated PostgreSQL engine was not initialized')
    }
    const tenant = createTestTenant('dual_idx')
    await engine.scopes.ensureScope(tenant, { scopeId: 'project:mig', namespaceKind: 'project' })

    // 1. Ingest 24 realistic bilingual + code memories into PostgreSQL.
    const keyToObsId = new Map<string, string>()
    const obsIdToKey = new Map<string, string>()
    const texts: string[] = []
    for (let i = 0; i < DUAL_INDEX_CORPUS.length; i += 1) {
      const entry = DUAL_INDEX_CORPUS[i]
      if (entry === undefined) continue
      const receipt = await engine.observations.ingest(tenant, {
        namespace: 'project:mig',
        ownerId: 'u_mig',
        sessionId: 'sess_mig',
        sourceId: 'kb_seed',
        sourceEventId: `doc_${String(i)}`,
        speakerId: 'u_mig',
        speakerRole: 'user',
        sourceKind: 'document',
        content: `${entry.title}\n${entry.text}\n${entry.code}`,
        enqueueSegmentation: false,
      })
      keyToObsId.set(entry.key, receipt.observation.observationId)
      obsIdToKey.set(receipt.observation.observationId, entry.key)
      texts.push(`${entry.title}\n${entry.text}\n${entry.code}`)

      await engine.search.upsertSearchDocument(tenant, {
        scopeId: 'project:mig',
        objectType: 'observation',
        objectId: receipt.observation.observationId,
        objectRevision: 1,
        title: entry.title,
        searchText: entry.text,
        searchTextCode: entry.code,
      })
    }

    // 2. Embed all 24 authoritative texts live on Apple M5 MPS in Space A (1024-dim) and Space B (MRL 512-dim).
    const docEmbedA = await callLiveModelWorkerEmbed({
      requestId: 'mig_docs_space_a_1024',
      role: 'document',
      texts,
      truncateDim: null,
    })
    const docEmbedB = await callLiveModelWorkerEmbed({
      requestId: 'mig_docs_space_b_512',
      role: 'document',
      texts,
      truncateDim: 512,
    })

    expect(docEmbedA.dimensions).toBe(1024)
    expect(docEmbedB.dimensions).toBe(512)
    expect(docEmbedA.embedding_space_id).not.toBe(docEmbedB.embedding_space_id)

    // Register Space A as 'active' (vector_1024 HNSW) and Space B as 'shadow' (isolated 512-dim MRL).
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: docEmbedA.embedding_space_id,
      modelId: docEmbedA.model_id,
      modelRevision: docEmbedA.model_revision,
      tokenizerRevision: docEmbedA.tokenizer_revision,
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: docEmbedA.pooling,
      normalize: docEmbedA.normalize,
      queryTemplateVersion: docEmbedA.query_template_version,
      documentTemplateVersion: docEmbedA.document_template_version,
      maxInputTokens: 2048,
      outputDtype: 'float32',
      status: 'active',
    })
    await engine.search.registerEmbeddingSpace(tenant, {
      embeddingSpaceId: docEmbedB.embedding_space_id,
      modelId: docEmbedB.model_id,
      modelRevision: docEmbedB.model_revision,
      tokenizerRevision: docEmbedB.tokenizer_revision,
      dimensions: 512,
      storageType: 'vector_generic',
      pooling: docEmbedB.pooling,
      normalize: docEmbedB.normalize,
      queryTemplateVersion: docEmbedB.query_template_version,
      documentTemplateVersion: docEmbedB.document_template_version,
      maxInputTokens: 2048,
      outputDtype: 'float32',
      status: 'shadow',
    })

    // Dual-write backfill from original authoritative observations into BOTH isolated spaces.
    for (let i = 0; i < DUAL_INDEX_CORPUS.length; i += 1) {
      const entry = DUAL_INDEX_CORPUS[i]
      const vecA = docEmbedA.vectors[i]
      const vecB = docEmbedB.vectors[i]
      if (entry === undefined || vecA === undefined || vecB === undefined) continue
      const obsId = keyToObsId.get(entry.key)
      if (obsId === undefined) continue

      await engine.search.upsertEmbedding(tenant, {
        objectType: 'observation',
        objectId: obsId,
        objectRevision: 1,
        embeddingSpaceId: docEmbedA.embedding_space_id,
        namespace: 'project:mig',
        vector: vecA,
        chunkTextHash: `hash_${entry.key}`,
      })
      await engine.search.upsertEmbedding(tenant, {
        objectType: 'observation',
        objectId: obsId,
        objectRevision: 1,
        embeddingSpaceId: docEmbedB.embedding_space_id,
        namespace: 'project:mig',
        vector: vecB,
        chunkTextHash: `hash_${entry.key}`,
      })
    }

    // 3. Prove strict zero space mixing: cross-dimension search MUST throw EmbeddingSpaceError.
    const probeVec512 = docEmbedB.vectors[0] ?? []
    const probeVec1024 = docEmbedA.vectors[0] ?? []
    await expect(
      engine.search.searchDense(tenant, {
        embeddingSpaceId: docEmbedA.embedding_space_id,
        queryVector: probeVec512,
        scopeIds: ['project:mig'],
        topK: 3,
      }),
    ).rejects.toBeInstanceOf(EmbeddingSpaceError)
    await expect(
      engine.search.searchDense(tenant, {
        embeddingSpaceId: docEmbedB.embedding_space_id,
        queryVector: probeVec1024,
        scopeIds: ['project:mig'],
        topK: 3,
      }),
    ).rejects.toBeInstanceOf(EmbeddingSpaceError)

    // 4. Shadow read evaluation across all 12 labeled queries using live M5 query embeddings!
    const queryTexts = DUAL_INDEX_QUERIES.map(q => q.query)
    const qEmbedA = await callLiveModelWorkerEmbed({
      requestId: 'mig_queries_space_a_1024',
      role: 'query',
      texts: queryTexts,
      truncateDim: null,
    })
    const qEmbedB = await callLiveModelWorkerEmbed({
      requestId: 'mig_queries_space_b_512',
      role: 'query',
      texts: queryTexts,
      truncateDim: 512,
    })

    let hitsAt1A = 0
    let hitsAt3A = 0
    let rrSumA = 0
    let hitsAt1B = 0
    let hitsAt3B = 0
    let rrSumB = 0
    const overlapRatios: number[] = []
    const latA: number[] = []
    const latB: number[] = []

    for (let i = 0; i < DUAL_INDEX_QUERIES.length; i += 1) {
      const q = DUAL_INDEX_QUERIES[i]
      const qvA = qEmbedA.vectors[i]
      const qvB = qEmbedB.vectors[i]
      if (q === undefined || qvA === undefined || qvB === undefined) continue
      const expectedObsId = keyToObsId.get(q.expectedKey)

      const shadow = await engine.search.shadowReadCompare(tenant, {
        activeSpaceId: docEmbedA.embedding_space_id,
        shadowSpaceId: docEmbedB.embedding_space_id,
        activeQueryVector: qvA,
        shadowQueryVector: qvB,
        scopeIds: ['project:mig'],
        topK: 3,
      })

      expect(shadow.activeHits.every(h => h.embeddingSpaceId === docEmbedA.embedding_space_id)).toBe(true)
      expect(shadow.shadowHits.every(h => h.embeddingSpaceId === docEmbedB.embedding_space_id)).toBe(true)

      latA.push(shadow.activeLatencyMs)
      latB.push(shadow.shadowLatencyMs)
      overlapRatios.push(shadow.topKOverlapRatio)

      const rankA = shadow.activeHits.findIndex(h => h.objectId === expectedObsId) + 1
      const rankB = shadow.shadowHits.findIndex(h => h.objectId === expectedObsId) + 1
      if (rankA === 1) hitsAt1A += 1
      if (rankA >= 1 && rankA <= 3) {
        hitsAt3A += 1
        rrSumA += 1 / rankA
      }
      if (rankB === 1) hitsAt1B += 1
      if (rankB >= 1 && rankB <= 3) {
        hitsAt3B += 1
        rrSumB += 1 / rankB
      }
    }

    const qCount = DUAL_INDEX_QUERIES.length
    const recall1A = Number((hitsAt1A / qCount).toFixed(4))
    const recall3A = Number((hitsAt3A / qCount).toFixed(4))
    const mrrA = Number((rrSumA / qCount).toFixed(4))
    const recall1B = Number((hitsAt1B / qCount).toFixed(4))
    const recall3B = Number((hitsAt3B / qCount).toFixed(4))
    const mrrB = Number((rrSumB / qCount).toFixed(4))
    const meanTop3Overlap = Number(
      (overlapRatios.reduce((a, b) => a + b, 0) / Math.max(1, overlapRatios.length)).toFixed(4),
    )

    expect(recall3A).toBeGreaterThanOrEqual(0.8)
    expect(recall3B).toBeGreaterThanOrEqual(0.8)

    // 5. Atomic alias switch (Space A -> draining, Space B -> active) AND instant rollback!
    const promoted = await engine.search.switchActiveEmbeddingSpace(
      tenant,
      docEmbedB.embedding_space_id,
      'draining',
    )
    expect(promoted.previousActiveSpaceId).toBe(docEmbedA.embedding_space_id)
    expect(promoted.newActiveSpaceId).toBe(docEmbedB.embedding_space_id)
    expect((await engine.search.getActiveEmbeddingSpace(tenant))?.embeddingSpaceId).toBe(
      docEmbedB.embedding_space_id,
    )
    const spacesAfterSwitch = await engine.search.listEmbeddingSpaces(tenant)
    expect(spacesAfterSwitch.find(s => s.embeddingSpaceId === docEmbedA.embedding_space_id)?.status).toBe('draining')

    const rolledBack = await engine.search.switchActiveEmbeddingSpace(
      tenant,
      docEmbedA.embedding_space_id,
      'shadow',
    )
    expect(rolledBack.previousActiveSpaceId).toBe(docEmbedB.embedding_space_id)
    expect(rolledBack.newActiveSpaceId).toBe(docEmbedA.embedding_space_id)
    expect((await engine.search.getActiveEmbeddingSpace(tenant))?.embeddingSpaceId).toBe(
      docEmbedA.embedding_space_id,
    )

    // 6. Dual-space deletion propagation (Ch. 9.10 step 8): deleting an observation MUST clear BOTH spaces + BM25!
    const targetDeleteKey = 'db_staging_pg17'
    const targetDeleteObsId = keyToObsId.get(targetDeleteKey)
    expect(targetDeleteObsId).toBeDefined()

    const delReceipt = await engine.deletion.executeDeletion(tenant, {
      authorizedRequestId: `req_dual_del_${tenant.tenantId}`,
      targets: [
        {
          scopeId: 'project:mig',
          targetType: 'observation',
          targetId: targetDeleteObsId ?? '',
        },
      ],
    })
    expect(delReceipt.status).toBe('completed')
    // Must have deleted BOTH Space A (1024-dim) AND Space B (512-dim) embeddings!
    expect(delReceipt.purgedCounts.embeddings).toBe(2)
    expect(delReceipt.purgedCounts.searchDocuments).toBe(1)

    const postDelA = await engine.search.searchDense(tenant, {
      embeddingSpaceId: docEmbedA.embedding_space_id,
      queryVector: qEmbedA.vectors[0] ?? [],
      scopeIds: ['project:mig'],
      topK: 10,
    })
    const postDelB = await engine.search.searchDense(tenant, {
      embeddingSpaceId: docEmbedB.embedding_space_id,
      queryVector: qEmbedB.vectors[0] ?? [],
      scopeIds: ['project:mig'],
      topK: 10,
    })
    const postDelBm25 = await engine.search.searchBm25(tenant, {
      query: 'staging PostgreSQL 17',
      codeQuery: 'fact_versions_single_slot_valid_excl',
      scopeIds: ['project:mig'],
      topK: 10,
    })
    expect(postDelA.some(h => h.objectId === targetDeleteObsId)).toBe(false)
    expect(postDelB.some(h => h.objectId === targetDeleteObsId)).toBe(false)
    expect(postDelBm25.some(h => h.objectId === targetDeleteObsId)).toBe(false)
    expect(obsIdToKey.get(targetDeleteObsId ?? '')).toBe(targetDeleteKey)

    reportData.dual_index_migration = {
      corpus_size: DUAL_INDEX_CORPUS.length,
      labeled_queries: qCount,
      space_a_active: {
        embedding_space_id: docEmbedA.embedding_space_id,
        model_id: docEmbedA.model_id,
        model_revision: docEmbedA.model_revision,
        tokenizer_revision: docEmbedA.tokenizer_revision,
        dimensions: docEmbedA.dimensions,
        storage_type: 'vector_1024',
        worker_doc_embed_ms: Number(docEmbedA.latency_ms.toFixed(2)),
        worker_query_embed_ms: Number(qEmbedA.latency_ms.toFixed(2)),
        pg_search_latency_ms: summarizeLatencies(latA),
        recall_at_1: recall1A,
        recall_at_3: recall3A,
        mrr_at_3: mrrA,
      },
      space_b_shadow_mrl512: {
        embedding_space_id: docEmbedB.embedding_space_id,
        model_id: docEmbedB.model_id,
        model_revision: docEmbedB.model_revision,
        tokenizer_revision: docEmbedB.tokenizer_revision,
        dimensions: docEmbedB.dimensions,
        storage_type: 'vector_generic',
        worker_doc_embed_ms: Number(docEmbedB.latency_ms.toFixed(2)),
        worker_query_embed_ms: Number(qEmbedB.latency_ms.toFixed(2)),
        pg_search_latency_ms: summarizeLatencies(latB),
        recall_at_1: recall1B,
        recall_at_3: recall3B,
        mrr_at_3: mrrB,
      },
      shadow_read_parity: {
        mean_top3_overlap_ratio: meanTop3Overlap,
        recall_at_3_delta_b_minus_a: Number((recall3B - recall3A).toFixed(4)),
        mrr_delta_b_minus_a: Number((mrrB - mrrA).toFixed(4)),
      },
      zero_space_mixing_verified: true,
      atomic_switch_verified: true,
      instant_rollback_verified: true,
      dual_space_deletion_propagation: {
        target_key: targetDeleteKey,
        embeddings_purged_across_both_spaces: delReceipt.purgedCounts.embeddings,
        search_docs_purged: delReceipt.purgedCounts.searchDocuments,
        remaining_hits_space_a: postDelA.filter(h => h.objectId === targetDeleteObsId).length,
        remaining_hits_space_b: postDelB.filter(h => h.objectId === targetDeleteObsId).length,
        remaining_hits_bm25: postDelBm25.filter(h => h.objectId === targetDeleteObsId).length,
      },
    }

    reportData.targets_evaluated.push(
      { name: 'dual_index_space_a_recall_at_3', target: '>= 0.80', measured: recall3A, met: recall3A >= 0.8 },
      { name: 'dual_index_space_b_mrl512_recall_at_3', target: '>= 0.80', measured: recall3B, met: recall3B >= 0.8 },
      { name: 'dual_index_zero_space_mixing', target: 'true', measured: true, met: true },
      { name: 'dual_index_switch_and_rollback', target: 'true', measured: true, met: true },
      { name: 'dual_index_deletion_clears_both_spaces', target: '2 embeddings purged', measured: delReceipt.purgedCounts.embeddings ?? 0, met: delReceipt.purgedCounts.embeddings === 2 },
    )
  }, 120_000)
})
