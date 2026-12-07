/** Shared keyless test harness mounting `storageDomain`, `evidence`, `agent-loop`, `tools`, and `research-loop`. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import {
  MemoryStorageMedia,
  createFakeClock,
  mountAgentLoopTestDependencies,
  mountMemoryStorageDomain,
  provideWorkingDirectoryFixture,
  type FakeClock,
} from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  Config as EvidenceConfig,
  EvidenceActorId,
  RunId,
  createEvidencePlugin,
  hashContent,
  type EvidenceActor,
  type EvidenceService,
  type RunInput,
} from '@moonweaveai/cantilune-experimental-evidence'
import { InboxItemId } from '@moonweaveai/cantilune-experimental-human-inbox/types'
import { ResidentId, type MemberRef } from '@moonweaveai/cantilune-experimental-resident/types'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import { MockAdapter } from '../../../../core/agent-loop/tests/mock-adapter.ts'
import {
  CampaignEdgeId,
  CampaignId,
  CampaignNodeId,
  CheckpointId,
  Config,
  ResearchLoopError,
  createResearchLoopPlugin,
  type CampaignSnapshot,
  type CampaignSpaceMirrorRefs,
  type CheckpointInboxPort,
  type CheckpointRecord,
  type ConfigInput,
  type ResearchLoopErrorCode,
  type ResearchLoopPorts,
  type ResearchLoopService,
  type SpaceMirrorPort,
} from '../../src/index.ts'

/** Fixed test evidence actor. */
export const TEST_ACTOR: EvidenceActor = {
  kind: 'resident',
  id: EvidenceActorId('researcher-1'),
}

/** Fixed test human actor for checkpoint decisions. */
export const TEST_HUMAN: MemberRef = {
  kind: 'human',
  principal: 'human-pi',
}

/** Fixed test agent poster ref for checkpoint creation. */
export const TEST_AGENT_REF: MemberRef = {
  kind: 'agent',
  resident: ResidentId('researcher-1'),
}

/** Fixed default Session id. */
export const TEST_SESSION = SessionId('research-session-1')

/** Recording Space mirror double tracking every synced snapshot. */
export class FakeSpaceMirror implements SpaceMirrorPort {
  readonly synced: CampaignSnapshot[] = []

  syncCampaign(snapshot: CampaignSnapshot): Promise<CampaignSpaceMirrorRefs | undefined> {
    this.synced.push(snapshot)
    const spaceId = snapshot.campaign.spaceMirror?.spaceId
    if (spaceId === undefined) return Promise.resolve(undefined)
    return Promise.resolve({
      spaceId,
      projectId: `space-proj-${snapshot.campaign.id}`,
      worldModelDocId: `space-world-${snapshot.campaign.id}`,
      nodesDbDocId: `space-nodes-${snapshot.campaign.id}`,
      edgesDbDocId: `space-edges-${snapshot.campaign.id}`,
    })
  }
}

/** Recording checkpoint inbox double tracking every posted checkpoint item. */
export class FakeCheckpointInbox implements CheckpointInboxPort {
  readonly posted: {
    readonly checkpoint: CheckpointRecord
    readonly from: MemberRef
    readonly section: string
    readonly expiresAt: number
    readonly itemId: InboxItemId
  }[] = []

  private counter = 0

  postCheckpoint(
    checkpoint: CheckpointRecord,
    from: MemberRef,
    section: string,
    expiresAt: number,
  ): Promise<InboxItemId> {
    const itemId = InboxItemId(`inbox-chk-${++this.counter}`)
    this.posted.push({ checkpoint, from, section, expiresAt, itemId })
    return Promise.resolve(itemId)
  }
}

/** Options of {@link bootResearchLoop}. */
export interface BootOptions {
  /** Shared simulated disk; reuse across boots to test durability across restarts. */
  readonly media?: MemoryStorageMedia | undefined
  /** Plugin configuration overrides. */
  readonly config?: ConfigInput | undefined
  /** Optional port overrides. */
  readonly ports?: ResearchLoopPorts | undefined
  /** Mount full `AgentLoop` + `ctx.tools` + live `Agent`; defaults to `false`. */
  readonly withAgentLoop?: boolean | undefined
  /** Mount `ctx.evidence`; defaults to `true`. */
  readonly withEvidence?: boolean | undefined
}

/** Booted research-loop fixture. */
export interface BootedResearchLoop {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly media: MemoryStorageMedia
  readonly researchLoop: ResearchLoopService
  readonly evidence: EvidenceService | undefined
  readonly agent: Agent | undefined
  readonly root: string | undefined
  dispose(): Promise<void>
}

let toolCallCounter = 0

/**
 * Boot `@moonweaveai/cantilune-experimental-research-loop` over an in-memory storage domain with deterministic clocks and id minters.
 * @param options - storage media, config, ports, and optional AgentLoop mounting.
 * @returns booted fixture with clean teardown.
 */
export async function bootResearchLoop(options: BootOptions = {}): Promise<BootedResearchLoop> {
  const ctx = new Context()
  const clock = createFakeClock(new Date(1_720_000_000_000))
  const media = options.media ?? new MemoryStorageMedia()
  let root: string | undefined

  await mountMemoryStorageDomain(ctx, { media })

  let runCounter = 0
  if (options.withEvidence !== false) {
    await ctx.plugin(createEvidencePlugin({ clock, newRunId: () => RunId(`run-${++runCounter}`) }), EvidenceConfig({}))
  }

  let agent: Agent | undefined
  if (options.withAgentLoop === true) {
    root = await mkdtemp(join(tmpdir(), 'dsh-research-loop-'))
    await mountAgentLoopTestDependencies(ctx)
    provideWorkingDirectoryFixture(ctx, root)
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  }

  let campCounter = 0
  let nodeCounter = 0
  let edgeCounter = 0
  let chkCounter = 0
  let tokenCounter = 0

  await ctx.plugin(
    createResearchLoopPlugin({
      clock,
      ports: options.ports,
      idMinters: {
        campaign: () => CampaignId(`camp-${++campCounter}`),
        node: () => CampaignNodeId(`node-${++nodeCounter}`),
        edge: () => CampaignEdgeId(`edge-${++edgeCounter}`),
        checkpoint: () => CheckpointId(`chk-${++chkCounter}`),
        token: () => `tok-${++tokenCounter}`,
      },
    }),
    Config(options.config ?? {}),
  )

  if (options.withAgentLoop === true && root !== undefined) {
    agent = await ctx.agentLoop.create(TEST_SESSION, { provider: 'mock', model: 'mock' }, { cwd: root })
  }

  return {
    ctx,
    clock,
    media,
    researchLoop: ctx.researchLoop,
    evidence: ctx.get('evidence'),
    agent,
    root,
    dispose: async () => {
      await ctx.fiber.dispose()
      if (root !== undefined) {
        await rm(root, { recursive: true, force: true })
      }
    },
  }
}

/** Build a complete reproducibility run tuple suitable for `ctx.evidence.recordRun()`. */
export function completeRunInput(seed: string, overrides: RunInput = {}): RunInput {
  return {
    commit: 'a'.repeat(40),
    patchHash: hashContent(`patch-${seed}`),
    imageDigest: `sha256:${'b'.repeat(64)}`,
    lockfileHash: hashContent('lockfile-v1'),
    seed,
    command: `python run_exp.py --seed ${seed}`,
    datasetHash: hashContent('dataset-v1'),
    metricsHash: hashContent(`metrics-${seed}`),
    startedAt: 1_720_000_000_000,
    endedAt: 1_720_000_060_000,
    ...overrides,
  }
}

/**
 * Assert that a promise rejects with a {@link ResearchLoopError} carrying the expected code.
 * @param promise - promise expected to reject.
 * @param code - expected `ResearchLoopErrorCode`.
 * @returns the caught `ResearchLoopError`.
 */
export async function rejectedWith(promise: PromiseLike<unknown>, code: ResearchLoopErrorCode): Promise<ResearchLoopError> {
  const caught: unknown = await promise.then(() => undefined, (error: unknown) => error)
  if (!(caught instanceof ResearchLoopError) || caught.code !== code) {
    throw new Error(`expected ResearchLoopError(${code}), received ${String(caught)}`)
  }
  return caught
}

/**
 * Execute one tool call through `ctx.tools.execute` as the given Agent, running all `tools/pre-execute` and `tools/post-execute` hooks.
 * @param ctx - booted Cordis context with `tools`.
 * @param agent - calling Agent.
 * @param name - registered tool name.
 * @param args - parsed JSON arguments.
 * @returns canonical tool execution result.
 */
export function executeToolCall(ctx: Context, agent: Agent, name: string, args: unknown) {
  const callId = ToolCallId(`rl-call-${++toolCallCounter}`)
  agent.session.append('tool/call', { turn: 0, step: 0, callId, name, arguments: JSON.stringify(args) })
  return ctx.tools.execute({
    callId,
    name,
    arguments: args,
    signal: new AbortController().signal,
    agent,
  })
}
