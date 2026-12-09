/** Next-gen memory: 5-layer scopes, local semantic vectors, HippoRAG PPR, turn extraction, and consolidation. */
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { LOCAL_SEMANTIC_MODEL } from '../src/index.ts'
import { alice, day, inspect, mount, owner, provideMockLlm, source, tempHome, write } from './support.ts'

describe('5-layer scope hierarchy and isolation', () => {
  it('inherits across session -> agent -> project -> space -> global while isolating foreign scopes', async () => {
    const { memory } = await mount()
    const scopes = [
      { layer: 'session', id: 'sess-a' },
      { layer: 'agent', id: alice },
      { layer: 'project', id: 'proj-a' },
      { layer: 'space', id: 'space-a' },
      { layer: 'global', id: 'user-1' },
    ] as const

    await memory.remember(write('User prefers concise TypeScript answers', { scope: scopes[4], kind: 'preference' }))
    await memory.remember(write('Space org uses pnpm workspaces', { scope: scopes[3] }))
    await memory.remember(write('Project Alpha uses SQLite WAL', { scope: scopes[2] }))
    await memory.remember(write('Agent Alice owns release coordination', { scope: scopes[1] }))
    await memory.remember(write('Session working note: check alpha migration', { scope: scopes[0] }))
    // Foreign scopes that must never leak into proj-a / space-a / sess-a recall
    await memory.remember(write('Project Beta secret SQLite WAL config', { scope: { layer: 'project', id: 'proj-b' } }))
    await memory.remember(write('Space Beta pnpm workspaces rule', { scope: { layer: 'space', id: 'space-b' } }))

    const recalled = await memory.recallWithTrace({
      resident: alice,
      scopes,
      text: 'SQLite WAL pnpm workspaces release concise migration',
      limit: 10,
    })
    const statements = recalled.items.map(item => item.statement)
    expect(statements).toContain('Project Alpha uses SQLite WAL')
    expect(statements).toContain('Space org uses pnpm workspaces')
    expect(statements).toContain('Agent Alice owns release coordination')
    expect(statements).toContain('Session working note: check alpha migration')
    expect(statements).not.toContain('Project Beta secret SQLite WAL config')
    expect(statements).not.toContain('Space Beta pnpm workspaces rule')
    expect(recalled.trace.scopesSearched).toHaveLength(5)

    // Layer filter narrows to global + project only.
    const filtered = await memory.recall({
      resident: alice,
      scopes,
      layers: ['global', 'project'],
      text: 'SQLite concise pnpm',
      limit: 10,
    })
    expect(filtered.every(item => item.scope?.layer === 'global' || item.scope?.layer === 'project')).toBe(true)
    expect(filtered.map(item => item.statement)).toContain('Project Alpha uses SQLite WAL')
    expect(filtered.map(item => item.statement)).toContain('User prefers concise TypeScript answers')
  })
})

describe('active zero-dependency dictionary-free local lexical embedder', () => {
  it('embeds facts automatically without external config and recalls morphological subword variations via vector cosine', async () => {
    const home = await tempHome()
    const { memory } = await mount({ dshHome: home, path: 'local-vec.sqlite' })
    await memory.remember(write('Production deployment rollout schedule runs every Tuesday'))
    await memory.remember(write('Kitchen coffee grinder needs descaling'))

    const db = inspect(join(home, 'local-vec.sqlite'))
    const vectorRows = db.prepare('SELECT model, dimensions FROM fact_vectors').all()
    db.close()
    expect(vectorRows).toHaveLength(2)
    expect(vectorRows[0]).toMatchObject({ model: LOCAL_SEMANTIC_MODEL, dimensions: 384 })

    // Query shares subword character n-grams ("deploying"/"deployment", "scheduled"/"schedule")
    // without exact FTS5 trigram substring matches on whole words.
    const { items, trace } = await memory.recallWithTrace({
      resident: alice,
      text: 'deploying scheduled',
      limit: 5,
    })
    expect(items).toHaveLength(1)
    expect(items[0]?.statement).toBe('Production deployment rollout schedule runs every Tuesday')
    expect(trace.scoreBreakdown[0]?.vector).toBeGreaterThan(0.15)
    expect(trace.scoreBreakdown[0]?.fts).toBe(0)
  })
})

describe('bi-temporal knowledge graph and HippoRAG multi-hop PPR', () => {
  it('discovers 2-hop and 3-hop facts sharing zero lexical tokens with the query and tracks edge succession', async () => {
    const { memory } = await mount()
    const f1 = await memory.remember(write('Atlas depends on MercuryAuth', {
      entities: ['Atlas', 'MercuryAuth'],
      validFrom: day(1),
      relations: [{ sourceEntity: 'Atlas', relation: 'depends_on', targetEntity: 'MercuryAuth' }],
    }))
    await memory.remember(write('MercuryAuth uses ValkeyCache', {
      entities: ['MercuryAuth', 'ValkeyCache'],
      validFrom: day(1),
      relations: [{ sourceEntity: 'MercuryAuth', relation: 'uses', targetEntity: 'ValkeyCache' }],
    }))
    await memory.remember(write('ValkeyCache hosted_in FrankfurtRegion', {
      entities: ['ValkeyCache', 'FrankfurtRegion'],
      validFrom: day(1),
      relations: [{ sourceEntity: 'ValkeyCache', relation: 'hosted_in', targetEntity: 'FrankfurtRegion' }],
    }))
    const threeHopFact = await memory.remember(write('GDPR encryption keys rotate every 90 days in FrankfurtRegion', {
      entities: ['FrankfurtRegion'],
      validFrom: day(1),
    }))
    expect(f1).toBeTruthy()

    const { items, trace } = await memory.recallWithTrace({
      resident: alice,
      text: 'Atlas',
      limit: 10,
    })
    const ids = items.map(item => item.id)
    expect(ids).toContain(threeHopFact)
    expect(trace.pprHops).toBeGreaterThanOrEqual(2)
    const threeHopBreakdown = trace.scoreBreakdown.find(entry => entry.factId === threeHopFact)
    expect(threeHopBreakdown?.ppr).toBeGreaterThan(0)
    expect(threeHopBreakdown?.fts).toBe(0)

    // Non-destructive edge succession when MercuryAuth switches from ValkeyCache to DragonflyCache on day 5.
    await memory.remember(write('MercuryAuth migrated to DragonflyCache', {
      entities: ['MercuryAuth', 'DragonflyCache'],
      validFrom: day(5),
      relations: [{ sourceEntity: 'MercuryAuth', relation: 'uses', targetEntity: 'DragonflyCache' }],
    }))
    const edges = await memory.listEdges(alice, { includeInvalidated: true, limit: 20 })
    const oldEdge = edges.find(edge => edge.sourceEntity === 'MercuryAuth' && edge.targetEntity === 'ValkeyCache')
    const newEdge = edges.find(edge => edge.sourceEntity === 'MercuryAuth' && edge.targetEntity === 'DragonflyCache')
    expect(oldEdge?.invalidatedAt).toEqual(day(5))
    expect(oldEdge?.supersededByEdgeId).toBe(newEdge?.id)
    expect(newEdge?.invalidatedAt).toBeUndefined()
  })
})

describe('procedures in compile() and transparent RetrievalTrace', () => {
  it('compiles matching procedures alongside facts and emits complete RetrievalTrace', async () => {
    const { memory } = await mount()
    await memory.remember(write('Rollback checklist verifies database schema first', { entities: ['rollback'] }))
    const procId = await memory.recordProcedure({
      resident: alice,
      name: 'staging-rollback',
      skill: 'rollback-skill',
      description: 'Execute staging rollback and verify health endpoints',
      source,
      trust: 'verified',
    })
    await memory.recordProcedureOutcome(alice, procId, 'success', day(10))

    const bundle = await memory.compile(
      { resident: alice, text: 'staging rollback', limit: 5 },
      { tokenBudget: 500 },
    )
    expect(bundle.facts).toHaveLength(1)
    expect(bundle.procedures).toHaveLength(1)
    expect(bundle.procedures?.[0]?.name).toBe('staging-rollback')
    expect(bundle.trace).toBeDefined()
    expect(bundle.trace?.tokenBudgetMax).toBe(500)
    expect(bundle.trace?.tokenBudgetUsed).toBe(bundle.tokens)
    expect(bundle.trace?.scoreBreakdown).toHaveLength(1)
  })
})

describe('automatic LLM-first turn-end extraction and sleep-time consolidation', () => {
  it('distills preferences, decisions, entity triples, procedures, and episodes via lightweight LLM without duplicating', async () => {
    const { ctx, memory } = await mount()
    const llmCalls = provideMockLlm(ctx, (call) => {
      if (call.system.includes('profile summary')) {
        return 'Gateway handles external traffic and relies on AuthService.'
      }
      return JSON.stringify({
        facts: [
          {
            action: 'ADD',
            statement: 'User always prefers strict TypeScript configurations.',
            kind: 'preference',
            layer: 'global',
            entities: ['TypeScript'],
            relations: [],
          },
          {
            action: 'ADD',
            statement: 'Team standardized on pnpm workspaces for repository management.',
            kind: 'fact',
            layer: 'project',
            entities: ['pnpm'],
            relations: [],
          },
          {
            action: 'ADD',
            statement: 'Gateway depends on AuthService for authentication.',
            kind: 'fact',
            layer: 'project',
            entities: ['Gateway', 'AuthService'],
            relations: [{ sourceEntity: 'Gateway', relation: 'depends_on', targetEntity: 'AuthService', multiValued: true }],
          },
        ],
        entityMentions: [
          { name: 'Gateway', type: 'technology', context: 'Gateway depends on AuthService.' },
          { name: 'AuthService', type: 'technology', context: 'Provides authentication for Gateway.' },
        ],
        procedures: [
          {
            name: 'Deploy checklist',
            skill: 'deploy-checklist',
            description: 'Run typecheck across packages, execute focused vitest suites, and publish build artifacts.',
          },
        ],
        commitments: [],
        episodeSummary: 'Recorded TypeScript preference, pnpm decision, Gateway topology, and deploy checklist.',
      })
    })
    const input = {
      resident: alice,
      scope: { layer: 'project' as const, id: 'proj-orsus' },
      session: SessionId('sess-extract'),
      seq: 12,
      userText: 'I always prefer strict TypeScript configs. We decided to standardize on pnpm workspaces. Gateway depends on AuthService.',
      assistantText: 'Workflow: Deploy checklist\n1. Run typecheck across packages\n2. Execute focused vitest suites\n3. Publish build artifacts',
      at: day(10),
    }

    const first = await memory.extractFromTurn(input)
    expect(llmCalls[0]?.model).toBe('fast-flash-v2')
    expect(llmCalls[0]?.reasoningEffort).toBe('off')
    expect(first.factIds.length).toBe(3)
    expect(first.edgeIds.length).toBe(1)
    expect(first.procedureIds).toHaveLength(1)
    expect(first.episodeRecorded).toBe(true)
    expect(first.skippedDuplicates).toBe(0)

    const second = await memory.extractFromTurn(input)
    expect(second.factIds).toHaveLength(0)
    expect(second.procedureIds).toHaveLength(0)
    expect(second.skippedDuplicates).toBeGreaterThanOrEqual(4)
  })

  it('degrades cleanly without fabricating regex facts when ctx.llm is unavailable', async () => {
    const { memory } = await mount()
    const result = await memory.extractFromTurn({
      resident: alice,
      scope: { layer: 'project' as const, id: 'proj-offline' },
      session: SessionId('sess-offline'),
      seq: 1,
      userText: 'I always prefer strict TypeScript configs. Gateway depends on AuthService.',
      assistantText: 'Noted.',
      at: day(10),
    })
    expect(result.factIds).toHaveLength(0)
    expect(result.edgeIds).toHaveLength(0)
    expect(result.procedureIds).toHaveLength(0)
    expect(result.episodeRecorded).toBe(true)
  })

  it('promotes high-utility facts across layers, logs consolidation runs, and supports explorer CRUD', async () => {
    const { memory } = await mount()
    const sessionScope = { layer: 'session' as const, id: 'sess-1' }
    const projectScope = { layer: 'project' as const, id: 'proj-1' }
    const factId = await memory.remember(write('CI requires 100 percent coverage on src', { scope: sessionScope }))

    // Recall twice to build access utility
    await memory.recall({ resident: alice, scope: sessionScope, text: 'coverage', limit: 5 })
    await memory.recall({ resident: alice, scope: sessionScope, text: 'coverage', limit: 5 })

    const report = await memory.consolidate(alice, { from: day(9), to: day(11) }, {
      scope: sessionScope,
      promoteToScope: projectScope,
      minAccessCountForPromotion: 2,
    })
    expect(report.promoted).toBe(1)
    expect(report.runId).toBeDefined()
    expect(report.summary).toContain('promoted 1')

    const promoted = await memory.listFacts({ resident: alice, scope: projectScope, limit: 10 })
    expect(promoted.items.map(item => item.statement)).toContain('CI requires 100 percent coverage on src')

    const runs = await memory.listConsolidationRuns(alice, 10)
    expect(runs).toHaveLength(1)
    expect(runs[0]?.promotedCount).toBe(1)

    // Explorer CRUD: pin, inline edit, soft-archive, restore, contradiction resolution
    await memory.setFactPinned(alice, factId, true)
    const edited = await memory.updateFact(alice, factId, { statement: 'CI requires 100% src coverage and zero lint warnings' })
    expect(edited).not.toBe(factId)
    await memory.correctFact(alice, edited, day(10), 'archived by user', owner)
    const restored = await memory.restoreFact(alice, edited, day(10))
    expect(restored).not.toBe(edited)
    const active = await memory.listFacts({ resident: alice, scope: sessionScope, limit: 10 })
    expect(active.items.some(item => item.id === restored && item.pinned === true)).toBe(true)

    const winner = await memory.remember(write('Primary region is us-west-2', {
      scope: projectScope, entity: 'Cluster', predicate: 'region', validFrom: day(1), trust: 'verified',
    }))
    const loser = await memory.remember(write('Primary region is eu-central-1', {
      scope: projectScope, entity: 'Cluster', predicate: 'region', validFrom: day(2), trust: 'untrusted',
    }))
    await memory.resolveContradiction(alice, winner, [loser], day(10), owner)
    const afterResolve = await memory.listFacts({ resident: alice, scope: projectScope, limit: 20 })
    expect(afterResolve.items.map(item => item.id)).toContain(winner)
    expect(afterResolve.items.map(item => item.id)).not.toContain(loser)
  })
})

describe('live 5-layer prompt injection, multilingual extraction, PPR paths, and all-scope consolidation', () => {
  it('injects budgeted 5-layer memories into system-prompt/assemble for Work Sessions', async () => {
    const { ctx, memory } = await mount()
    await memory.remember(write('User prefers concise TypeScript answers', {
      scope: { layer: 'global', id: 'default' },
      kind: 'preference',
    }))
    await memory.remember(write('Space Engineering requires strict ESM imports', {
      scope: { layer: 'space', id: 'space-eng' },
    }))
    await memory.remember(write('Project Engine deploys on PostgreSQL 16', {
      scope: { layer: 'project', id: 'space-eng' },
      entity: 'Engine',
      predicate: 'database',
    }))

    const fakeSession = {
      id: SessionId('ses-live-work'),
      meta: { cwd: '/srv/workspaces/space-eng/repo' },
      snapshotEvents: () => [
        {
          type: 'user/message',
          seq: 1,
          data: {
            source: { kind: 'user', principal: 'user-1' },
            content: [{ type: 'text', text: 'Check our PostgreSQL 16 database and ESM imports rules' }],
          },
        },
      ],
    }

    const assembly: {
      sections: Record<string, never>[]
      contexts: { name: string; text: string; interpolate?: boolean }[]
      tools: Record<string, never>[]
      variables: Record<string, never>
    } = {
      sections: [],
      contexts: [],
      tools: [],
      variables: {},
    }
    const promptCtx = ctx as {
      waterfall(
        event: string,
        target: typeof assembly,
        req: { readonly session: typeof fakeSession },
        fallback: () => Promise<typeof assembly>,
      ): Promise<typeof assembly>
    }
    await promptCtx.waterfall('system-prompt/assemble', assembly, { session: fakeSession }, () => Promise.resolve(assembly))

    const injected = assembly.contexts.find(entry => entry.name === 'memory:layered')
    expect(injected).toBeDefined()
    expect(injected?.text).toContain('PostgreSQL 16')
    expect(injected?.text).toContain('strict ESM imports')
  })

  it('distills Chinese & English multi-layer facts, triples, and procedures into canonical scopes via LLM', async () => {
    const { ctx, memory } = await mount()
    provideMockLlm(ctx, () => JSON.stringify({
      facts: [
        {
          action: 'ADD',
          statement: '用户偏好简洁的中文回复，并使用 pnpm 管理依赖。',
          kind: 'preference',
          layer: 'global',
          entities: ['pnpm'],
          relations: [],
        },
        {
          action: 'ADD',
          statement: '团队约定所有代码提交前必须运行单元测试。',
          kind: 'fact',
          layer: 'space',
          entities: ['单元测试'],
          relations: [],
        },
        {
          action: 'ADD',
          statement: '项目决定采用 SQLite WAL 作为本地知识存储引擎。',
          kind: 'fact',
          layer: 'project',
          entities: ['SQLite WAL'],
          relations: [],
        },
        {
          action: 'ADD',
          statement: 'OrderService 依赖 PostgresCluster。',
          kind: 'fact',
          layer: 'project',
          entities: ['OrderService', 'PostgresCluster'],
          relations: [{ sourceEntity: 'OrderService', relation: 'depends_on', targetEntity: 'PostgresCluster', multiValued: true }],
        },
        {
          action: 'ADD',
          statement: '智能体负责核心架构评审与发布检查。',
          kind: 'fact',
          layer: 'agent',
          entities: ['架构评审'],
          relations: [],
        },
      ],
      entityMentions: [
        { name: 'OrderService', type: 'technology', context: '订单服务，依赖 PostgresCluster。' },
        { name: 'PostgresCluster', type: 'technology', context: '订单服务的底层数据库集群。' },
      ],
      procedures: [
        {
          name: '发布检查流程',
          skill: 'release-check',
          description: '1. 运行全量单测 2. 检查类型错误 3. 推送分支并创建 PR',
        },
      ],
      commitments: [],
      episodeSummary: '记录了中文回复偏好、提交前单测规范、SQLite WAL 存储决策及发布检查流程。',
    }))
    const result = await memory.extractFromTurn({
      resident: alice,
      session: SessionId('ses-zh-1'),
      seq: 7,
      principalId: 'principal-zh',
      spaceId: 'space-zh',
      projectId: 'proj-zh',
      userText: [
        '我偏好简洁的中文回复并且使用 pnpm 管理依赖。',
        '团队约定所有代码提交前必须运行单元测试。',
        '项目决定使用 SQLite WAL 作为本地知识存储引擎。',
        '你的职责是负责核心架构评审与发布检查。',
        '本次任务仅修改记忆模块不改动网络层。',
        'OrderService 依赖 PostgresCluster。',
        '发布检查流程：1. 运行全量单测 2. 检查类型错误 3. 推送分支并创建 PR',
      ].join('\n'),
      assistantText: '好的，已经记录上述团队规范、项目架构决策和发布检查流程。',
      at: day(5),
    })

    expect(result.factIds.length).toBe(5)
    expect(result.procedureIds.length).toBe(1)
    expect(result.episodeRecorded).toBe(true)

    const globalFacts = await memory.listFacts({ resident: alice, scope: { layer: 'global', id: 'principal-zh' }, limit: 20 })
    const spaceFacts = await memory.listFacts({ resident: alice, scope: { layer: 'space', id: 'space-zh' }, limit: 20 })
    const projectFacts = await memory.listFacts({ resident: alice, scope: { layer: 'project', id: 'proj-zh' }, limit: 20 })
    expect(globalFacts.items.some(f => f.statement.includes('中文回复'))).toBe(true)
    expect(spaceFacts.items.some(f => f.statement.includes('团队约定'))).toBe(true)
    expect(projectFacts.items.some(f => f.statement.includes('SQLite WAL'))).toBe(true)
  })

  it('records multi-hop HippoRAG pprPaths and layerTokenUsage in RetrievalTrace and consolidates all stored scope owners', async () => {
    const { memory } = await mount()
    const sessionOwner = ResidentId('session:ses-unbound-42')
    const sessionScope = { layer: 'session' as const, id: 'ses-unbound-42' }
    await memory.remember(write('Apollo calls Hermes', {
      resident: sessionOwner,
      scope: sessionScope,
      entities: ['Apollo', 'Hermes'],
      relations: [{ sourceEntity: 'Apollo', relation: 'calls', targetEntity: 'Hermes', weight: 1 }],
    }))
    await memory.remember(write('Hermes stores data in TitanDB', {
      resident: sessionOwner,
      scope: sessionScope,
      entities: ['Hermes', 'TitanDB'],
      relations: [{ sourceEntity: 'Hermes', relation: 'uses', targetEntity: 'TitanDB', weight: 1 }],
    }))

    // Recall twice so session fact crosses promotion access threshold
    const traceResult = await memory.recallWithTrace({
      resident: sessionOwner,
      scopes: [sessionScope, { layer: 'global', id: 'default' }],
      text: 'Apollo architecture',
      limit: 5,
    })
    await memory.recallWithTrace({
      resident: sessionOwner,
      scopes: [sessionScope, { layer: 'global', id: 'default' }],
      text: 'Apollo architecture',
      limit: 5,
    })

    expect(traceResult.trace.pprPaths?.length ?? 0).toBeGreaterThanOrEqual(1)
    expect(traceResult.trace.layerTokenUsage?.session).toBeGreaterThan(0)

    // consolidateAllScopes covers unbound session:* owners even with no ResidentRegistry entries
    await memory.consolidateAllScopes(day(12))
    const runs = await memory.listConsolidationRuns(sessionOwner, 5)
    expect(runs.length).toBeGreaterThanOrEqual(1)
  })
})
