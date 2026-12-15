/**
 * Live model contract test suite executing REAL local <=3B inference
 * (Qwen3-Embedding-0.6B, Qwen3-Reranker-0.6B, BAAI/bge-reranker-v2-m3,
 * mDeBERTa-v3-base-mnli-xnli) and REAL Gemini balanced Flash API structured
 * generation (`api_gemini_balanced_local_light`).
 *
 * Covers Chinese, English, exact entities/model numbers, numbers/dates, negation,
 * same-subject attribute updates, cross-lingual retrieval, overlong chunking detection,
 * fast bge-reranker-v2-m3, and live `doctor` report verification.
 */

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { env as processEnv } from 'node:process'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  MEMORY_ACTIONS_JSON_SCHEMA,
  ModelGateway,
  PINNED_LOCAL_MODEL_REVISIONS,
  SPEC_WRITER_SYSTEM_PROMPT,
  invokeGeminiEmbedContent,
  loadRuntimeCredentials,
  runDoctor,
} from '../src/index.ts'

const ENV_CANDIDATES = [
  processEnv.GEMINI_ENV_FILE,
  resolve(import.meta.dirname, '..', '..', '..', '..', '..', '..', '.env'),
  resolve(import.meta.dirname, '..', '..', '..', '..', '.env'),
].filter((p): p is string => typeof p === 'string' && existsSync(p))

const credentials = loadRuntimeCredentials({ envFilePaths: ENV_CANDIDATES })

function dot(a: readonly number[], b: readonly number[]): number {
  let acc = 0
  for (let i = 0; i < a.length; i += 1) {
    acc += (a[i] ?? 0) * (b[i] ?? 0)
  }
  return acc
}

function l2Norm(v: readonly number[]): number {
  return Math.sqrt(dot(v, v))
}

let workerAvailable = false

beforeAll(async () => {
  const gw = new ModelGateway({ profile: 'api_deepseek_local_06b', credentials, enableCaching: false })
  try {
    const h = await gw.localWorker.health(3000)
    workerAvailable = h.status === 'ok'
  } catch {
    workerAvailable = false
  }
})

describe('live local <=3B + DeepSeek API model contract suite', () => {
  it('handles Chinese, English, exact entities/model numbers, numbers/dates, and cross-lingual retrieval', async () => {
    if (!workerAvailable) return
    const gw = new ModelGateway({ profile: 'api_deepseek_local_06b', credentials, enableCaching: false })

    const docs = [
      '[project] Atlas [valid_time] 2026-11-01 onward [fact] 项目 Atlas 自 2026-11-01 起使用 Rust 1.84 和 PostgreSQL 17.2，向量维度 1024。',
      '[spec] Qwen/Qwen3-Reranker-0.6B computes yes/no token raw logit difference l_yes - l_no with max_pair_tokens=2048.',
      '[fact] FSRS-6 default stability ceiling is S_max = 36500 days and minimum stability S_min = 0.001 days.',
      '[diary] 上周日在杭州西湖边喝了龙井茶并拍了日落照片。',
    ]

    const queries = [
      '项目 Atlas 在 2026-11-01 之后使用什么语言和数据库版本？',
      'Which model computes yes/no token raw logit difference l_yes - l_no?',
      'FSRS-6 的最大稳定度上限 S_max 是多少天？',
      'What programming language and database version does Project Atlas use after November 2026?',
    ]

    const [qRes, dRes] = await Promise.all([
      gw.embed({ tenantId: 'live-contract', role: 'query', texts: queries }),
      gw.embed({ tenantId: 'live-contract', role: 'document', texts: docs }),
    ])

    expect(qRes.modelRevision).toBe(PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B'])
    expect(qRes.pooling).toBe('last_valid_token')
    expect(qRes.dimensions).toBe(1024)
    expect(qRes.embeddingSpaceId).toBe(dRes.embeddingSpaceId)
    for (const v of [...qRes.vectors, ...dRes.vectors]) {
      expect(Math.abs(l2Norm(v) - 1.0)).toBeLessThan(1e-3)
    }

    const bestDocIndex = (qIdx: number): number => {
      const qVec = qRes.vectors[qIdx] ?? []
      let bestIdx = 0
      let bestSim = Number.NEGATIVE_INFINITY
      for (let dIdx = 0; dIdx < dRes.vectors.length; dIdx += 1) {
        const sim = dot(qVec, dRes.vectors[dIdx] ?? [])
        if (sim > bestSim) {
          bestSim = sim
          bestIdx = dIdx
        }
      }
      return bestIdx
    }

    // Q0 (zh Atlas) -> D0 (zh Atlas)
    expect(bestDocIndex(0)).toBe(0)
    // Q1 (en exact entity Qwen3-Reranker-0.6B) -> D1
    expect(bestDocIndex(1)).toBe(1)
    // Q2 (cross-lingual zh -> en numeric fact 36500 days) -> D2
    expect(bestDocIndex(2)).toBe(2)
    // Q3 (cross-lingual en -> zh Atlas date & language) -> D0
    expect(bestDocIndex(3)).toBe(0)
  }, 60_000)

  it('separates reranker relevance from negation truth using Qwen3-Reranker-0.6B + mDeBERTa NLI', async () => {
    if (!workerAvailable) return
    const gw = new ModelGateway({ profile: 'api_deepseek_local_06b', credentials, enableCaching: false })

    const rr = await gw.rerank({
      tenantId: 'live-contract',
      query: '用户喜欢什么编程语言？',
      candidates: [
        { id: 'fav-py', text: '用户表示自己非常喜欢 Python。' },
        { id: 'hate-py', text: '用户明确表示不再喜欢 Python，改用 Rust。' },
        { id: 'weather', text: '明天北京有小雪，最低气温零下三度。' },
      ],
      maxPairTokens: 512,
    })

    expect(rr.scoreType).toBe('raw_logit_difference')
    expect(rr.modelRevision).toBe(PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Reranker-0.6B'])
    const byId = new Map(rr.items.map(it => [it.id, it]))
    const favScore = byId.get('fav-py')?.rawScore ?? Number.NEGATIVE_INFINITY
    const hateScore = byId.get('hate-py')?.rawScore ?? Number.NEGATIVE_INFINITY
    const weatherScore = byId.get('weather')?.rawScore ?? Number.POSITIVE_INFINITY
    // Both affirming and negating statements about Python are MORE relevant than weather!
    expect(favScore).toBeGreaterThan(weatherScore + 1.5)
    expect(hateScore).toBeGreaterThan(weatherScore + 1.5)

    // NLI distinguishes entailment vs contradiction dynamically via model.config.id2label.
    const nli = await gw.nliTriage({
      tenantId: 'live-contract',
      pairs: [
        {
          id: 'update-entail',
          premise: '2026年11月起项目 Atlas 已将主力后端语言从 Python 更换为 Rust。',
          hypothesis: '项目 Atlas 现在主力后端语言是 Rust。',
        },
        {
          id: 'negation-contra',
          premise: '用户明确表示不再喜欢 Python，而且禁止在核心服务中使用 Python。',
          hypothesis: '用户喜欢在核心服务中使用 Python。',
        },
        {
          id: 'unrelated-neutral',
          premise: '团队完成了 PostgreSQL 17.2 的 ParadeDB BM25 索引测试。',
          hypothesis: '团队计划下个月发布这份索引的性能评测报告。',
        },
      ],
    })
    expect(nli.modelRevision).toBe(PINNED_LOCAL_MODEL_REVISIONS['MoritzLaurer/mDeBERTa-v3-base-mnli-xnli'])
    const nliMap = new Map(nli.items.map(it => [it.id, it]))
    expect(nliMap.get('update-entail')?.label).toBe('entailment')
    expect(nliMap.get('negation-contra')?.label).toBe('contradiction')
    expect(nliMap.get('unrelated-neutral')?.label).toBe('neutral')
  }, 60_000)

  it('detects overlong inputs explicitly without silent truncation', async () => {
    if (!workerAvailable) return
    const gw = new ModelGateway({ profile: 'api_deepseek_local_06b', credentials, enableCaching: false })
    const longEvent = '项目 Atlas 架构演进与 PostgreSQL 双时间轴索引实现细节记录。'.repeat(60)

    await expect(
      gw.embed({
        tenantId: 'live-contract',
        role: 'document',
        texts: [longEvent],
        maxInputTokens: 64,
        rejectOverlong: true,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })

    const rr = await gw.rerank({
      tenantId: 'live-contract',
      query: '双时间轴索引',
      candidates: [
        { id: 'c-short', text: 'PostgreSQL 支持双时间轴索引。' },
        { id: 'c-overlong', text: longEvent },
      ],
      maxPairTokens: 128,
    })
    expect(rr.truncatedIds).toContain('c-overlong')
    expect(rr.truncatedIds).not.toContain('c-short')
  }, 60_000)

  it('runs real Gemini structured extraction (thinkingBudget=0) & gemini-embedding-2 passing all 4 validation layers', async () => {
    if (!credentials.geminiApiKey) return
    const gw = new ModelGateway({
      profile: 'api_gemini_balanced_local_light',
      credentials,
      enableCaching: false,
    })

    const payload = JSON.stringify({
      episode_id: 'ep-attr-update-42',
      snapshot_version: 7,
      supplied_episode: [
        {
          message_id: 'm-4201',
          role: 'user',
          timestamp: '2026-11-01T10:30:00Z',
          text: '正式决定：从 2026-11-01 开始，项目 Atlas 的主开发语言从 Python 切换到 Rust，不再用 Python 写主服务。',
        },
      ],
      prior_facts: [
        {
          fact_id: 'fact-atlas-main-lang',
          statement: '项目 Atlas 的主开发语言是 Python。',
          valid_from: '2026-06-01',
        },
      ],
    })

    const res = await gw.generateStructured({
      tenantId: 'live-contract',
      taskType: 'same_subject_attribute_update',
      role: 'writer_llm',
      systemPrompt: SPEC_WRITER_SYSTEM_PROMPT,
      userContent: payload,
      schema: MEMORY_ACTIONS_JSON_SCHEMA,
      promptVersion: 'writer.v1',
      snapshotVersion: 7,
      validationContext: {
        expectedEpisodeId: 'ep-attr-update-42',
        expectedSnapshotVersion: 7,
        knownTargetIds: new Set(['fact-atlas-main-lang']),
        suppliedSources: new Map([
          ['m-4201', { messageId: 'm-4201', sourceKind: 'direct_statement' }],
        ]),
      },
    })

    expect(res.validation.valid).toBe(true)
    expect(res.cacheHit).toBe(false)
    const envelope = res.data
    if (typeof envelope !== 'object' || envelope === null || !('episode_id' in envelope)
      || !('snapshot_version' in envelope) || !('actions' in envelope) || !Array.isArray(envelope.actions)) {
      throw new Error('Expected a memory action envelope')
    }
    expect(envelope.episode_id).toBe('ep-attr-update-42')
    expect(envelope.snapshot_version).toBe(7)
    const actions: readonly unknown[] = envelope.actions
    const update = actions.find(action => typeof action === 'object' && action !== null
      && 'op' in action && action.op === 'update'
      && 'target_id' in action && action.target_id === 'fact-atlas-main-lang')
    if (typeof update !== 'object' || update === null || !('source_message_ids' in update) || !Array.isArray(update.source_message_ids)
      || !('statement' in update) || typeof update.statement !== 'string') {
      throw new Error('Expected a supported update for the project language')
    }
    const sources: readonly unknown[] = update.source_message_ids
    expect(sources).toContain('m-4201')
    expect(update.statement).toMatch(/Rust/i)

    // Verify optional Gemini cloud embedding adapter (gemini-embedding-2)
    const gEmb = await invokeGeminiEmbedContent({
      baseUrl: credentials.geminiBaseUrl,
      apiKey: credentials.geminiApiKey,
      model: 'gemini-embedding-2',
      role: 'document',
      texts: ['Project Atlas uses Rust 1.84 and PostgreSQL 17.2.'],
      outputDimensionality: 1024,
    })
    expect(gEmb.dimensions).toBe(1024)
    expect(Math.abs(l2Norm(gEmb.vectors[0] ?? []) - 1.0)).toBeLessThan(1e-3)
  }, 60_000)

  it('passes 100% of required checks in live doctor for api_gemini_balanced_local_light', async () => {
    if (!workerAvailable || !credentials.geminiApiKey) return
    const report = await runDoctor({
      profile: 'api_gemini_balanced_local_light',
      credentials,
      includeOpenAiProbe: false,
    })
    expect(report.overallPassed).toBe(true)
    expect(report.requiredChecksPassed).toBe(report.requiredChecksTotal)
    expect(report.requiredChecksTotal).toBeGreaterThanOrEqual(7)
    expect(report.checks.find(c => c.id === 'gemini-api-live')?.status).toBe('pass')
    expect(report.checks.find(c => c.id === 'local-reranker-bge-v2-m3')?.status).toBe('pass')
  }, 90_000)
})
