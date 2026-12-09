/**
 * Mandatory real on-disk SQLite multi-turn E2E test synthesizing Zep (Graphiti), Mem0 (OpenMemory),
 * and Mnemosyne-OS across extraction, reconciliation, bi-temporal time travel, protected governance,
 * paused lifecycle, strict Space isolation, prompt injection, and the Memory MCP Bridge.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  ResidentId,
  compileLayeredMemory,
  detectMemoryCommunities,
  formatCompiledMemoryPrompt,
} from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { createMemoryMcpServer } from '../../tool-memory/src/mcp-bridge.ts'
import { LOCAL_SEMANTIC_DIMENSIONS, LOCAL_SEMANTIC_MODEL } from '../src/index.ts'
import { alice, day, inspect, mount, owner, provideMockLlm, source, tempHome, write } from './support.ts'

describe('Real on-disk SQLite Zep + Mem0 + Mnemosyne-OS multi-turn E2E', () => {
  it('executes full lifecycle: ADD -> NOOP -> UPDATE + asOf time travel -> Protected Governance -> Pause/Resume -> Space Isolation -> Prompt Injection + MCP Bridge', async () => {
    const home = await tempHome()
    const dbPath = join(home, 'zep-mem0-mnemosyne.sqlite')
    const { ctx, memory, clock } = await mount({ dshHome: home, path: 'zep-mem0-mnemosyne.sqlite' })

    provideMockLlm(ctx, (call) => {
      if (call.system.includes('profile summary')) {
        return 'Core backend service in the Atlas architecture.'
      }
      if (call.user.includes('ClickHouse')) {
        return JSON.stringify({
          facts: [
            {
              action: 'UPDATE',
              statement: 'User preferred database is ClickHouse.',
              kind: 'preference',
              layer: 'global',
              entities: ['User', 'ClickHouse'],
              entity: 'User',
              predicate: 'preferred_database',
              relations: [{ sourceEntity: 'User', relation: 'prefers', targetEntity: 'ClickHouse', multiValued: false }],
            },
            {
              action: 'UPDATE',
              statement: 'MercuryAuth uses ClickHouse.',
              kind: 'fact',
              layer: 'project',
              entities: ['MercuryAuth', 'ClickHouse'],
              entity: 'MercuryAuth',
              predicate: 'uses',
              relations: [{ sourceEntity: 'MercuryAuth', relation: 'uses', targetEntity: 'ClickHouse', multiValued: false }],
            },
          ],
          entityMentions: [
            { name: 'MercuryAuth', type: 'technology', context: 'Authentication service now backed by ClickHouse.' },
            { name: 'ClickHouse', type: 'technology', context: 'Selected primary database for MercuryAuth.' },
          ],
          procedures: [],
          commitments: [],
          episodeSummary: 'Migrated preferred database and MercuryAuth backend from PostgreSQL to ClickHouse.',
        })
      }
      return JSON.stringify({
        facts: [
          {
            action: 'ADD',
            statement: 'User preferred database is PostgreSQL.',
            kind: 'preference',
            layer: 'global',
            entities: ['User', 'PostgreSQL'],
            entity: 'User',
            predicate: 'preferred_database',
            relations: [{ sourceEntity: 'User', relation: 'prefers', targetEntity: 'PostgreSQL', multiValued: false }],
          },
          {
            action: 'ADD',
            statement: 'Atlas depends on MercuryAuth.',
            kind: 'fact',
            layer: 'project',
            entities: ['Atlas', 'MercuryAuth'],
            relations: [{ sourceEntity: 'Atlas', relation: 'depends_on', targetEntity: 'MercuryAuth', multiValued: true }],
          },
          {
            action: 'ADD',
            statement: 'MercuryAuth uses PostgreSQL.',
            kind: 'fact',
            layer: 'project',
            entities: ['MercuryAuth', 'PostgreSQL'],
            entity: 'MercuryAuth',
            predicate: 'uses',
            relations: [{ sourceEntity: 'MercuryAuth', relation: 'uses', targetEntity: 'PostgreSQL', multiValued: false }],
          },
        ],
        entityMentions: [
          { name: 'Atlas', type: 'project', context: 'Core application depending on MercuryAuth.' },
          { name: 'MercuryAuth', type: 'technology', context: 'Auth service using PostgreSQL.' },
          { name: 'PostgreSQL', type: 'technology', context: 'Preferred relational database.' },
        ],
        procedures: [],
        commitments: [],
        episodeSummary: 'Recorded PostgreSQL preference and Atlas -> MercuryAuth -> PostgreSQL topology.',
      })
    })

    const spaceA = 'space-alpha'
    const spaceB = 'space-beta'
    const t1 = day(1)
    const t1Dup = day(1, 1)
    const t2 = day(5)
    const t3 = day(7)
    clock.set(t1)

    // -------------------------------------------------------------------------
    // 1. Turn 1 extraction -> ADD facts + Graphiti edges + Community cluster
    // -------------------------------------------------------------------------
    const turn1Input = {
      resident: alice,
      scope: { layer: 'project' as const, id: spaceA },
      session: SessionId('ses-turn-1'),
      seq: 1,
      principalId: 'user-e2e',
      spaceId: spaceA,
      projectId: spaceA,
      userText: 'My preferred database is PostgreSQL. Atlas depends on MercuryAuth. MercuryAuth uses PostgreSQL.',
      assistantText: 'Recorded your PostgreSQL preference and the Atlas -> MercuryAuth -> PostgreSQL service topology.',
      at: t1,
      clientId: 'orsus',
    }

    const turn1 = await memory.extractFromTurn(turn1Input)
    expect(turn1.factIds.length).toBeGreaterThanOrEqual(3)
    expect(turn1.edgeIds.length).toBeGreaterThanOrEqual(3)
    expect(turn1.operations?.some(op => op.operation === 'ADD')).toBe(true)

    const turn1Edges = await memory.listEdges(alice, {
      scopes: [{ layer: 'project', id: spaceA }, { layer: 'global', id: 'user-e2e' }],
      includeInvalidated: true,
      limit: 50,
    })
    const turn1Facts = (await memory.listFacts({
      resident: alice,
      scopes: [{ layer: 'project', id: spaceA }, { layer: 'global', id: 'user-e2e' }],
      limit: 50,
    })).items

    const communities = detectMemoryCommunities(turn1Edges, turn1Facts)
    expect(communities.length).toBeGreaterThanOrEqual(1)
    const atlasCluster = communities.find(c =>
      c.memberEntities.includes('Atlas')
      && c.memberEntities.includes('MercuryAuth')
      && c.memberEntities.includes('PostgreSQL'),
    )
    expect(atlasCluster).toBeDefined()
    expect(atlasCluster?.activeEdgeCount).toBeGreaterThanOrEqual(2)
    expect(atlasCluster?.factCount).toBeGreaterThanOrEqual(2)

    const countActiveFacts = (): number => {
      using db = inspect(dbPath)
      return Number(db.prepare('SELECT COUNT(*) AS n FROM facts WHERE invalid_at IS NULL').get()?.['n'] ?? 0)
    }
    const activeAfterTurn1 = countActiveFacts()

    // -------------------------------------------------------------------------
    // 2. Turn 1 duplicate -> NOOP reinforcement (0 duplicate rows + NOOP logged)
    // -------------------------------------------------------------------------
    clock.set(t1Dup)
    const turn1Dup = await memory.extractFromTurn({
      ...turn1Input,
      seq: 2,
      userText: '  my PREFERRED database is PostgreSQL.   Atlas depends on MercuryAuth.  MercuryAuth uses PostgreSQL. ',
      at: t1Dup,
    })
    expect(turn1Dup.factIds).toHaveLength(0)
    expect(turn1Dup.skippedDuplicates).toBeGreaterThanOrEqual(3)
    expect(turn1Dup.operations?.every(op => op.operation === 'NOOP')).toBe(true)
    expect(countActiveFacts()).toBe(activeAfterTurn1)

    {
      using db = inspect(dbPath)
      const noopRows = db.prepare("SELECT * FROM memory_lifecycle_events WHERE operation = 'NOOP'").all()
      expect(noopRows.length).toBeGreaterThanOrEqual(3)
      const reinforced = db.prepare("SELECT access_count FROM facts WHERE statement LIKE '%MercuryAuth uses PostgreSQL%' AND invalid_at IS NULL").get()
      expect(Number(reinforced?.['access_count'] ?? 0)).toBeGreaterThanOrEqual(1)
    }

    // -------------------------------------------------------------------------
    // 3. Turn 2 preference & topology change -> UPDATE bi-temporal edge invalidation
    //    + asOf time-travel returning Turn-1 truth at T1 and Turn-2 truth at T2
    // -------------------------------------------------------------------------
    clock.set(t2)
    const turn2 = await memory.extractFromTurn({
      ...turn1Input,
      seq: 3,
      userText: 'My preferred database is ClickHouse. MercuryAuth uses ClickHouse.',
      assistantText: 'Updated your preferred database and MercuryAuth storage backend to ClickHouse.',
      at: t2,
    })
    expect(turn2.operations?.some(op => op.operation === 'UPDATE')).toBe(true)

    const allEdges = await memory.listEdges(alice, {
      scopes: [{ layer: 'project', id: spaceA }, { layer: 'global', id: 'user-e2e' }],
      includeInvalidated: true,
      limit: 50,
    })
    const oldPgEdge = allEdges.find(e => e.sourceEntity === 'MercuryAuth' && e.relation === 'uses' && e.targetEntity === 'PostgreSQL')
    const newChEdge = allEdges.find(e => e.sourceEntity === 'MercuryAuth' && e.relation === 'uses' && e.targetEntity === 'ClickHouse')
    expect(oldPgEdge).toBeDefined()
    expect(newChEdge).toBeDefined()
    expect(oldPgEdge?.invalidatedAt).toEqual(t2)
    expect(oldPgEdge?.supersededByEdgeId).toBe(newChEdge?.id)
    expect(newChEdge?.invalidatedAt).toBeUndefined()

    // Bi-temporal asOf edge time-travel: T1 sees PostgreSQL, T2 sees ClickHouse
    const edgesAtT1 = await memory.listEdges(alice, {
      scopes: [{ layer: 'project', id: spaceA }],
      asOf: t1.toISOString(),
      limit: 50,
    })
    expect(edgesAtT1.some(e => e.sourceEntity === 'MercuryAuth' && e.targetEntity === 'PostgreSQL')).toBe(true)
    expect(edgesAtT1.some(e => e.sourceEntity === 'MercuryAuth' && e.targetEntity === 'ClickHouse')).toBe(false)

    const edgesAtT2 = await memory.listEdges(alice, {
      scopes: [{ layer: 'project', id: spaceA }],
      asOf: t2.toISOString(),
      limit: 50,
    })
    expect(edgesAtT2.some(e => e.sourceEntity === 'MercuryAuth' && e.targetEntity === 'ClickHouse')).toBe(true)
    expect(edgesAtT2.some(e => e.sourceEntity === 'MercuryAuth' && e.targetEntity === 'PostgreSQL')).toBe(false)

    // Bi-temporal fact recall time-travel: T1 returns PostgreSQL, T2 returns ClickHouse
    const recallAtT1 = await memory.recall({
      resident: alice,
      scopes: [{ layer: 'global', id: 'user-e2e' }],
      text: 'preferred database',
      asOf: t1,
      recordedBy: t2,
      limit: 10,
      recordUse: false,
    })
    expect(recallAtT1.some(f => f.statement.includes('PostgreSQL'))).toBe(true)
    expect(recallAtT1.some(f => f.statement.includes('ClickHouse'))).toBe(false)

    const recallAtT2 = await memory.recall({
      resident: alice,
      scopes: [{ layer: 'global', id: 'user-e2e' }],
      text: 'preferred database',
      asOf: t2,
      recordedBy: t2,
      limit: 10,
      recordUse: false,
    })
    expect(recallAtT2.some(f => f.statement.includes('ClickHouse'))).toBe(true)
    expect(recallAtT2.some(f => f.statement.includes('PostgreSQL'))).toBe(false)

    {
      using db = inspect(dbPath)
      const updateEvents = db.prepare("SELECT previous_statement, new_statement FROM memory_lifecycle_events WHERE operation = 'UPDATE'").all()
      expect(updateEvents.length).toBeGreaterThanOrEqual(2)
      expect(updateEvents.some(ev => String(ev['previous_statement']).includes('PostgreSQL') && String(ev['new_statement']).includes('ClickHouse'))).toBe(true)
    }

    // -------------------------------------------------------------------------
    // 4. Protected (pinned) fact conflict -> Mnemosyne Governance proposal queued
    //    without silently overwriting, then approved by human -> updated & resolved
    // -------------------------------------------------------------------------
    clock.set(t3)
    const protectedAdd = await memory.recordFact(write('Cluster primary region is us-west-2', {
      scope: { layer: 'space', id: spaceA },
      entities: ['Cluster', 'us-west-2'],
      entity: 'Cluster',
      predicate: 'region',
      validFrom: t1,
      trust: 'verified',
      pinned: true,
      spaceId: spaceA,
    }))
    expect(protectedAdd.operation).toBe('ADD')
    const protectedFactId = protectedAdd.factId!

    const conflictingCandidate = await memory.recordFact(write('Cluster primary region is eu-central-1', {
      scope: { layer: 'space', id: spaceA },
      entities: ['Cluster', 'eu-central-1'],
      entity: 'Cluster',
      predicate: 'region',
      validFrom: t3,
      trust: 'verified',
      spaceId: spaceA,
      clientId: 'codex',
    }))
    expect(conflictingCandidate.operation).toBe('NOOP')
    expect(conflictingCandidate.governanceProposalId).toBeDefined()
    const proposalId = conflictingCandidate.governanceProposalId!

    // Protected fact MUST remain active and NOT silently overwritten
    const beforeApproval = await memory.listFacts({
      resident: alice,
      scope: { layer: 'space', id: spaceA },
      limit: 20,
    })
    expect(beforeApproval.items.some(f => f.id === protectedFactId && f.statement.includes('us-west-2'))).toBe(true)
    expect(beforeApproval.items.some(f => f.statement.includes('eu-central-1'))).toBe(false)

    const pendingProposals = await memory.listGovernanceProposals({ spaceId: spaceA, status: 'pending', limit: 10 })
    expect(pendingProposals.some(p => p.id === proposalId && p.kind === 'protected-update')).toBe(true)

    // Human approves governance proposal -> fact updated & proposal resolved
    const approvedFactId = await memory.resolveGovernanceProposal(alice, proposalId, 'approve', owner, t3)
    expect(approvedFactId).toBeDefined()
    const afterApproval = await memory.listFacts({
      resident: alice,
      scope: { layer: 'space', id: spaceA },
      limit: 20,
    })
    expect(afterApproval.items.some(f => f.id === approvedFactId && f.statement.includes('eu-central-1') && f.pinned === true)).toBe(true)
    expect(afterApproval.items.some(f => f.id === protectedFactId)).toBe(false)

    {
      using db = inspect(dbPath)
      const propRow = db.prepare('SELECT status, resolved_at FROM memory_governance_proposals WHERE id = ?').get(proposalId)
      expect(propRow?.['status']).toBe('approved')
      expect(propRow?.['resolved_at']).toBeTruthy()
    }

    // -------------------------------------------------------------------------
    // 5. OpenMemory Paused toggle -> persists in Vault, excluded from
    //    compileLayeredMemory & recall, reappears immediately upon Resume
    // -------------------------------------------------------------------------
    const pauseTarget = approvedFactId!
    await memory.pauseFact(alice, pauseTarget, true, 'orsus')

    {
      using db = inspect(dbPath)
      const pausedRow = db.prepare('SELECT paused_at FROM facts WHERE id = ?').get(pauseTarget)
      expect(typeof pausedRow?.['paused_at']).toBe('string')
    }

    // Vault listing still shows the paused fact with paused=true
    const listedWhilePaused = await memory.listFacts({
      resident: alice,
      scope: { layer: 'space', id: spaceA },
      limit: 20,
    })
    expect(listedWhilePaused.items.find(f => f.id === pauseTarget)?.paused).toBe(true)

    // Strictly excluded from recall AND compileLayeredMemory
    const recalledWhilePaused = await memory.recall({
      resident: alice,
      scopes: [{ layer: 'space', id: spaceA }],
      text: 'Cluster primary region eu-central-1',
      limit: 10,
      recordUse: false,
    })
    expect(recalledWhilePaused.some(f => f.id === pauseTarget)).toBe(false)

    const compiledWhilePaused = await compileLayeredMemory(memory, {
      principalId: 'user-e2e',
      spaceId: spaceA,
      residentId: alice,
      query: 'Cluster primary region eu-central-1',
      limit: 10,
      tokenBudget: 1200,
    })
    expect(compiledWhilePaused.facts.some(f => f.id === pauseTarget)).toBe(false)
    expect(formatCompiledMemoryPrompt(compiledWhilePaused)).not.toContain('eu-central-1')

    // Resume -> immediately reappears in recall and compileLayeredMemory
    await memory.pauseFact(alice, pauseTarget, false, 'orsus')
    const recalledAfterResume = await memory.recall({
      resident: alice,
      scopes: [{ layer: 'space', id: spaceA }],
      text: 'Cluster primary region eu-central-1',
      limit: 10,
      recordUse: false,
    })
    expect(recalledAfterResume.some(f => f.id === pauseTarget)).toBe(true)

    const compiledAfterResume = await compileLayeredMemory(memory, {
      principalId: 'user-e2e',
      spaceId: spaceA,
      residentId: alice,
      query: 'Cluster primary region eu-central-1',
      limit: 10,
      tokenBudget: 1200,
    })
    expect(compiledAfterResume.facts.some(f => f.id === pauseTarget)).toBe(true)
    expect(formatCompiledMemoryPrompt(compiledAfterResume)).toContain('eu-central-1')

    // -------------------------------------------------------------------------
    // 6. Strict Space A vs Space B Vault isolation -> 0 cross-Space hits across
    //    FTS5, 384-dim vector cosine, HippoRAG PPR, and compileLayeredMemory
    // -------------------------------------------------------------------------
    await memory.recordFact(write('AlphaGateway routes to AlphaKms for deployment rollout schedule', {
      scope: { layer: 'space', id: spaceA },
      entities: ['AlphaGateway', 'AlphaKms'],
      relations: [{ sourceEntity: 'AlphaGateway', relation: 'calls', targetEntity: 'AlphaKms' }],
      validFrom: t3,
      spaceId: spaceA,
    }))
    await memory.recordFact(write('AlphaKms enforces AlphaSecret rotation every 30 days', {
      scope: { layer: 'space', id: spaceA },
      entities: ['AlphaKms', 'AlphaSecret'],
      relations: [{ sourceEntity: 'AlphaKms', relation: 'protects', targetEntity: 'AlphaSecret' }],
      validFrom: t3,
      spaceId: spaceA,
    }))
    await memory.recordFact(write('BetaGateway routes to BetaKms for deployment rollout schedule', {
      scope: { layer: 'space', id: spaceB },
      entities: ['BetaGateway', 'BetaKms'],
      relations: [{ sourceEntity: 'BetaGateway', relation: 'calls', targetEntity: 'BetaKms' }],
      validFrom: t3,
      spaceId: spaceB,
    }))
    await memory.recordFact(write('BetaKms enforces BetaSecret rotation every 14 days', {
      scope: { layer: 'space', id: spaceB },
      entities: ['BetaKms', 'BetaSecret'],
      relations: [{ sourceEntity: 'BetaKms', relation: 'protects', targetEntity: 'BetaSecret' }],
      validFrom: t3,
      spaceId: spaceB,
    }))

    // Verify 384-dim local semantic vectors are stored in SQLite
    {
      using db = inspect(dbPath)
      const vecRow = db.prepare('SELECT model, dimensions FROM fact_vectors LIMIT 1').get()
      expect(vecRow).toMatchObject({ model: LOCAL_SEMANTIC_MODEL, dimensions: LOCAL_SEMANTIC_DIMENSIONS })
    }

    // Space A query (FTS5 + 384-dim vector synonym "publish release calendar" + HippoRAG PPR "AlphaGateway")
    const spaceARecall = await memory.recallWithTrace({
      resident: alice,
      scopes: [{ layer: 'space', id: spaceA }, { layer: 'project', id: spaceA }],
      text: 'AlphaGateway deployment rollout release publish calendar',
      limit: 20,
      recordUse: false,
    })
    expect(spaceARecall.items.some(f => f.statement.includes('AlphaGateway'))).toBe(true)
    expect(spaceARecall.items.some(f => f.statement.includes('AlphaSecret'))).toBe(true)
    expect(spaceARecall.items.some(f => f.statement.includes('Beta'))).toBe(false)

    const spaceACompiled = await compileLayeredMemory(memory, {
      principalId: 'user-e2e',
      spaceId: spaceA,
      query: 'deployment rollout schedule AlphaGateway BetaGateway',
      limit: 20,
      tokenBudget: 1200,
    })
    expect(spaceACompiled.facts.some(f => f.statement.includes('AlphaGateway'))).toBe(true)
    expect(spaceACompiled.facts.some(f => f.statement.includes('Beta'))).toBe(false)

    // Space B query -> 0 Space A hits
    const spaceBCompiled = await compileLayeredMemory(memory, {
      principalId: 'user-e2e',
      spaceId: spaceB,
      query: 'deployment rollout schedule BetaGateway AlphaGateway',
      limit: 20,
      tokenBudget: 1200,
    })
    expect(spaceBCompiled.facts.some(f => f.statement.includes('BetaGateway'))).toBe(true)
    expect(spaceBCompiled.facts.some(f => f.statement.includes('Alpha'))).toBe(false)

    // -------------------------------------------------------------------------
    // 7. Real prompt-time <layered_memory> injection on BOTH a Work Session turn
    //    and a Space Resident turn + createMemoryMcpServer round-trip logging clientId='mcp'
    // -------------------------------------------------------------------------
    // 7a. Work Session turn (unbound session inferring space-alpha from cwd)
    const workSession = {
      id: SessionId('ses-work-turn'),
      meta: { cwd: `/srv/workspaces/${spaceA}/repo` },
      snapshotEvents: () => [
        {
          type: 'user/message',
          seq: 1,
          data: {
            source: { kind: 'user', principal: 'user-e2e' },
            content: [{ type: 'text', text: 'Summarize our Cluster primary region and AlphaGateway rollout policy' }],
          },
        },
      ],
    }
    const workAssembly: {
      sections: Record<string, never>[]
      contexts: { name: string; text: string; interpolate?: boolean }[]
      tools: Record<string, never>[]
      variables: Record<string, never>
    } = { sections: [], contexts: [], tools: [], variables: {} }

    const promptCtx = ctx as {
      waterfall(
        event: string,
        target: typeof workAssembly,
        req: { readonly session: object },
        fallback: () => Promise<typeof workAssembly>,
      ): Promise<typeof workAssembly>
    }
    await promptCtx.waterfall('system-prompt/assemble', workAssembly, { session: workSession }, () => Promise.resolve(workAssembly))
    const workInjected = workAssembly.contexts.find(entry => entry.name === 'memory:layered')
    expect(workInjected).toBeDefined()
    expect(workInjected?.text).toContain('<layered_memory>')
    expect(workInjected?.text).toContain('</layered_memory>')
    expect(workInjected?.text).toContain('eu-central-1')
    expect(workInjected?.text).toContain('AlphaGateway')
    expect(workInjected?.text).not.toContain('BetaGateway')

    // 7b. Space Resident turn (resident-bound session with agent-layer + space-layer memory)
    const residentId = ResidentId('res-space-alpha-lead')
    await memory.recordFact(write('Resident lead owns AlphaGateway release signoff', {
      resident: residentId,
      scope: { layer: 'agent', id: residentId },
      entities: ['AlphaGateway', 'Resident'],
      validFrom: t3,
      spaceId: spaceA,
    }))
    ctx.provide('residentMemory' as never, {
      residentOf: async (sid: SessionId) => (sid === SessionId('ses-resident-turn') ? residentId : undefined),
    } as never)

    const residentSession = {
      id: SessionId('ses-resident-turn'),
      meta: { spaceId: spaceA },
      snapshotEvents: () => [
        {
          type: 'user/message',
          seq: 1,
          data: {
            source: { kind: 'user', principal: 'user-e2e' },
            content: [{ type: 'text', text: 'Prepare AlphaGateway release signoff and check Cluster region' }],
          },
        },
      ],
    }
    const residentAssembly: {
      sections: Record<string, never>[]
      contexts: { name: string; text: string; interpolate?: boolean }[]
      tools: Record<string, never>[]
      variables: Record<string, never>
    } = { sections: [], contexts: [], tools: [], variables: {} }

    await promptCtx.waterfall('system-prompt/assemble', residentAssembly, { session: residentSession }, () => Promise.resolve(residentAssembly))
    const residentInjected = residentAssembly.contexts.find(entry => entry.name === 'memory:layered')
    expect(residentInjected).toBeDefined()
    expect(residentInjected?.text).toContain('<layered_memory>')
    expect(residentInjected?.text).toContain('</layered_memory>')
    expect(residentInjected?.text).toContain('Resident lead owns AlphaGateway release signoff')
    expect(residentInjected?.text).toContain('eu-central-1')
    expect(residentInjected?.text).not.toContain('BetaGateway')

    // 7c. Zero-dependency Memory MCP Bridge round-trip logging clientId='mcp'
    const mcpServer = createMemoryMcpServer({
      memory,
      defaultScope: { spaceId: spaceA, projectId: spaceA, principalId: 'user-e2e', residentId: alice },
      now: () => t3,
    })
    const rpcAdd = await mcpServer.handleJsonRpc({
      jsonrpc: '2.0',
      id: 101,
      method: 'tools/call',
      params: {
        name: 'add_memory',
        arguments: {
          statement: 'MCP runbook enforces canary deploy validation before full traffic shift.',
          layer: 'project',
          entities: ['CanaryDeploy'],
        },
      },
    })
    const mcpAdded = (rpcAdd.result as { structuredContent: { operation: string; factId: string; clientId: string } }).structuredContent
    expect(mcpAdded.operation).toBe('ADD')
    expect(mcpAdded.clientId).toBe('mcp')

    const mcpSearch = await mcpServer.callTool('search_memory', { query: 'canary deploy validation' })
    expect(mcpSearch.isError).toBeUndefined()
    expect((mcpSearch.structuredContent as { count: number }).count).toBeGreaterThanOrEqual(1)

    const mcpPause = await mcpServer.callTool('pause_memory', { factId: mcpAdded.factId, paused: true })
    expect(mcpPause.structuredContent).toMatchObject({ ok: true, paused: true, clientId: 'mcp' })

    const mcpTrace = await mcpServer.callTool('trace_memory', { query: 'AlphaGateway', tokenBudget: 1200 })
    expect((mcpTrace.structuredContent as { compiledFactsCount: number }).compiledFactsCount).toBeGreaterThanOrEqual(1)

    // Verify per-client analytics and lifecycle events persisted for 'mcp', 'orsus', and 'codex'
    const analytics = await memory.getClientAccessAnalytics({ spaceId: spaceA })
    const mcpStats = analytics.find(entry => entry.clientId === 'mcp')
    expect(mcpStats).toBeDefined()
    expect(mcpStats?.adds).toBeGreaterThanOrEqual(1)
    expect(mcpStats?.recalls).toBeGreaterThanOrEqual(2)
    expect(mcpStats?.pauses).toBeGreaterThanOrEqual(1)

    const mcpEvents = await memory.listLifecycleEvents({ clientId: 'mcp', limit: 20 })
    expect(mcpEvents.some(ev => ev.operation === 'ADD' && ev.clientId === 'mcp')).toBe(true)
    expect(mcpEvents.some(ev => ev.operation === 'RECALL' && ev.clientId === 'mcp')).toBe(true)
    expect(mcpEvents.some(ev => ev.operation === 'PAUSE' && ev.clientId === 'mcp')).toBe(true)

    expect(source).toBeDefined()
  })

  it('backfills real Space pages, Comms messages, Projects/Tasks/Goals, and persisted Sessions with watermarks, entity summaries, RRF+MMR+PPR, and Label Propagation communities', async () => {
    const home = await tempHome()
    await mkdir(join(home, 'storages'), { recursive: true })
    await mkdir(join(home, 'sessions', 'ses-hist-1'), { recursive: true })

    // Populate a realistic on-disk workspace SQLite database (orsus.sqlite)
    const wsDbPath = join(home, 'storages', 'orsus.sqlite')
    const wsDb = new DatabaseSync(wsDbPath)
    try {
      wsDb.exec(`
        CREATE TABLE u_space_spaces (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE u_space_pages (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE u_space_revisions (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE u_chat_channel_channel (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE u_chat_message_message (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE u_workspace_work_project (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE u_workspace_work_task (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE u_objective_objectives (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
        CREATE TABLE u_objective_key_results (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      `)
      wsDb.prepare('INSERT INTO u_space_spaces (key, value) VALUES (?, ?)').run(
        'space-prod',
        JSON.stringify({ title: 'Product HQ', archived: false, lifecycle: 'active' }),
      )
      wsDb.prepare('INSERT INTO u_space_pages (key, value) VALUES (?, ?)').run(
        'page-arch',
        JSON.stringify({
          spaceId: 'space-prod',
          title: 'Atlas 架构设计文档',
          kind: 'content',
          lifecycle: 'active',
          headRevisionId: 'rev-1',
          tags: ['Atlas', 'Architecture'],
          updatedAt: '2026-11-10T08:00:00.000Z',
        }),
      )
      wsDb.prepare('INSERT INTO u_space_revisions (key, value) VALUES (?, ?)').run(
        'rev-1',
        JSON.stringify({
          pageId: 'page-arch',
          text: '# Atlas 架构\n- 架构决策：AtlasGateway 使用 PostgreSQL16 存储核心业务数据。\n- AtlasGateway 依赖 MercuryAuth 提供身份鉴权。',
          createdAt: '2026-11-10T08:00:00.000Z',
        }),
      )
      wsDb.prepare('INSERT INTO u_chat_channel_channel (key, value) VALUES (?, ?)').run(
        'ch-eng',
        JSON.stringify({
          id: 'ch-eng',
          scope: { kind: 'space', ref: 'space-prod' },
          topic: '研发同步频道',
        }),
      )
      wsDb.prepare('INSERT INTO u_chat_message_message (key, value) VALUES (?, ?)').run(
        'msg-1',
        JSON.stringify({
          id: 'msg-1',
          channelId: 'ch-eng',
          author: { kind: 'human', principal: 'owner-lin' },
          content: '团队约定：MercuryAuth 部署在 TokyoCluster，并由 Elena 负责发布审批。',
          createdAt: Date.parse('2026-11-11T09:00:00.000Z'),
        }),
      )
      wsDb.prepare('INSERT INTO u_workspace_work_project (key, value) VALUES (?, ?)').run(
        'space-prod\0proj-atlas',
        JSON.stringify({
          id: 'proj-atlas',
          spaceId: 'space-prod',
          name: 'Atlas 2.0',
          lead: 'Elena',
          health: 'on',
          status: 'active',
          goal: '完成多区域灰度上线',
          rev: 1,
        }),
      )
      wsDb.prepare('INSERT INTO u_workspace_work_task (key, value) VALUES (?, ?)').run(
        'space-prod\0CAN-42',
        JSON.stringify({
          id: 'CAN-42',
          spaceId: 'space-prod',
          title: '配置 TokyoCluster 自动扩缩容',
          status: 'progress',
          prio: 1,
          assignee: 'Elena',
          project: 'Atlas 2.0',
          labels: ['infra'],
          desc: 'TokyoCluster 需要启用多可用区故障切换以支持 AtlasGateway。',
          rev: 1,
        }),
      )
      wsDb.prepare('INSERT INTO u_objective_objectives (key, value) VALUES (?, ?)').run(
        'obj-q4',
        JSON.stringify({
          id: 'obj-q4',
          spaceId: 'space-prod',
          title: 'Q4 稳定性提升目标',
          description: '核心服务可用性达到 99.95%',
          owner: { kind: 'human', principal: 'owner-lin' },
          state: 'active',
          confidence: 'high',
          updatedAt: Date.parse('2026-11-12T08:00:00.000Z'),
        }),
      )
      wsDb.prepare('INSERT INTO u_objective_key_results (key, value) VALUES (?, ?)').run(
        'kr-1',
        JSON.stringify({
          id: 'kr-1',
          objectiveId: 'obj-q4',
          title: 'AtlasGateway P99 延迟降至 120ms 以下',
          state: 'active',
          current: 85,
        }),
      )
    } finally {
      wsDb.close()
    }

    // Write a persisted JSONL session under home/sessions
    await writeFile(
      join(home, 'sessions', 'ses-hist-1', 'session.jsonl'),
      [
        JSON.stringify({ id: 'ses-hist-1', meta: { spaceId: 'space-prod' } }),
        JSON.stringify({
          type: 'user/message',
          seq: 1,
          timestamp: '2026-11-12T10:00:00.000Z',
          data: {
            source: { kind: 'user', principal: 'owner-lin' },
            content: [{ type: 'text', text: '请记住我偏好使用中文回复，并且不要在生产环境跳过灰度检查。' }],
          },
        }),
        JSON.stringify({
          type: 'assistant/message',
          seq: 2,
          timestamp: '2026-11-12T10:00:05.000Z',
          data: {
            message: { content: [{ type: 'text', text: '好的，已记录你的中文回复偏好和生产灰度发布规范。' }] },
          },
        }),
      ].join('\n') + '\n',
      'utf8',
    )

    const { ctx, memory, clock } = await mount({
      dshHome: home,
      path: 'memory/memory.sqlite',
      autoBackfillOnStart: false,
    })
    clock.set(day(15))

    const llmCalls = provideMockLlm(ctx, (call) => {
      if (call.system.includes('profile summary')) {
        return '核心后端服务实体，承担网关路由与稳定性保障职责。'
      }
      if (call.user.includes('sourceKind: page')) {
        return JSON.stringify({
          facts: [
            {
              action: 'ADD',
              statement: 'AtlasGateway 使用 PostgreSQL16 存储核心业务数据，并依赖 MercuryAuth 提供身份鉴权。',
              kind: 'fact',
              layer: 'space',
              entities: ['AtlasGateway', 'PostgreSQL16', 'MercuryAuth'],
              relations: [
                { sourceEntity: 'AtlasGateway', relation: 'uses', targetEntity: 'PostgreSQL16', multiValued: false },
                { sourceEntity: 'AtlasGateway', relation: 'depends_on', targetEntity: 'MercuryAuth', multiValued: true },
              ],
            },
          ],
          entityMentions: [
            { name: 'AtlasGateway', type: 'technology', context: '核心业务网关，使用 PostgreSQL16 并依赖 MercuryAuth。' },
            { name: 'PostgreSQL16', type: 'technology', context: 'AtlasGateway 的核心业务数据库。' },
          ],
          procedures: [],
          episodeSummary: '梳理了 AtlasGateway 的数据库选型与鉴权依赖。',
        })
      }
      if (call.user.includes('sourceKind: comms')) {
        return JSON.stringify({
          facts: [
            {
              action: 'ADD',
              statement: '团队约定 MercuryAuth 部署在 TokyoCluster，由 Elena 负责发布审批。',
              kind: 'fact',
              layer: 'space',
              entities: ['MercuryAuth', 'TokyoCluster', 'Elena'],
              relations: [
                { sourceEntity: 'MercuryAuth', relation: 'deploys_on', targetEntity: 'TokyoCluster', multiValued: false },
                { sourceEntity: 'Elena', relation: 'owns', targetEntity: 'MercuryAuth', multiValued: true },
              ],
            },
          ],
          entityMentions: [
            { name: 'TokyoCluster', type: 'technology', context: 'MercuryAuth 的生产部署集群。' },
            { name: 'Elena', type: 'person', context: '负责 MercuryAuth 发布审批和 Atlas 2.0 项目。' },
          ],
          procedures: [],
          episodeSummary: '研发同步频道确认了 MercuryAuth 部署集群与审批人。',
        })
      }
      if (call.user.includes('sourceKind: project')) {
        return JSON.stringify({
          facts: [
            {
              action: 'ADD',
              statement: 'Atlas 2.0 项目由 Elena 负责，目标是完成多区域灰度上线。',
              kind: 'fact',
              layer: 'project',
              entities: ['Atlas 2.0', 'Elena'],
              entity: 'Atlas 2.0',
              predicate: 'lead',
              relations: [{ sourceEntity: 'Elena', relation: 'owns', targetEntity: 'Atlas 2.0', multiValued: true }],
            },
          ],
          entityMentions: [
            { name: 'Atlas 2.0', type: 'project', context: '多区域灰度上线项目，由 Elena 负责。' },
          ],
          procedures: [],
          episodeSummary: '项目 Atlas 2.0 处于活跃推进阶段。',
        })
      }
      if (call.user.includes('sourceKind: task')) {
        return JSON.stringify({
          facts: [
            {
              action: 'ADD',
              statement: '任务「配置 TokyoCluster 自动扩缩容」由 Elena 负责，需启用多可用区故障切换以支持 AtlasGateway。',
              kind: 'fact',
              layer: 'project',
              entities: ['TokyoCluster', 'Elena', 'AtlasGateway'],
              relations: [
                { sourceEntity: 'TokyoCluster', relation: 'supports', targetEntity: 'AtlasGateway', multiValued: true },
              ],
            },
          ],
          entityMentions: [
            { name: 'TokyoCluster', type: 'technology', context: '正在配置自动扩缩容与多可用区故障切换。' },
          ],
          procedures: [],
          episodeSummary: '正在推进 TokyoCluster 自动扩缩容配置任务。',
        })
      }
      if (call.user.includes('sourceKind: goal')) {
        return JSON.stringify({
          facts: [
            {
              action: 'ADD',
              statement: 'Q4 稳定性提升目标要求核心服务可用性达到 99.95%，AtlasGateway P99 延迟降至 120ms 以下。',
              kind: 'fact',
              layer: 'space',
              entities: ['Q4 稳定性提升目标', 'AtlasGateway'],
              relations: [],
            },
          ],
          entityMentions: [
            { name: 'Q4 稳定性提升目标', type: 'concept', context: '要求可用性达到 99.95% 且延迟低于 120ms。' },
          ],
          procedures: [],
          episodeSummary: '明确了 Q4 稳定性目标及 AtlasGateway 延迟指标。',
        })
      }
      return JSON.stringify({
        facts: [
          {
            action: 'ADD',
            statement: '用户偏好中文回复，并禁止在生产环境跳过灰度检查。',
            kind: 'preference',
            layer: 'global',
            entities: ['灰度检查'],
            relations: [],
          },
        ],
        entityMentions: [],
        procedures: [],
        episodeSummary: '用户强调了中文回复偏好和生产灰度检查原则。',
      })
    })

    expect(await memory.hasIngestionWatermarks()).toBe(false)
    const firstPass = await memory.backfillWorkspaceMemory({ spaceId: 'space-prod', principalId: 'owner-lin' })
    expect(firstPass.processedSources).toBe(6)
    expect(firstPass.ingestedFacts).toBe(6)
    expect(firstPass.ingestedEpisodes).toBe(6)
    expect(firstPass.updatedEntities).toBeGreaterThanOrEqual(4)
    expect(await memory.hasIngestionWatermarks()).toBe(true)
    expect(llmCalls.some(c => c.model === 'fast-flash-v2' && c.reasoningEffort === 'off')).toBe(true)
    // Verify Zep entity narrative synthesis ran for multi-fact entities
    expect(llmCalls.some(c => c.system.includes('profile summary'))).toBe(true)

    // Second pass with unchanged revisions skips every watermarked source cleanly
    const secondPass = await memory.backfillWorkspaceMemory({ spaceId: 'space-prod', principalId: 'owner-lin' })
    expect(secondPass.processedSources).toBe(0)
    expect(secondPass.skippedWatermarks).toBeGreaterThanOrEqual(6)

    // Verify Zep entity summaries were incrementally populated
    const summaries = await memory.listEntitySummaries({ scopeIds: ['space-prod'] })
    expect(summaries.length).toBeGreaterThanOrEqual(3)
    expect(summaries.some(item => item.entityName.includes('AtlasGateway') || item.entityName.includes('Elena'))).toBe(true)

    // Verify RRF + MMR + PPR hybrid retrieval surfaces facts across docs, comms, and tasks
    const recalled = await memory.recallWithTrace({
      resident: ResidentId('space:space-prod'),
      scopes: [
        { layer: 'space', id: 'space-prod' },
        { layer: 'project', id: 'space-prod' },
        { layer: 'global', id: 'owner-lin' },
      ],
      text: 'AtlasGateway PostgreSQL16 TokyoCluster',
      limit: 10,
      recordUse: false,
    })
    expect(recalled.items.length).toBeGreaterThanOrEqual(2)
    expect(recalled.items.some(f => f.statement.includes('PostgreSQL16') || f.statement.includes('TokyoCluster'))).toBe(true)

    // Verify Weighted Label Propagation community detection over backfilled graph edges
    const edges = await memory.listEdges(ResidentId('space:space-prod'), {
      scopes: [{ layer: 'space', id: 'space-prod' }, { layer: 'project', id: 'space-prod' }],
      limit: 100,
    })
    const facts = (await memory.listFacts({
      resident: ResidentId('space:space-prod'),
      scopes: [{ layer: 'space', id: 'space-prod' }, { layer: 'project', id: 'space-prod' }],
      limit: 100,
    })).items
    expect(edges.length).toBeGreaterThanOrEqual(3)
    const communities = detectMemoryCommunities(edges, facts)
    expect(communities.length).toBeGreaterThanOrEqual(1)
  })
})
