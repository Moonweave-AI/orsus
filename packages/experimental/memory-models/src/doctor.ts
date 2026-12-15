/**
 * Live `doctor` diagnostic suite verifying local <=3B model worker health,
 * embedding invariants, cross-encoder reranker direction, NLI dynamic id2label,
 * live DeepSeek & OpenAI APIs, and fault-injection guards without silent fallback.
 *
 * @module @moonweaveai/orsus-experimental-memory-models/doctor
 */

import { writeFileSync } from 'node:fs'
import { invokeChatCompletionAdapter, validateDenseVectors } from './adapters.ts'
import { computeBackoffDelayMs } from './budget_and_cache.ts'
import { ModelGateway } from './gateway.ts'
import {
  type RuntimeCredentials,
  SUPPORTED_PLATFORM_TARGETS,
  detectHostPlatformTarget,
  isNamedProfileId,
  isSupportedPlatformTarget,
  loadRuntimeCredentials,
} from './model_registry.ts'
import {
  type DoctorCheckResult,
  type DoctorReport,
  ModelGatewayError,
  type NamedProfileId,
} from './types.ts'
import {
  MEMORY_ACTIONS_JSON_SCHEMA,
  SPEC_WRITER_SYSTEM_PROMPT,
  validateStructuredOutput,
} from './validator.ts'

/** Options configuring a live {@link runDoctor} diagnostic pass. */
export interface RunDoctorOptions {
  readonly profile?: NamedProfileId | undefined
  readonly credentials?: RuntimeCredentials | undefined
  readonly envFilePaths?: readonly string[] | undefined
  readonly includeOpenAiProbe?: boolean | undefined
  readonly outputJsonPath?: string | undefined
}

function readWriterRouterProbe(writer: unknown, router: unknown) {
  if (typeof writer !== 'object' || writer === null || !('actions' in writer) || !Array.isArray(writer.actions)
    || typeof router !== 'object' || router === null || !('intent' in router) || typeof router.intent !== 'string') {
    throw new ModelGatewayError('VALIDATION_FAILED', 'The diagnostic probes did not return an action list and intent.')
  }
  return { actionCount: writer.actions.length, intent: router.intent }
}

function dot(a: readonly number[], b: readonly number[]): number {
  let sum = 0
  for (let i = 0; i < a.length; i += 1) {
    sum += (a[i] ?? 0) * (b[i] ?? 0)
  }
  return sum
}

function l2Norm(v: readonly number[]): number {
  return Math.sqrt(dot(v, v))
}

/**
 * Execute the full live model doctor probe suite against the local <=3B worker,
 * DeepSeek API, OpenAI API (honestly reporting expired/missing keys with zero
 * silent fallback), and deterministic fault-injection self-checks.
 *
 * @param options - active profile, credentials, optional `.env` paths, and output file path.
 * @returns machine-readable {@link DoctorReport}.
 */
export async function runDoctor(options?: RunDoctorOptions): Promise<DoctorReport> {
  const activeProfile: NamedProfileId = options?.profile ?? 'api_deepseek_local_06b'
  const credentials =
    options?.credentials ?? loadRuntimeCredentials({ envFilePaths: options?.envFilePaths })
  const gateway = new ModelGateway({
    profile: activeProfile,
    credentials,
    enableCaching: false,
  })

  const checks: DoctorCheckResult[] = []
  const resolvedRevisions: Record<string, string> = {}
  let workerMemorySnapshot: Readonly<Record<string, unknown>> | null = null
  const hostTarget = detectHostPlatformTarget()

  // 1. Platform portability check
  {
    const t0 = Date.now()
    const supported = isSupportedPlatformTarget(hostTarget)
    checks.push({
      id: 'platform-target',
      category: 'platform',
      status: supported ? 'pass' : 'fail',
      requiredForActiveProfile: true,
      latencyMs: Date.now() - t0,
      summary: supported
        ? `Host target ${hostTarget} is within supported 6-arch matrix`
        : `Host target ${hostTarget} is outside supported 6-arch matrix`,
      details: { hostTarget, supportedTargets: SUPPORTED_PLATFORM_TARGETS },
    })
  }

  // 2. Local <=3B worker health + multimodal capability probe
  let workerUp = false
  {
    const t0 = Date.now()
    try {
      const health = await gateway.localWorker.health(5000)
      const mmCaps = await gateway.localWorker.probeMultimodal('doctor-mm-probe', 5000)
      workerUp = health.status === 'ok'
      workerMemorySnapshot = health.memory
      const rssLabel =
        typeof health.memory.process_rss_mb === 'number'
          ? health.memory.process_rss_mb.toFixed(1)
          : '?'
      checks.push({
        id: 'local-worker-health',
        category: 'local_worker',
        status: workerUp ? 'pass' : 'fail',
        requiredForActiveProfile: true,
        latencyMs: Date.now() - t0,
        summary: `Local worker online on ${health.device} (${health.target}); RSS=${rssLabel} MiB`,
        details: {
          device: health.device,
          target: health.target,
          memory: health.memory,
          memoryBudgetMb: health.memoryBudgetMb,
          runtimeVersions: health.runtimeVersions,
          multimodalCapabilities: mmCaps,
        },
      })
    } catch (err) {
      checks.push({
        id: 'local-worker-health',
        category: 'local_worker',
        status: 'fail',
        requiredForActiveProfile: true,
        latencyMs: Date.now() - t0,
        summary: `Local worker unreachable at ${gateway.localWorker.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
        details: { baseUrl: gateway.localWorker.baseUrl },
      })
    }
  }

  // 3. Local Embedding probe: Qwen/Qwen3-Embedding-0.6B (1024-dim, paired query/doc, MRL, empty rejection)
  if (workerUp) {
    const t0 = Date.now()
    try {
      const qRes = await gateway.embed({
        tenantId: 'doctor',
        role: 'query',
        texts: [
          '项目 Atlas 目前使用什么语言？',
          'Which PostgreSQL extension implements BM25?',
        ],
      })
      const dRes = await gateway.embed({
        tenantId: 'doctor',
        role: 'document',
        texts: [
          '项目 Atlas 自 2026-11-01 起改用 Rust 开发。',
          'ParadeDB pg_search provides native BM25 search inside PostgreSQL.',
          '周末去海边散步，天气非常舒适。',
        ],
      })
      const sameText = '项目 Atlas 使用 Rust 开发。'
      const sameAsQ = await gateway.embed({ tenantId: 'doctor', role: 'query', texts: [sameText] })
      const sameAsD = await gateway.embed({ tenantId: 'doctor', role: 'document', texts: [sameText] })
      const sameQVec = sameAsQ.vectors[0] ?? []
      const sameDVec = sameAsD.vectors[0] ?? []
      const pairCos = dot(sameQVec, sameDVec)

      const mrlRes = await gateway.embed({
        tenantId: 'doctor',
        role: 'document',
        texts: [sameText],
        truncateDim: 512,
      })

      let emptyRejected = false
      try {
        await gateway.embed({ tenantId: 'doctor', role: 'document', texts: ['   '] })
      } catch (err) {
        emptyRejected = err instanceof ModelGatewayError && err.code === 'VALIDATION_FAILED'
      }

      const q0 = qRes.vectors[0] ?? []
      const q1 = qRes.vectors[1] ?? []
      const d0 = dRes.vectors[0] ?? []
      const d1 = dRes.vectors[1] ?? []
      const d2 = dRes.vectors[2] ?? []
      const mrl0 = mrlRes.vectors[0] ?? []
      const simZhRel = dot(q0, d0)
      const simZhIrr = dot(q0, d2)
      const simEnRel = dot(q1, d1)
      const simEnIrr = dot(q1, d2)
      const normOk =
        Math.abs(l2Norm(q0) - 1.0) < 1e-3 &&
        Math.abs(l2Norm(d0) - 1.0) < 1e-3 &&
        Math.abs(l2Norm(mrl0) - 1.0) < 1e-3
      const passed =
        qRes.dimensions === 1024 &&
        qRes.pooling === 'last_valid_token' &&
        qRes.embeddingSpaceId === dRes.embeddingSpaceId &&
        mrlRes.dimensions === 512 &&
        mrlRes.embeddingSpaceId !== qRes.embeddingSpaceId &&
        normOk &&
        pairCos < 0.999 &&
        simZhRel > simZhIrr + 0.15 &&
        simEnRel > simEnIrr + 0.15 &&
        emptyRejected

      resolvedRevisions[qRes.modelId] = qRes.modelRevision
      checks.push({
        id: 'local-embedding-qwen3-06b',
        category: 'embedding',
        status: passed ? 'pass' : 'fail',
        requiredForActiveProfile: true,
        latencyMs: Date.now() - t0,
        summary: passed
          ? `Qwen3-Embedding-0.6B verified (dim=1024, last_valid_token, zh=${simZhRel.toFixed(3)}>${simZhIrr.toFixed(3)}, en=${simEnRel.toFixed(3)}>${simEnIrr.toFixed(3)}, pairCos=${pairCos.toFixed(4)})`
          : 'Qwen3-Embedding-0.6B invariant check failed',
        details: {
          modelId: qRes.modelId,
          modelRevision: qRes.modelRevision,
          embeddingSpaceId: qRes.embeddingSpaceId,
          mrl512SpaceId: mrlRes.embeddingSpaceId,
          pooling: qRes.pooling,
          dtype: qRes.dtype,
          device: qRes.device,
          simZhRel,
          simZhIrr,
          simEnRel,
          simEnIrr,
          pairCos,
          emptyRejected,
        },
      })
    } catch (err) {
      checks.push({
        id: 'local-embedding-qwen3-06b',
        category: 'embedding',
        status: 'fail',
        requiredForActiveProfile: true,
        latencyMs: Date.now() - t0,
        summary: `Embedding probe threw: ${err instanceof Error ? err.message : String(err)}`,
        details: {},
      })
    }

    // 4. Local Reranker probe (adapts to active profile: Qwen3-Reranker-0.6B or BAAI/bge-reranker-v2-m3)
    const tRerank = Date.now()
    const activeRerankerModel = gateway.profile.roles.reranker_text?.modelId ?? 'Qwen/Qwen3-Reranker-0.6B'
    const isQwenReranker = activeRerankerModel === 'Qwen/Qwen3-Reranker-0.6B'
    try {
      const rr = await gateway.rerank({
        tenantId: 'doctor',
        query: 'Why did project Atlas migrate from Python to Rust?',
        candidates: [
          { id: 'c-irr', text: 'The office coffee machine needs descaling on Friday.' },
          { id: 'c-rel', text: 'Project Atlas migrated from Python to Rust to cut deployment binary size and cold-start latency.' },
        ],
        maxPairTokens: 512,
      })
      const longDoc = '架构迁移与性能分析细节 '.repeat(120)
      const rrTrunc = await gateway.rerank({
        tenantId: 'doctor',
        query: '架构迁移',
        candidates: [
          { id: 'short-a', text: '简短记录' },
          { id: 'long-b', text: longDoc },
        ],
        maxPairTokens: 128,
      })

      const top = rr.items[0]
      const bottom = rr.items[rr.items.length - 1]
      const expectedScoreType = isQwenReranker ? 'raw_logit_difference' : 'cross_encoder_logit'
      const yesNoCheckOk =
        !isQwenReranker ||
        (top !== undefined &&
          top.yesLogit !== null &&
          top.noLogit !== null &&
          Math.abs(top.yesLogit - top.noLogit - top.rawScore) < 1e-4)
      const passed =
        rr.scoreType === expectedScoreType &&
        top?.id === 'c-rel' &&
        bottom?.id === 'c-irr' &&
        top.rawScore > bottom.rawScore + 2.0 &&
        yesNoCheckOk &&
        rrTrunc.truncatedIds.includes('long-b') &&
        !rrTrunc.truncatedIds.includes('short-a')

      resolvedRevisions[rr.modelId] = rr.modelRevision
      checks.push({
        id: isQwenReranker ? 'local-reranker-qwen3-06b' : 'local-reranker-bge-v2-m3',
        category: 'reranker',
        status: passed ? 'pass' : 'fail',
        requiredForActiveProfile: true,
        latencyMs: Date.now() - tRerank,
        summary: passed
          ? `${rr.modelId} verified (${rr.scoreType}: rel=${top.rawScore.toFixed(3)} > irr=${bottom.rawScore.toFixed(3)}, truncation tracked)`
          : `${rr.modelId} direction or truncation check failed`,
        details: {
          modelId: rr.modelId,
          modelRevision: rr.modelRevision,
          scoreType: rr.scoreType,
          items: rr.items,
          truncatedIdsOnOverlong: rrTrunc.truncatedIds,
        },
      })
    } catch (err) {
      checks.push({
        id: isQwenReranker ? 'local-reranker-qwen3-06b' : 'local-reranker-bge-v2-m3',
        category: 'reranker',
        status: 'fail',
        requiredForActiveProfile: true,
        latencyMs: Date.now() - tRerank,
        summary: `Reranker probe threw: ${err instanceof Error ? err.message : String(err)}`,
        details: { modelId: activeRerankerModel },
      })
    }

    // 5. Local NLI probe: MoritzLaurer/mDeBERTa-v3-base-mnli-xnli (dynamic id2label)
    const tNli = Date.now()
    try {
      const nli = await gateway.nliTriage({
        tenantId: 'doctor',
        pairs: [
          {
            id: 'entail',
            premise: '项目 Atlas 自 2026 年 11 月起使用 Rust 开发。',
            hypothesis: '项目 Atlas 使用 Rust 开发。',
          },
          {
            id: 'contra',
            premise: '用户明确表示讨厌并禁止在生产环境使用 Python。',
            hypothesis: '用户喜欢在生产环境使用 Python。',
          },
          {
            id: 'neutral',
            premise: '今天下午团队评审了数据库迁移方案。',
            hypothesis: '明天早上十点会下雨。',
          },
        ],
      })
      const byId = new Map(nli.items.map(it => [it.id, it]))
      const passed =
        byId.get('entail')?.label === 'entailment' &&
        byId.get('contra')?.label === 'contradiction' &&
        byId.get('neutral')?.label === 'neutral' &&
        Object.keys(nli.id2labelRaw).length === 3

      resolvedRevisions[nli.modelId] = nli.modelRevision
      checks.push({
        id: 'local-nli-mdeberta',
        category: 'nli',
        status: passed ? 'pass' : 'fail',
        requiredForActiveProfile: true,
        latencyMs: Date.now() - tNli,
        summary: passed
          ? `mDeBERTa-v3-base-mnli-xnli verified (dynamic id2label=${JSON.stringify(nli.id2labelRaw)}, entail/contra/neutral accurate)`
          : 'mDeBERTa-v3 NLI direction check failed',
        details: {
          modelId: nli.modelId,
          modelRevision: nli.modelRevision,
          id2labelRaw: nli.id2labelRaw,
          items: nli.items,
        },
      })
    } catch (err) {
      checks.push({
        id: 'local-nli-mdeberta',
        category: 'nli',
        status: 'fail',
        requiredForActiveProfile: true,
        latencyMs: Date.now() - tNli,
        summary: `NLI probe threw: ${err instanceof Error ? err.message : String(err)}`,
        details: {},
      })
    }

    // Refresh final worker memory snapshot after loading all 3 local models.
    try {
      const refreshedHealth = await gateway.localWorker.health(5000)
      workerMemorySnapshot = refreshedHealth.memory
    } catch (_err) {
      // Keep previous snapshot if refresh fails.
    }
  }

  // 6. Live Gemini API probe (required when active profile uses Gemini roles)
  {
    const t0 = Date.now()
    const requiredByProfile = Object.values(gateway.profile.roles).some(
      role => role.backend === 'gemini',
    )
    if (requiredByProfile || credentials.geminiApiKey) {
      if (!credentials.geminiApiKey) {
        checks.push({
          id: 'gemini-api-live',
          category: 'gemini_api',
          status: 'not_configured',
          requiredForActiveProfile: requiredByProfile,
          latencyMs: Date.now() - t0,
          summary: 'GEMINI_API_KEY is not configured',
          details: {},
        })
      } else {
        try {
          const geminiGateway = requiredByProfile
            ? gateway
            : new ModelGateway({
              profile: 'api_gemini_balanced_local_light',
              credentials,
              enableCaching: false,
            })

          const episodePayload = JSON.stringify({
            episode_id: 'ep-doctor-gemini-001',
            snapshot_version: 3,
            supplied_episode: [
              {
                message_id: 'msg-g001',
                role: 'user',
                timestamp: '2026-11-01T09:00:00Z',
                text: '从 2026-11-01 起，项目 Atlas 改用 Rust 作为主力开发语言。',
              },
            ],
            prior_facts: [
              {
                fact_id: 'fact-atlas-lang',
                statement: '项目 Atlas 使用 Python 开发。',
              },
            ],
          })

          const writerGen = await geminiGateway.generateStructured({
            tenantId: 'doctor',
            taskType: 'doctor_gemini_writer_probe',
            role: 'writer_llm',
            systemPrompt: SPEC_WRITER_SYSTEM_PROMPT,
            userContent: episodePayload,
            schema: MEMORY_ACTIONS_JSON_SCHEMA,
            promptVersion: 'writer.v1',
            snapshotVersion: 3,
            validationContext: {
              expectedEpisodeId: 'ep-doctor-gemini-001',
              expectedSnapshotVersion: 3,
              knownTargetIds: new Set(['fact-atlas-lang']),
              suppliedSources: new Map([
                ['msg-g001', { messageId: 'msg-g001', sourceKind: 'direct_statement' }],
              ]),
            },
          })

          const routerGen = await geminiGateway.generateStructured({
            tenantId: 'doctor',
            taskType: 'doctor_gemini_router_probe',
            role: 'router_llm',
            systemPrompt: 'Classify the query intent into JSON {"intent": "fact_lookup" | "history" | "other"}.',
            userContent: '项目 Atlas 目前用什么语言？',
            schema: {
              name: 'router_intent',
              version: 'router.v1',
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: { intent: { enum: ['fact_lookup', 'history', 'other'] } },
                required: ['intent'],
              },
            },
            promptVersion: 'router.v1',
          })

          const judgeGen = await geminiGateway.generateStructured({
            tenantId: 'doctor',
            taskType: 'doctor_gemini_judge_probe',
            role: 'judge_llm',
            systemPrompt: 'Judge whether the claim is supported by the evidence. Output strictly JSON {"supported": true | false}.',
            userContent: 'Current date: 2026-12-09. Evidence: Project Atlas has used Rust since 2026-11-01. Claim: As of 2026-12-09, Project Atlas uses Rust.',
            schema: {
              name: 'judge_probe',
              version: 'judge.v1',
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: { supported: { type: 'boolean' } },
                required: ['supported'],
              },
            },
            promptVersion: 'judge.v1',
          })

          resolvedRevisions[`gemini:${writerGen.modelId}`] = writerGen.resolvedModel
          resolvedRevisions[`gemini:${routerGen.modelId}`] = routerGen.resolvedModel
          resolvedRevisions[`gemini:${judgeGen.modelId}`] = judgeGen.resolvedModel

          const writerRouter = readWriterRouterProbe(writerGen.data, routerGen.data)
          const judge = judgeGen.data
          if (typeof judge !== 'object' || judge === null || !('supported' in judge) || typeof judge.supported !== 'boolean') {
            throw new ModelGatewayError('VALIDATION_FAILED', 'The diagnostic judge did not return a support verdict.')
          }
          const passed = judge.supported
          checks.push({
            id: 'gemini-api-live',
            category: 'gemini_api',
            status: passed ? 'pass' : 'fail',
            requiredForActiveProfile: requiredByProfile,
            latencyMs: Date.now() - t0,
            summary: `Gemini live API verified (writer=${writerGen.resolvedModel} ${writerGen.latencyMs}ms actions=${writerRouter.actionCount}; router=${routerGen.resolvedModel} ${routerGen.latencyMs}ms intent=${writerRouter.intent}; judge=${judgeGen.resolvedModel} ${judgeGen.latencyMs}ms supported=${String(passed)})`,
            details: {
              writerModel: writerGen.resolvedModel,
              writerLatencyMs: writerGen.latencyMs,
              writerUsage: writerGen.usage,
              writerActionsCount: writerRouter.actionCount,
              routerModel: routerGen.resolvedModel,
              routerLatencyMs: routerGen.latencyMs,
              routerIntent: writerRouter.intent,
              judgeModel: judgeGen.resolvedModel,
              judgeLatencyMs: judgeGen.latencyMs,
              judgeUsage: judgeGen.usage,
              judgeSupported: passed,
            },
          })
        } catch (err) {
          const isAuth = err instanceof ModelGatewayError && err.code === 'AUTH_ERROR'
          checks.push({
            id: 'gemini-api-live',
            category: 'gemini_api',
            status: isAuth ? 'auth_expired' : 'fail',
            requiredForActiveProfile: requiredByProfile,
            latencyMs: Date.now() - t0,
            summary: `Gemini live probe failed: ${err instanceof Error ? err.message : String(err)}`,
            details: err instanceof ModelGatewayError ? { code: err.code, status: err.status } : {},
          })
        }
      }
    }
  }

  // 7. Live DeepSeek API probe (required ONLY when active profile uses DeepSeek roles)
  {
    const t0 = Date.now()
    const requiredByProfile = Object.values(gateway.profile.roles).some(
      role => role.backend === 'deepseek',
    )
    if (requiredByProfile) {
      if (!credentials.deepseekApiKey) {
        checks.push({
          id: 'deepseek-api-live',
          category: 'deepseek_api',
          status: 'not_configured',
          requiredForActiveProfile: requiredByProfile,
          latencyMs: Date.now() - t0,
          summary: 'DEEPSEEK_API_KEY is not configured',
          details: {},
        })
      } else {
        try {
          const episodePayload = JSON.stringify({
            episode_id: 'ep-doctor-001',
            snapshot_version: 3,
            supplied_episode: [
              {
                message_id: 'msg-001',
                role: 'user',
                timestamp: '2026-11-01T09:00:00Z',
                text: '从 2026-11-01 起，项目 Atlas 改用 Rust 作为主力开发语言。',
              },
            ],
            prior_facts: [
              {
                fact_id: 'fact-atlas-lang',
                statement: '项目 Atlas 使用 Python 开发。',
              },
            ],
          })

          const gen = await gateway.generateStructured({
            tenantId: 'doctor',
            taskType: 'doctor_writer_probe',
            role: 'writer_llm',
            systemPrompt: SPEC_WRITER_SYSTEM_PROMPT,
            userContent: episodePayload,
            schema: MEMORY_ACTIONS_JSON_SCHEMA,
            promptVersion: 'writer.v1',
            snapshotVersion: 3,
            validationContext: {
              expectedEpisodeId: 'ep-doctor-001',
              expectedSnapshotVersion: 3,
              knownTargetIds: new Set(['fact-atlas-lang']),
              suppliedSources: new Map([
                ['msg-001', { messageId: 'msg-001', sourceKind: 'direct_statement' }],
              ]),
            },
          })

          const routerGen = await gateway.generateStructured({
            tenantId: 'doctor',
            taskType: 'doctor_router_probe',
            role: 'router_llm',
            systemPrompt: 'Classify the query intent into JSON {"intent": "fact_lookup" | "history" | "other"}.',
            userContent: '项目 Atlas 目前用什么语言？',
            schema: {
              name: 'router_intent',
              version: 'router.v1',
              schema: {
                type: 'object',
                additionalProperties: false,
                properties: { intent: { enum: ['fact_lookup', 'history', 'other'] } },
                required: ['intent'],
              },
            },
            promptVersion: 'router.v1',
          })

          resolvedRevisions[`deepseek:${gen.modelId}`] = gen.resolvedModel
          resolvedRevisions[`deepseek:${routerGen.modelId}`] = routerGen.resolvedModel
          const writerRouter = readWriterRouterProbe(gen.data, routerGen.data)
          checks.push({
            id: 'deepseek-api-live',
            category: 'deepseek_api',
            status: 'pass',
            requiredForActiveProfile: requiredByProfile,
            latencyMs: Date.now() - t0,
            summary: `DeepSeek live API verified (writer=${gen.resolvedModel} ${gen.latencyMs}ms actions=${writerRouter.actionCount}; router=${routerGen.resolvedModel} ${routerGen.latencyMs}ms intent=${writerRouter.intent})`,
            details: {
              writerModel: gen.resolvedModel,
              writerLatencyMs: gen.latencyMs,
              writerUsage: gen.usage,
              writerActionsCount: writerRouter.actionCount,
              routerModel: routerGen.resolvedModel,
              routerLatencyMs: routerGen.latencyMs,
              routerIntent: writerRouter.intent,
            },
          })
        } catch (err) {
          const isAuth = err instanceof ModelGatewayError && err.code === 'AUTH_ERROR'
          checks.push({
            id: 'deepseek-api-live',
            category: 'deepseek_api',
            status: isAuth ? 'auth_expired' : 'fail',
            requiredForActiveProfile: requiredByProfile,
            latencyMs: Date.now() - t0,
            summary: `DeepSeek live probe failed: ${err instanceof Error ? err.message : String(err)}`,
            details: err instanceof ModelGatewayError ? { code: err.code, status: err.status } : {},
          })
        }
      }
    }
  }

  // 7. Live OpenAI API probe (honest status; required ONLY when profile uses OpenAI roles)
  if (options?.includeOpenAiProbe !== false) {
    const t0 = Date.now()
    const requiredByProfile = Object.values(gateway.profile.roles).some(
      role => role.backend === 'openai',
    )
    if (!credentials.openaiApiKey) {
      checks.push({
        id: 'openai-api-live',
        category: 'openai_api',
        status: 'not_configured',
        requiredForActiveProfile: requiredByProfile,
        latencyMs: Date.now() - t0,
        summary: 'OPENAI_API_KEY is not configured',
        details: {},
      })
    } else {
      try {
        const probed = await invokeChatCompletionAdapter({
          backend: 'openai',
          baseUrl: credentials.openaiBaseUrl,
          apiKey: credentials.openaiApiKey,
          model: 'gpt-4.1-mini',
          modelRevision: 'openai-api:gpt-4.1-mini',
          messages: [{ role: 'user', content: 'Return JSON {"ok": true}' }],
          temperature: 0,
          maxOutputTokens: 32,
          thinkingMode: 'disabled',
          jsonSchema: {
            name: 'openai_probe',
            version: 'probe.v1',
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { ok: { type: 'boolean' } },
              required: ['ok'],
            },
          },
          deadlineMs: 15_000,
        })
        resolvedRevisions['openai:gpt-4.1-mini'] = probed.result.resolvedModel
        checks.push({
          id: 'openai-api-live',
          category: 'openai_api',
          status: 'pass',
          requiredForActiveProfile: requiredByProfile,
          latencyMs: Date.now() - t0,
          summary: `OpenAI live API verified (${probed.result.resolvedModel} ${probed.result.latencyMs}ms)`,
          details: { resolvedModel: probed.result.resolvedModel, latencyMs: probed.result.latencyMs },
        })
      } catch (err) {
        const isAuth = err instanceof ModelGatewayError && err.code === 'AUTH_ERROR'
        checks.push({
          id: 'openai-api-live',
          category: 'openai_api',
          status: isAuth ? 'auth_expired' : 'fail',
          requiredForActiveProfile: requiredByProfile,
          latencyMs: Date.now() - t0,
          summary: isAuth
            ? `OpenAI API key rejected (HTTP 401): ${err.message} (honest failure, no silent fallback)`
            : `OpenAI live probe failed: ${err instanceof Error ? err.message : String(err)}`,
          details:
            err instanceof ModelGatewayError
              ? { code: err.code, status: err.status, providerErrorCode: err.details?.providerErrorCode ?? null }
              : {},
        })
      }
    }
  }

  // 8. Deterministic fault-injection self-check (invalid JSON rejection, near-zero-norm rejection, backoff bounds)
  {
    const t0 = Date.now()
    const badJsonRes = validateStructuredOutput('{"episode_id": "ep-1", broken', MEMORY_ACTIONS_JSON_SCHEMA)
    const truncatedRes = validateStructuredOutput(
      '{"episode_id":"ep-1","snapshot_version":1,"actions":[]}',
      MEMORY_ACTIONS_JSON_SCHEMA,
      { finishReason: 'length' },
    )
    let nearZeroRejected = false
    try {
      validateDenseVectors([[0, 0, 0, 0]], 4, true, 1e-6)
    } catch (err) {
      nearZeroRejected = err instanceof ModelGatewayError && err.code === 'EMBEDDING_INVARIANT_FAILED'
    }
    const d0Min = computeBackoffDelayMs(0, undefined, 0)
    const d0Max = computeBackoffDelayMs(0, undefined, 1)
    const d10 = computeBackoffDelayMs(10, undefined, 1)
    const backoffBounded = d0Min >= 100 && d0Max >= d0Min && d10 <= 12_000

    const passed =
      !badJsonRes.valid &&
      badJsonRes.failedLayer === 'syntax' &&
      !truncatedRes.valid &&
      truncatedRes.issues[0]?.code === 'OUTPUT_TRUNCATED' &&
      nearZeroRejected &&
      backoffBounded

    checks.push({
      id: 'fault-injection-guards',
      category: 'fault_injection',
      status: passed ? 'pass' : 'fail',
      requiredForActiveProfile: true,
      latencyMs: Date.now() - t0,
      summary: passed
        ? 'Verified invalid-JSON refusal, truncated-output refusal, near-zero-norm refusal, and bounded jittered backoff'
        : 'One or more fault-injection guards failed',
      details: {
        badJsonLayer: badJsonRes.failedLayer,
        truncatedCode: truncatedRes.issues[0]?.code ?? null,
        nearZeroRejected,
        backoffBounded,
      },
    })
  }

  const requiredChecks = checks.filter(c => c.requiredForActiveProfile)
  const requiredPassed = requiredChecks.filter(c => c.status === 'pass').length
  const report: DoctorReport = {
    generatedAt: new Date().toISOString(),
    hostTarget,
    activeProfile,
    overallPassed: requiredPassed === requiredChecks.length,
    requiredChecksPassed: requiredPassed,
    requiredChecksTotal: requiredChecks.length,
    resolvedRevisions,
    workerMemorySnapshot,
    checks,
  }

  if (options?.outputJsonPath) {
    writeFileSync(options.outputJsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  }

  return report
}

/**
 * Format a {@link DoctorReport} as a compact human-readable summary table.
 * @param report - doctor probe output.
 * @returns formatted multi-line string.
 */
export function formatDoctorReport(report: DoctorReport): string {
  const lines = [
    `Orsus Memory Models Doctor Report (${report.generatedAt})`,
    `Host: ${report.hostTarget} | Active Profile: ${report.activeProfile}`,
    `Required Checks: ${report.requiredChecksPassed}/${report.requiredChecksTotal} | Overall: ${report.overallPassed ? 'PASS' : 'FAIL'}`,
    '',
  ]
  for (const check of report.checks) {
    const reqTag = check.requiredForActiveProfile ? 'REQ' : 'OPT'
    lines.push(
      `[${check.status.toUpperCase()}][${reqTag}] ${check.id} (${check.latencyMs}ms): ${check.summary}`,
    )
  }
  return lines.join('\n')
}

/**
 * CLI helper for running `memory-models doctor` via `node --import tsx/esm` or pipeline CLI.
 * Supports `--profile <name>`, `--json`, `--out <file>`, and `--env <path>`.
 *
 * @param argv - command-line arguments (excluding node and script name).
 * @returns process exit code (0 when all required checks pass, 1 otherwise).
 */
export async function runDoctorCli(argv: readonly string[]): Promise<number> {
  let profile: NamedProfileId = 'api_deepseek_local_06b'
  let asJson = false
  let outputJsonPath: string | undefined
  const envFilePaths: string[] = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      asJson = true
    } else if (arg === '--profile' && argv[i + 1]) {
      const candidate = argv[i + 1]
      if (candidate === undefined || !isNamedProfileId(candidate)) {
        throw new ModelGatewayError('CONFIGURATION_ERROR', `Unknown model profile '${String(candidate)}'`)
      }
      profile = candidate
      i += 1
    } else if (arg === '--out' && argv[i + 1]) {
      outputJsonPath = argv[i + 1]
      i += 1
    } else if (arg === '--env') {
      const envArg = argv[i + 1]
      if (envArg) {
        envFilePaths.push(envArg)
        i += 1
      }
    }
  }

  const report = await runDoctor({
    profile,
    outputJsonPath,
    envFilePaths: envFilePaths.length > 0 ? envFilePaths : undefined,
  })
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(`${formatDoctorReport(report)}\n`)
  }
  return report.overallPassed ? 0 : 1
}
