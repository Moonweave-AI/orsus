import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ActionClassification, ClassifierCall, ToolClassifier } from '@moonweaveai/orsus-experimental-autonomy/types'
import {
  Config,
  ResearchLoopError,
  createResearchLoopPlugin,
  presentCampaignCall,
  presentCampaignResult,
  type CheckpointResumeEvent,
} from '../src/index.ts'
import {
  FakeCheckpointInbox,
  TEST_ACTOR,
  TEST_AGENT_REF,
  TEST_HUMAN,
  TEST_SESSION,
  bootResearchLoop,
  executeToolCall,
  rejectedWith,
  type BootedResearchLoop,
} from './support/harness.ts'

const fixtures: BootedResearchLoop[] = []

afterEach(async () => {
  while (fixtures.length > 0) {
    await fixtures.pop()!.dispose()
  }
})

describe('checkpoints with continuations and exactly-once resume', () => {
  it('supports continue, redirect, and stop and refuses double-approve (sequential and concurrent)', async () => {
    const inbox = new FakeCheckpointInbox()
    const booted = await bootResearchLoop({ ports: { checkpointInbox: inbox } })
    fixtures.push(booted)
    const rl = booted.researchLoop

    const created = await rl.createCampaign({
      title: 'Checkpoint Campaign',
      question: 'Initial question',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })
    const campaignId = created.campaign.id

    const resumed: CheckpointResumeEvent[] = []
    const unsub = rl.onCheckpointResume((event) => {
      resumed.push(event)
    })

    // 1. continue + sequential double-approve refused.
    const chk1 = await rl.createCheckpoint({
      campaignId,
      title: 'Approve phase 2 compute budget',
      summary: 'Ready to launch ablation suite.',
      recipients: ['human-pi'],
      from: TEST_AGENT_REF,
    })
    expect(chk1.status).toBe('open')
    expect(chk1.inboxItemId).toBeDefined()
    expect(inbox.posted).toHaveLength(1)
    expect(rl.getCampaign(campaignId)?.campaign.status).toBe('paused')

    // Agents cannot decide human checkpoints.
    await rejectedWith(
      rl.decideCheckpoint({ checkpointId: chk1.id, decision: 'continue', actor: TEST_AGENT_REF }),
      'RESEARCH_LOOP_INPUT_INVALID',
    )

    const settled1 = await rl.decideCheckpoint({
      checkpointId: chk1.id,
      decision: 'continue',
      actor: TEST_HUMAN,
      note: 'Approved for phase 2.',
    })
    expect(settled1.campaign.status).toBe('active')
    expect(settled1.checkpoint.status).toBe('decided')
    expect(settled1.checkpoint.resumedCount).toBe(1)
    expect(settled1.checkpoint.consumedAt).toBeDefined()
    expect(resumed).toHaveLength(1)

    // Double-approve MUST fail with RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED and NEVER resume twice!
    await rejectedWith(
      rl.decideCheckpoint({ checkpointId: chk1.id, decision: 'continue', actor: TEST_HUMAN }),
      'RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED',
    )
    expect(resumed).toHaveLength(1)

    // 2. redirect + concurrent double-approve race: exactly one succeeds, one fails!
    const chk2 = await rl.createCheckpoint({
      campaignId,
      title: 'Mid-campaign framing check',
      summary: 'Should we redirect to distillation?',
      recipients: ['human-pi'],
      from: TEST_AGENT_REF,
    })
    await rejectedWith(
      rl.decideCheckpoint({ checkpointId: chk2.id, decision: 'redirect', actor: TEST_HUMAN }),
      'RESEARCH_LOOP_INPUT_INVALID',
    )

    const [r1, r2] = await Promise.allSettled([
      rl.decideCheckpoint({
        checkpointId: chk2.id,
        decision: 'redirect',
        actor: TEST_HUMAN,
        redirectQuestion: 'Does sparse distillation preserve calibration?',
        note: 'Focus on calibration.',
      }),
      rl.decideCheckpoint({
        checkpointId: chk2.id,
        decision: 'redirect',
        actor: TEST_HUMAN,
        redirectQuestion: 'Duplicate concurrent approval',
      }),
    ])
    const fulfilled = [r1, r2].filter(r => r.status === 'fulfilled')
    const rejected = [r1, r2].filter(r => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ResearchLoopError)
    expect(((rejected[0] as PromiseRejectedResult).reason as ResearchLoopError).code).toBe('RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED')
    expect(resumed).toHaveLength(2)
    expect(rl.getCampaign(campaignId)?.campaign.question).toBe('Does sparse distillation preserve calibration?')

    // 3. stop decision stops the campaign cleanly.
    const chk3 = await rl.createCheckpoint({
      campaignId,
      title: 'Final go/no-go',
      summary: 'Stop or continue?',
      recipients: ['human-pi'],
      from: TEST_AGENT_REF,
    })
    const stopped = await rl.decideCheckpoint({
      checkpointId: chk3.id,
      decision: 'stop',
      actor: TEST_HUMAN,
      note: 'Sufficient evidence collected.',
    })
    expect(stopped.campaign.status).toBe('stopped')
    expect(resumed).toHaveLength(3)
    unsub()
  })
})

describe('campaign model tool, autonomy publish classification, config validation, and disposal', () => {
  it('registers campaign tool with status/transition/checkpoint/package, attests effects, and classifies package as publish', async () => {
    const booted = await bootResearchLoop({
      withAgentLoop: true,
      ports: {
        literatureProbe: {
          runProbe: async req => ({
            summary: `Probe result for ${req.query}`,
            claimIds: [],
            sources: ['https://example.org/src'],
            asOf: req.asOf,
          }),
        },
      },
    })
    fixtures.push(booted)
    const { ctx, researchLoop, agent } = booted

    // Mount a lightweight autonomy classifier spy to verify `package` is classified as `'publish'`.
    const registeredClassifiers: ToolClassifier[] = []
    ctx.provide('autonomy', {
      registerClassifier(classifier: ToolClassifier) {
        registeredClassifiers.push(classifier)
        return () => {
          const idx = registeredClassifiers.indexOf(classifier)
          if (idx >= 0) registeredClassifiers.splice(idx, 1)
        }
      },
    } as never)

    await Promise.resolve()
    expect(registeredClassifiers.length).toBe(1)

    const classify = (input: unknown): ActionClassification | undefined => {
      const call: ClassifierCall = {
        toolName: 'campaign',
        input,
        writeRoots: [],
        residentId: ResidentId('researcher-1'),
      }
      return registeredClassifiers[0]!(call)
    }
    expect(classify({ action: 'package', campaignId: 'camp-1' })).toEqual({ kind: 'class', actionClass: 'publish' })
    expect(classify({ action: 'status' })).toEqual({ kind: 'class', actionClass: 'read' })
    expect(classify({ action: 'transition', operator: 'pivot_framing' })).toEqual({ kind: 'class', actionClass: 'write-domain' })

    // Verify tool effect attestation on ctx.tools.
    const toolDef = ctx.tools.get('campaign', agent)
    expect(toolDef).toBeDefined()
    expect(ctx.tools.attestedEffect(toolDef!)).toMatchObject({
      plugin: '@moonweaveai/orsus-experimental-research-loop',
      effect: 'varies',
    })
    expect(ctx.tools.effectLease(toolDef!, { action: 'status' })?.effect).toBe('read')
    expect(ctx.tools.effectLease(toolDef!, { action: 'package' })?.effect).toBe('write')

    const created = await researchLoop.createCampaign({
      title: 'Tool-Driven Campaign',
      question: 'Can tool actions drive every operator?',
      asOf: '2024-05-01',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })
    const campaignId = created.campaign.id

    // status (list + detail)
    const listRes = await executeToolCall(ctx, agent!, 'campaign', { action: 'status' })
    expect(listRes.isError).toBe(false)
    if (!listRes.isError) {
      expect(typeof listRes.value === 'object' && listRes.value !== null && !Array.isArray(listRes.value)).toBe(true)
      if (typeof listRes.value === 'object' && listRes.value !== null && !Array.isArray(listRes.value)) {
        const campaigns = listRes.value['campaigns']
        expect(Array.isArray(campaigns)).toBe(true)
        if (Array.isArray(campaigns)) expect(campaigns).toHaveLength(1)
      }
    }

    const detailRes = await executeToolCall(ctx, agent!, 'campaign', { action: 'status', campaignId })
    expect(detailRes.isError).toBe(false)

    // transition: targeted_literature_probe
    const probeRes = await executeToolCall(ctx, agent!, 'campaign', {
      action: 'transition',
      campaignId,
      operator: 'targeted_literature_probe',
      nodeId: created.campaign.activeFrameNodeId,
      query: 'tool-driven probe',
    })
    expect(probeRes.isError).toBe(false)

    // checkpoint
    const chkRes = await executeToolCall(ctx, agent!, 'campaign', {
      action: 'checkpoint',
      campaignId,
      title: 'Ready for release?',
      summary: 'Confirm packaging.',
    })
    expect(chkRes.isError).toBe(false)

    // package
    const pkgRes = await executeToolCall(ctx, agent!, 'campaign', {
      action: 'package',
      campaignId,
      title: 'v1 Release',
      target: 'arXiv',
    })
    expect(pkgRes.isError).toBe(false)
    if (!pkgRes.isError) {
      const result = (pkgRes.value as { readonly result: { readonly cutoffDisclosure?: string } }).result
      expect(result.cutoffDisclosure).toContain('2024-05-01')
    }

    // Pure UI presentation checks.
    const statusView = presentCampaignCall({ action: 'status', campaignId })
    expect(statusView.card).toBe('generic')
    if (statusView.card === 'generic') expect(statusView.kind).toBe('search')
    expect(presentCampaignCall({ action: 'transition', operator: 'retract', campaignId }).title).toContain('retract')
    expect(presentCampaignCall({ action: 'checkpoint', title: 'Gate 1' }).title).toContain('Gate 1')
    expect(presentCampaignCall({ action: 'package', campaignId }).title).toContain('Package')
    expect(presentCampaignResult({ action: 'package' }, {
      isError: false,
      content: [],
      meta: { action: 'package', includedClaims: 3 },
    })?.title).toContain('3 verified claims')
    const titled = (action: 'status' | 'transition' | 'checkpoint', meta: Record<string, string | number>, operator?: string) =>
      presentCampaignResult({ action, ...operator === undefined ? {} : { operator } }, {
        isError: false, content: [], meta: { action, ...meta },
      })
    expect(titled('status', { nodeCount: 4 })).toMatchObject({ title: 'Campaign status (4 nodes)' })
    expect(titled('status', { campaignCount: 2 })).toMatchObject({ title: 'Listed 2 campaigns' })
    expect(titled('status', {})).toBeUndefined()
    expect(titled('transition', { operator: 'refine' })).toMatchObject({ title: 'Applied refine' })
    expect(titled('transition', {}, 'retract')).toMatchObject({ title: 'Applied retract' })
    expect(titled('transition', {})).toMatchObject({ title: 'Applied transition' })
    expect(titled('checkpoint', { checkpointStatus: 'approved' })).toMatchObject({ title: 'Checkpoint approved' })
    expect(titled('checkpoint', {})).toMatchObject({ title: 'Checkpoint updated' })
  })

  it('fails loud on invalid config before opening storage and cleans up cleanly on Cordis disposal', async () => {
    const ctx = new Context()
    const media = new MemoryStorageMedia()
    await mountMemoryStorageDomain(ctx, { media })

    // Unknown config key fails loud before opening the `campaign` storage domain.
    const bogusConfig = Object.assign({}, Config({}), { extraBogusKey: true })
    await rejectedWith(
      ctx.plugin(
        createResearchLoopPlugin({}),
        bogusConfig,
      ),
      'RESEARCH_LOOP_CONFIG_INVALID',
    )
    expect(ctx.get('researchLoop')).toBeUndefined()
    expect(ctx.storageDomain.get('campaign')).toBeUndefined()

    // Invalid archive URL prefix fails loud.
    await rejectedWith(
      ctx.plugin(
        createResearchLoopPlugin({}),
        Config({ archiveUrlPrefixes: ['ftp://invalid.archive/'] }),
      ),
      'RESEARCH_LOOP_CONFIG_INVALID',
    )

    // Duplicate prefixes fail loud.
    await rejectedWith(
      ctx.plugin(
        createResearchLoopPlugin({}),
        Config({ scholarToolPrefixes: ['scholar', 'SCHOLAR'] }),
      ),
      'RESEARCH_LOOP_CONFIG_INVALID',
    )

    // Mount cleanly, capture service reference, dispose fiber, and verify teardown + post-disposal refusal.
    const fiber = await ctx.plugin(createResearchLoopPlugin({}), Config({ maxNodesPerCampaign: 20 }))
    const service = ctx.researchLoop
    expect(service).toBeDefined()
    expect(ctx.storageDomain.get('campaign')).toBeDefined()

    await fiber.dispose()
    expect(ctx.get('researchLoop')).toBeUndefined()
    expect(ctx.storageDomain.get('campaign')).toBeUndefined()

    await rejectedWith(
      service.createCampaign({
        title: 'After Dispose',
        question: 'Should fail closed',
        createdBy: TEST_ACTOR,
        session: TEST_SESSION,
      }),
      'RESEARCH_LOOP_CLOSED',
    )

    await ctx.fiber.dispose()
  })
})
