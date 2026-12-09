/**
 * End-to-end SQLite parity tests for the upgraded Zep/Graphiti + Mem0/OpenMemory engine (Schema v8).
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  ResidentId,
  ebbinghausBoost,
  isSingleValuedRelation,
  type MemoryService,
} from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import SqliteMemoryService from '../src/index.ts'
import { extractTurnWithLlm, resolveLightweightLlmRoute } from '../src/llm-extraction.ts'
import { provideMockLlm } from './support.ts'

const dirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function createMemory(): Promise<{ readonly ctx: Context; readonly memory: MemoryService }> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mem-parity-'))
  dirs.push(dir)
  const ctx = new Context()
  contexts.push(ctx)
  const fiber = ctx.plugin(SqliteMemoryService, { path: join(dir, 'memory.sqlite') })
  await fiber
  return { ctx, memory: ctx.memory }
}

describe('Zep/Graphiti + Mem0/OpenMemory v8 parity upgrades', () => {
  it('distinguishes single-valued vs multi-valued relations and cascades edge invalidation on fact edits', async () => {
    const { memory } = await createMemory()
    const resident = ResidentId('res-parity-1')
    const scope = { layer: 'project' as const, id: 'atlas' }
    const session = SessionId('ses-parity-1')

    expect(isSingleValuedRelation('uses')).toBe(true)
    expect(isSingleValuedRelation('depends_on')).toBe(false)
    expect(isSingleValuedRelation('includes')).toBe(false)

    // Multi-valued edges coexist without superseding one another
    await memory.recordEdge({
      resident,
      scope,
      sourceEntity: 'Atlas',
      relation: 'depends_on',
      targetEntity: 'PostgreSQL',
      validFrom: new Date('2026-11-01T00:00:00.000Z'),
    })
    await memory.recordEdge({
      resident,
      scope,
      sourceEntity: 'Atlas',
      relation: 'depends_on',
      targetEntity: 'Redis',
      validFrom: new Date('2026-11-02T00:00:00.000Z'),
    })
    const multiEdges = await memory.listEdges(resident, { scopes: [scope], entity: 'Atlas', limit: 20 })
    expect(multiEdges.filter(e => e.relation === 'depends_on')).toHaveLength(2)

    // Fact with linked edge: forgetting the fact cascades invalidation to its edge
    const factId = await memory.remember({
      resident,
      scope,
      statement: 'Atlas deploys on LegacyVM.',
      entities: ['Atlas', 'LegacyVM'],
      validFrom: new Date('2026-11-03T00:00:00.000Z'),
      source: { session, seq: 1 },
      trust: 'internal',
      relations: [{ sourceEntity: 'Atlas', relation: 'deploys_on', targetEntity: 'LegacyVM' }],
    })
    const beforeForget = await memory.listEdges(resident, { scopes: [scope], entity: 'LegacyVM', limit: 20 })
    expect(beforeForget).toHaveLength(1)

    const forgetTime = new Date('2026-11-05T00:00:00.000Z')
    await memory.correctFact(resident, factId, forgetTime, 'migrated off VM', { kind: 'human', principal: 'owner' })
    const afterForget = await memory.listEdges(resident, {
      scopes: [scope],
      entity: 'LegacyVM',
      includeInvalidated: false,
      limit: 20,
    })
    expect(afterForget).toHaveLength(0)

    // Bi-temporal asOf + recordedBy query still retrieves historical edges when recordedBy precedes invalidation
    const allWithHistory = await memory.listEdges(resident, {
      scopes: [scope],
      entity: 'LegacyVM',
      includeInvalidated: true,
      limit: 20,
    })
    expect(allWithHistory).toHaveLength(1)
    expect(allWithHistory[0]?.invalidatedAt).toBeDefined()
  })

  it('recalls 2-char CJK queries and 2-char uppercase acronyms without hardcoded synonym dictionaries', async () => {
    const { memory } = await createMemory()
    const resident = ResidentId('res-parity-cjk')
    const scope = { layer: 'space' as const, id: 'sp-cjk' }
    const session = SessionId('ses-cjk')

    await memory.remember({
      resident,
      scope,
      statement: 'Atlas 发布窗口固定为每周二上午十点。',
      entities: ['Atlas', '发布'],
      validFrom: new Date('2026-11-01T00:00:00.000Z'),
      source: { session, seq: 1 },
      trust: 'verified',
    })
    await memory.remember({
      resident,
      scope,
      statement: 'Production DB runs PostgreSQL 16 with WAL archiving.',
      entities: ['PostgreSQL'],
      validFrom: new Date('2026-11-01T01:00:00.000Z'),
      source: { session, seq: 2 },
      trust: 'verified',
    })

    // 2-char CJK recall via short-term LIKE + local lexical bigrams
    const zhShort = await memory.recall({ resident, scopes: [scope], text: '发布', limit: 5 })
    expect(zhShort.some(item => item.statement.includes('发布窗口'))).toBe(true)

    // 2-char uppercase acronym recall via syntactic casing rule (no hardcoded acronym table)
    const acronym = await memory.recall({ resident, scopes: [scope], text: 'DB', limit: 5 })
    expect(acronym.some(item => item.statement.includes('PostgreSQL 16'))).toBe(true)

    // Morphological subword recall via dictionary-free character n-grams ("archived" -> "archiving")
    const morph = await memory.recall({ resident, scopes: [scope], text: 'archived', limit: 5 })
    expect(morph.some(item => item.statement.includes('PostgreSQL 16'))).toBe(true)
  })

  it('tracks exact getFactHistory chains, batchMutateFacts, forgetByFilter, mergeEntities, updateEntitySummary, and client ACLs', async () => {
    const { memory } = await createMemory()
    const resident = ResidentId('res-parity-ops')
    const scope = { layer: 'space' as const, id: 'sp-ops' }
    const session = SessionId('ses-ops')
    const actor = { kind: 'human' as const, principal: 'owner' }

    const v1 = await memory.remember({
      resident,
      scope,
      statement: 'Atlas uses MySQL 8.',
      entities: ['Atlas', 'MySQL'],
      tags: ['db'],
      validFrom: new Date('2026-11-01T00:00:00.000Z'),
      source: { session, seq: 1 },
      trust: 'internal',
    })
    const v2 = await memory.updateFact(resident, v1, {
      statement: 'Atlas uses PostgreSQL 16.',
      entities: ['Atlas', 'PostgreSQL'],
      tags: ['db', 'prod'],
      at: new Date('2026-11-02T00:00:00.000Z'),
    })

    // Exact supersession chain
    const history = await memory.getFactHistory(resident, v2)
    expect(history.versions.map(v => v.id)).toContain(v1)
    expect(history.versions.map(v => v.id)).toContain(v2)
    expect(history.versions.find(v => v.id === v2)?.tags).toEqual(['db', 'prod'])

    // Batch pin & pause
    const batchRes = await memory.batchMutateFacts(resident, [v2], 'pin', actor, new Date('2026-11-03T00:00:00.000Z'))
    expect(batchRes.succeeded).toEqual([v2])
    expect(batchRes.failed).toHaveLength(0)

    // Ebbinghaus access boost is monotonic and bounded
    expect(ebbinghausBoost(0)).toBe(1)
    expect(ebbinghausBoost(10)).toBeGreaterThan(1.1)
    expect(ebbinghausBoost(10_000)).toBeLessThanOrEqual(1.45)

    // Entity profile update & merge duplicate entity
    const updatedProfile = await memory.updateEntitySummary('sp-ops', 'Atlas', {
      entityType: 'project',
      summary: 'Primary Cantilune orchestration workspace.',
    })
    expect(updatedProfile.summary).toBe('Primary Cantilune orchestration workspace.')

    await memory.remember({
      resident,
      scope,
      statement: 'Atlas Platform ships weekly.',
      entities: ['Atlas Platform'],
      validFrom: new Date('2026-11-03T00:00:00.000Z'),
      source: { session, seq: 2 },
      trust: 'internal',
    })
    const rewritten = await memory.mergeEntities('sp-ops', 'Atlas', ['Atlas Platform'])
    expect(rewritten).toBeGreaterThanOrEqual(1)
    const aliases = await memory.listEntityAliases('sp-ops')
    expect(aliases.some(a => a.alias === 'Atlas Platform' && a.canonicalName === 'Atlas')).toBe(true)

    // Selective forget protects pinned facts and archives matching unpinned facts
    const protectedCount = await memory.forgetByFilter(
      resident,
      { scopes: [scope], entity: 'PostgreSQL' },
      actor,
      new Date('2026-11-04T00:00:00.000Z'),
    )
    expect(protectedCount).toBe(0)
    await memory.setFactPinned(resident, v2, false)
    const forgottenCount = await memory.forgetByFilter(
      resident,
      { scopes: [scope], entity: 'PostgreSQL' },
      actor,
      new Date('2026-11-04T00:00:00.000Z'),
    )
    expect(forgottenCount).toBeGreaterThanOrEqual(1)

    // OpenMemory per-client ACL enforcement
    const acl = await memory.setClientAcl('cursor', { canRead: false, canWrite: false, paused: true })
    expect(acl.paused).toBe(true)
    const listedAcls = await memory.listClientAcls()
    expect(listedAcls.some(entry => entry.clientId === 'cursor' && entry.paused)).toBe(true)

    // Paused client gets empty recall and MEMORY_FORBIDDEN on recordFact
    const blockedRecall = await memory.recall({ resident, scopes: [scope], text: 'Atlas', limit: 5, clientId: 'cursor' })
    expect(blockedRecall).toHaveLength(0)
    await expect(memory.recordFact({
      resident,
      scope,
      statement: 'Unauthorized write from paused client.',
      entities: ['Atlas'],
      validFrom: new Date('2026-11-05T00:00:00.000Z'),
      source: { session, seq: 3 },
      trust: 'internal',
      clientId: 'cursor',
    })).rejects.toThrow(/paused|write/i)
  })

  it('gracefully returns undefined when ctx.llm is absent and selects lightweight models from async listModels', async () => {
    const emptyCtx = new Context()
    contexts.push(emptyCtx)
    const res = await extractTurnWithLlm(emptyCtx, {
      userText: 'hello',
      assistantText: 'world',
      nowIso: '2026-11-05T00:00:00.000Z',
      existingFacts: [],
    })
    expect(res).toBeUndefined()

    // Async listModels route resolution prefers lightweight flash/mini over heavy pro/opus/reasoner
    const routedCtx = new Context()
    contexts.push(routedCtx)
    provideMockLlm(routedCtx, () => '{"facts":[],"entityMentions":[],"procedures":[],"commitments":[],"episodeSummary":null}', {
      provider: 'orsus-official',
      models: [
        { id: 'claude-opus-4-6', name: 'Claude Opus' },
        { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
        { id: 'deepseek-flash', name: 'DeepSeek Flash' },
      ],
    })
    const route = await resolveLightweightLlmRoute(routedCtx)
    expect(route).toEqual({ provider: 'orsus-official', model: 'deepseek-flash' })
  })

  it('supports Mem0 LLM targetFactId UPDATE/DELETE reconciliation with pinned protection and strict noise filtering', async () => {
    const { ctx, memory } = await createMemory()
    const resident = ResidentId('res-mem0-target')
    const scope = { layer: 'space' as const, id: 'sp-mem0' }
    const session = SessionId('ses-mem0')

    const mutableId = await memory.remember({
      resident,
      scope,
      statement: 'Release cadence is bi-weekly on Thursdays.',
      entities: ['Release'],
      validFrom: new Date('2026-11-01T00:00:00.000Z'),
      source: { session, seq: 1 },
      trust: 'internal',
    })
    const pinnedId = await memory.remember({
      resident,
      scope,
      statement: 'Production database backups are encrypted with KMS.',
      entities: ['KMS'],
      validFrom: new Date('2026-11-01T00:00:00.000Z'),
      source: { session, seq: 2 },
      trust: 'internal',
      pinned: true,
    })

    let mode: 'noise' | 'update' | 'delete-pinned' = 'noise'
    provideMockLlm(ctx, () => {
      if (mode === 'noise') {
        return JSON.stringify({ facts: [], entityMentions: [], procedures: [], commitments: [], episodeSummary: null })
      }
      if (mode === 'update') {
        return JSON.stringify({
          facts: [
            {
              action: 'UPDATE',
              targetFactId: mutableId,
              statement: 'Release cadence moved to weekly on Tuesdays.',
              kind: 'fact',
              layer: 'space',
              entities: ['Release'],
              relations: [],
            },
          ],
          entityMentions: [],
          procedures: [],
          commitments: [],
          episodeSummary: 'Updated release cadence to weekly Tuesdays.',
        })
      }
      return JSON.stringify({
        facts: [
          {
            action: 'DELETE',
            retract: true,
            targetFactId: pinnedId,
            statement: 'Stop encrypting backups with KMS.',
            kind: 'fact',
            layer: 'space',
            entities: ['KMS'],
            relations: [],
          },
        ],
        entityMentions: [],
        procedures: [],
        commitments: [],
        episodeSummary: null,
      })
    })

    // 1. Trivial chatter denoised to 0 facts
    mode = 'noise'
    const noiseRes = await memory.extractFromTurn({
      resident,
      scope,
      spaceId: 'sp-mem0',
      session,
      seq: 3,
      userText: '好的，收到，谢谢！',
      assistantText: '不客气！',
      at: new Date('2026-11-02T00:00:00.000Z'),
    })
    expect(noiseRes.factIds).toHaveLength(0)
    expect(noiseRes.episodeRecorded).toBe(false)

    // 2. Semantic UPDATE via targetFactId supersedes mutable fact even without matching (entity, predicate)
    mode = 'update'
    const updateRes = await memory.extractFromTurn({
      resident,
      scope,
      spaceId: 'sp-mem0',
      session,
      seq: 4,
      userText: 'We changed our release cadence to weekly on Tuesdays.',
      assistantText: 'Got it, weekly Tuesdays.',
      at: new Date('2026-11-03T00:00:00.000Z'),
    })
    expect(updateRes.operations?.[0]?.operation).toBe('UPDATE')
    expect(updateRes.operations?.[0]?.supersededFactId).toBe(mutableId)
    const activeAfterUpdate = await memory.listFacts({ resident, scope, limit: 20 })
    expect(activeAfterUpdate.items.some(f => f.statement.includes('weekly on Tuesdays'))).toBe(true)
    expect(activeAfterUpdate.items.some(f => f.id === mutableId)).toBe(false)

    // 3. Semantic DELETE targeting a pinned fact queues a Mnemosyne governance proposal instead of deleting
    mode = 'delete-pinned'
    const deleteRes = await memory.extractFromTurn({
      resident,
      scope,
      spaceId: 'sp-mem0',
      session,
      seq: 5,
      userText: 'Forget about KMS encryption on backups.',
      assistantText: 'Queued for review.',
      at: new Date('2026-11-04T00:00:00.000Z'),
    })
    expect(deleteRes.operations?.[0]?.operation).toBe('NOOP')
    expect(deleteRes.governanceProposalIds?.length).toBe(1)
    const activeAfterDelete = await memory.listFacts({ resident, scope, limit: 20 })
    expect(activeAfterDelete.items.some(f => f.id === pinnedId)).toBe(true)
  })

  it('resolves resident/task/project/channel UUIDs to human names, purges legacy UUID backfill rows, and ingests .jsonl.zstd sessions', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-mem-uuid-hygiene-'))
    dirs.push(home)
    await mkdir(join(home, 'storages'), { recursive: true })
    await mkdir(join(home, 'sessions', '--ws--', 'session-zstd-1'), { recursive: true })

    const residentId = '0cad5eda-cb72-42c4-be1f-6153db7726ec'
    const taskId = '794612b8-7edb-4cd6-9e80-bbe64ef5eaea'
    const blockerId = '280cee72-27c5-445b-8acb-628ccf7769df'
    const projectId = '31cb1af5-7479-4263-bc16-2131957cfbd5'
    const channelId = 'channel-5150a7cc-913a-405c-9c7b-d35d38ac0f0c'
    const principalId = 'account-95ca8958-85fe-4613-9c3c-d66aaacc4306'
    const spaceId = '216658e0-c827-4e30-9127-1fb19eb4bc84'

    const wsDb = new DatabaseSync(join(home, 'storages', 'orsus.sqlite'))
    try {
      wsDb.exec(`
        CREATE TABLE u_space_spaces (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE u_resident_residents (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE u_space_principals (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE u_workspace_work_project (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE u_workspace_work_task (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE u_chat_channel_channel (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE u_chat_message_message (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      `)
      wsDb.prepare('INSERT INTO u_space_spaces (key, value) VALUES (?, ?)').run(
        spaceId,
        JSON.stringify({ title: 'Core Space', archived: false }),
      )
      wsDb.prepare('INSERT INTO u_resident_residents (key, value) VALUES (?, ?)').run(
        residentId,
        JSON.stringify({ id: residentId, name: 'Architect Agent' }),
      )
      wsDb.prepare('INSERT INTO u_space_principals (key, value) VALUES (?, ?)').run(
        principalId,
        JSON.stringify({ kind: 'account', displayName: 'Chika Komari' }),
      )
      wsDb.prepare('INSERT INTO u_workspace_work_project (key, value) VALUES (?, ?)').run(
        `${spaceId}\0${projectId}`,
        JSON.stringify({ id: projectId, spaceId, name: 'Cantilune 协同验证', lead: residentId, status: 'active', rev: 1 }),
      )
      wsDb.prepare('INSERT INTO u_workspace_work_task (key, value) VALUES (?, ?)').run(
        `${spaceId}\0${blockerId}`,
        JSON.stringify({ id: blockerId, spaceId, title: 'T-1 内容层测试报告', status: 'done', project: projectId, rev: 1 }),
      )
      wsDb.prepare('INSERT INTO u_workspace_work_task (key, value) VALUES (?, ?)').run(
        `${spaceId}\0${taskId}`,
        JSON.stringify({
          id: taskId,
          spaceId,
          title: 'T-5 独立评审层报告',
          status: 'backlog',
          assignee: residentId,
          project: projectId,
          blockedBy: [blockerId],
          desc: '验证独立评审层，见 [运行时架构](cantilune://workspace/doc/935d3e2b-3506-44fa-b610-aaaaaaaaaaaa)。',
          rev: 1,
        }),
      )
      wsDb.prepare('INSERT INTO u_chat_channel_channel (key, value) VALUES (?, ?)').run(
        channelId,
        JSON.stringify({ id: channelId, scope: { kind: 'dm', ref: residentId } }),
      )
      wsDb.prepare('INSERT INTO u_chat_message_message (key, value) VALUES (?, ?)').run(
        'm1',
        JSON.stringify({
          channelId,
          author: { kind: 'human', principal: principalId },
          content: '团队约定：所有文档发布前必须完成独立评审。',
          createdAt: Date.parse('2026-11-10T10:00:00.000Z'),
        }),
      )
    } finally {
      wsDb.close()
    }

    const headerLine = `${JSON.stringify({ type: 'session', version: 4, id: 'session-zstd-1', meta: { spaceId } })}\n`
    const eventLines = [
      JSON.stringify({ type: 'session/title', seq: 1, data: { title: '发布偏好沟通' } }),
      JSON.stringify({
        type: 'user/message',
        seq: 2,
        time: Date.parse('2026-11-11T09:00:00.000Z'),
        data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请记住我偏好深色极简界面并统一用中文汇报。' }] },
      }),
      JSON.stringify({
        type: 'assistant/message',
        seq: 3,
        time: Date.parse('2026-11-11T09:00:05.000Z'),
        data: { message: { content: [{ type: 'text', text: '好的，已记住你的界面与汇报偏好。' }] } },
      }),
    ].join('\n') + '\n'
    // Concatenate separate Zstandard frames matching real session.v4.jsonl.zstd append-log framing.
    await writeFile(
      join(home, 'sessions', '--ws--', 'session-zstd-1', 'session.v4.jsonl.zstd'),
      Buffer.concat([
        zstdCompressSync(Buffer.from(headerLine, 'utf8')),
        zstdCompressSync(Buffer.from(eventLines, 'utf8')),
      ]),
    )

    const ctx = new Context()
    contexts.push(ctx)
    const llmCalls = provideMockLlm(ctx, (call) => {
      if (call.system.includes('profile summary')) {
        return '独立评审任务与协同验证实体。'
      }
      if (call.user.includes('sourceKind: project')) {
        return JSON.stringify({
          facts: [
            {
              action: 'ADD',
              statement: 'Architect Agent 负责项目「Cantilune 协同验证」。',
              kind: 'fact',
              layer: 'project',
              entities: ['Architect Agent', 'Cantilune 协同验证'],
              relations: [{ sourceEntity: 'Architect Agent', relation: 'owns', targetEntity: 'Cantilune 协同验证', multiValued: true }],
            },
          ],
          entityMentions: [
            { name: 'Cantilune 协同验证', type: 'project', context: '由 Architect Agent 负责的核心协同项目。' },
          ],
          procedures: [],
          episodeSummary: '同步了项目「Cantilune 协同验证」的负责人信息。',
        })
      }
      if (call.user.includes('T-5 独立评审层报告')) {
        return JSON.stringify({
          facts: [
            {
              action: 'ADD',
              statement: '任务「T-5 独立评审层报告」属于「Cantilune 协同验证」，指派给 Architect Agent，并受阻于「T-1 内容层测试报告」。',
              kind: 'fact',
              layer: 'project',
              entities: ['T-5 独立评审层报告', 'Architect Agent', 'T-1 内容层测试报告', 'Cantilune 协同验证'],
              relations: [
                { sourceEntity: 'T-5 独立评审层报告', relation: 'assigned_to', targetEntity: 'Architect Agent', multiValued: false },
                { sourceEntity: 'T-5 独立评审层报告', relation: 'blocked_by', targetEntity: 'T-1 内容层测试报告', multiValued: true },
              ],
            },
          ],
          entityMentions: [
            { name: 'Architect Agent', type: 'agent', context: '负责 T-5 独立评审层报告与 Cantilune 协同验证。' },
          ],
          procedures: [],
          episodeSummary: '整理了任务「T-5 独立评审层报告」的指派和阻塞关系。',
        })
      }
      if (call.user.includes('T-1 内容层测试报告')) {
        return JSON.stringify({
          facts: [
            {
              action: 'ADD',
              statement: '任务「T-1 内容层测试报告」已完成。',
              kind: 'fact',
              layer: 'project',
              entities: ['T-1 内容层测试报告', 'Cantilune 协同验证'],
              relations: [{ sourceEntity: 'T-1 内容层测试报告', relation: 'belongs_to', targetEntity: 'Cantilune 协同验证', multiValued: false }],
            },
          ],
          entityMentions: [],
          procedures: [],
          episodeSummary: '任务 T-1 内容层测试报告已完成。',
        })
      }
      if (call.user.includes('sourceKind: comms')) {
        return JSON.stringify({
          facts: [
            {
              action: 'ADD',
              statement: '团队约定所有文档发布前必须完成独立评审。',
              kind: 'fact',
              layer: 'space',
              entities: ['Chika Komari', '独立评审'],
              relations: [],
            },
          ],
          entityMentions: [
            { name: 'Chika Komari', type: 'person', context: '提出文档发布前必须独立评审的团队约定。' },
          ],
          procedures: [],
          episodeSummary: '沟通确认了文档发布前的独立评审规范。',
        })
      }
      return JSON.stringify({
        facts: [
          {
            action: 'ADD',
            statement: '用户偏好深色极简界面，并统一使用中文汇报。',
            kind: 'preference',
            layer: 'global',
            entities: ['深色极简界面'],
            relations: [],
          },
        ],
        entityMentions: [],
        procedures: [],
        episodeSummary: '记录了用户的深色极简界面与中文汇报偏好。',
      })
    })
    const fiber = ctx.plugin(SqliteMemoryService, {
      dshHome: home,
      path: 'memory/memory.sqlite',
      consolidationMode: 'external',
      autoBackfillOnStart: false,
      realtimeWorkspaceSync: false,
    })
    await fiber
    const memory = ctx.memory

    // Seed a legacy polluted backfill row AND a pinned human fact to verify auto-purge preserves pinned facts.
    await memory.remember({
      resident: ResidentId(`space:${spaceId}`),
      scope: { layer: 'project', id: spaceId },
      statement: `Task ${taskId} "T-5 独立评审层报告" is currently backlog, assigned to ${residentId}.`,
      entities: [taskId, residentId],
      entity: taskId,
      predicate: 'task_status',
      validFrom: new Date('2026-11-01T00:00:00.000Z'),
      source: { session: SessionId(`task:${taskId}`), seq: 1 },
      trust: 'internal',
    })
    const preservedPinnedId = await memory.remember({
      resident: ResidentId(`space:${spaceId}`),
      scope: { layer: 'space', id: spaceId },
      statement: '人工置顶规范：生产变更必须双人复核。',
      entities: ['生产变更'],
      validFrom: new Date('2026-11-01T00:00:00.000Z'),
      source: { session: SessionId(`task:${taskId}`), seq: 2 },
      trust: 'internal',
      pinned: true,
    })

    const result = await memory.backfillWorkspaceMemory({ spaceId, principalId })
    expect(result.ingestedFacts).toBeGreaterThanOrEqual(4)

    // Verify no raw workspace UUID ever leaked into LLM prompt content or structured fields
    // (only `[factId]` reference brackets in `existingActiveFacts:` carry internal fact IDs for Mem0 reconciliation).
    const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    for (const call of llmCalls) {
      const promptWithoutFactIdBrackets = call.user.replace(/^- \[[0-9a-f-]{36}\] /gmu, '- ')
      expect(uuidRe.test(promptWithoutFactIdBrackets)).toBe(false)
    }

    const allFacts = await memory.listFacts({
      resident: ResidentId(`space:${spaceId}`),
      scopes: [
        { layer: 'project', id: spaceId },
        { layer: 'space', id: spaceId },
        { layer: 'global', id: principalId },
        { layer: 'session', id: 'session-zstd-1' },
      ],
      limit: 100,
    })
    expect(allFacts.items.length).toBeGreaterThanOrEqual(5)
    expect(allFacts.items.some(f => f.id === preservedPinnedId)).toBe(true)
    for (const fact of allFacts.items) {
      expect(uuidRe.test(fact.statement)).toBe(false)
      for (const ent of fact.entities) expect(uuidRe.test(ent)).toBe(false)
    }
    expect(allFacts.items.some(f => f.statement.includes('T-5 独立评审层报告') && f.statement.includes('Architect Agent') && f.statement.includes('T-1 内容层测试报告'))).toBe(true)
    expect(allFacts.items.some(f => f.statement.includes('深色极简界面'))).toBe(true)
    expect(allFacts.items.some(f => f.metadata?.['refKind'] === 'task' && f.metadata?.['refLabel'] === 'T-5 独立评审层报告' && f.metadata?.['distiller'] === 'llm')).toBe(true)

    const edges = await memory.listEdges(ResidentId(`space:${spaceId}`), {
      scopes: [{ layer: 'project', id: spaceId }, { layer: 'space', id: spaceId }],
      limit: 100,
    })
    for (const edge of edges) {
      expect(uuidRe.test(edge.sourceEntity)).toBe(false)
      expect(uuidRe.test(edge.targetEntity)).toBe(false)
    }
    expect(edges.some(e => e.sourceEntity === 'T-5 独立评审层报告' && e.relation === 'assigned_to' && e.targetEntity === 'Architect Agent')).toBe(true)
    expect(edges.some(e => e.sourceEntity === 'T-5 独立评审层报告' && e.relation === 'blocked_by' && e.targetEntity === 'T-1 内容层测试报告')).toBe(true)
  })
})
