import { afterEach, expect, it, vi } from 'vitest'
import {
  Config as InboxConfig, InboxDecisionForbidden, createHumanInboxPlugin,
} from '@moonweaveai/dsh-experimental-human-inbox'
import { Config as OrgConfig, createOrgPlugin } from '@moonweaveai/dsh-experimental-org'
import ProjectGraph from '@moonweaveai/dsh-project-graph'
import SpaceRegistry from '@moonweaveai/dsh-space'
import { ReplanConfig, ReplanNotPermitted, createReplanPlugin } from '../src/index.ts'
import releaseFeed from './fixtures/release-feed.json' with { type: 'json' }
import { START, boot, contexts, movableClock } from './harness.ts'
import { proposalFor, withAutonomy } from './proposals-harness.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const owner = { kind: 'human', principal: 'owner' } as const
const outsider = { kind: 'human', principal: 'outsider' } as const

interface ProposalLabel {
  readonly priority: 'high' | 'normal'
  readonly draftMinutes: number
  readonly task: string
  readonly decision: 'approved' | 'rejected'
  readonly reason: string
}

interface ReplayLabel {
  readonly sourceId: string
  readonly itemId: string
  readonly day: number
  readonly hour: number
  readonly proposal?: ProposalLabel
}

// The fixed excerpts are recorded source content. The receipt clock, priorities, drafts, and human decisions are scripted.
const replay: readonly ReplayLabel[] = [
  {
    sourceId: 'deepseek', itemId: 'r1-release', day: 0, hour: 9,
    proposal: { priority: 'high', draftMinutes: 6, task: 'Assess the official R1 release',
      decision: 'approved', reason: 'The first-party release merits a dedicated evaluator.' },
  },
  { sourceId: 'deepseek-docs', itemId: 'r1-release', day: 0, hour: 11 },
  {
    sourceId: 'github', itemId: 'deepseek-r1', day: 1, hour: 10,
    proposal: { priority: 'high', draftMinutes: 17, task: 'Route the code review',
      decision: 'approved', reason: 'The canonical repository enables an actionable code review.' },
  },
  {
    sourceId: 'huggingface', itemId: 'deepseek-r1', day: 2, hour: 12,
    proposal: { priority: 'normal', draftMinutes: 2, task: 'Review the smaller checkpoints',
      decision: 'approved', reason: 'The published weights enable a focused compatibility check.' },
  },
  {
    sourceId: 'arxiv', itemId: '2501.12948', day: 3, hour: 14,
    proposal: { priority: 'high', draftMinutes: 42, task: 'Reassign benchmark replication',
      decision: 'rejected', reason: 'The paper supports investigation, but the replication owner already has the right assignment.' },
  },
  {
    sourceId: 'reddit', itemId: '1i5p549', day: 4, hour: 8,
    proposal: { priority: 'normal', draftMinutes: 4, task: 'Reassign launch follow-up',
      decision: 'rejected', reason: 'The community reaction offers no basis for an ownership change.' },
  },
  {
    sourceId: 'reddit', itemId: '1i5p9dk', day: 5, hour: 13,
    proposal: { priority: 'normal', draftMinutes: 130, task: 'Reassign the training-method review',
      decision: 'rejected', reason: 'The account repeats evidence already assigned for review.' },
  },
  { sourceId: 'reddit', itemId: '1i6aprf', day: 6, hour: 16 },
]

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

it('replays a fixed week of release signals through G5 proposal routing and labelled owner decisions', async () => {
  const start = START.getTime()
  const end = start + 7 * DAY
  const clock = movableClock(start)
  const { ctx, signals, reported } = await boot({ clock, residents: [withAutonomy('author', 1)] })
  ctx.provide('residentBindings', { boundResidentId: () => undefined })
  await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
  await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: owner.principal }))
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(ProjectGraph)
  await ctx.plugin(createReplanPlugin({ clock }), ReplanConfig({ ownerPrincipal: owner.principal }))
  const { humanInbox, org, projectGraph, replans, spaceRegistry } = ctx
  const circle = await org.createCircle({ name: 'Release watch', purpose: 'Evaluate public releases', domains: ['research'] })
  const space = await spaceRegistry.createSpace('Release research')
  const project = await spaceRegistry.applyProject({
    spaceId: space.id, actorId: owner.principal, requestId: 'create-release-watch', action: 'create',
    project: { title: 'Evaluate R1' },
  })
  const reviewer = await spaceRegistry.inviteMember(space.id, null, 'Reviewer', 'member', 'replay-secret')
  const descriptions = [{ id: 'release', kind: 'objective' as const, text: 'DeepSeek R1 open source reasoning release' }]
  const picked = new Map(releaseFeed.items.map(item => [`${item.sourceId}/${item.id}`, item]))
  const highPriorityMinutes: number[] = []

  for (const label of replay) {
    const key = `${label.sourceId}/${label.itemId}`
    const excerpt = picked.get(key)
    if (excerpt === undefined) throw new Error(`Missing or repeated release excerpt ${key}`)
    picked.delete(key)
    const receivedAt = start + label.day * DAY + label.hour * 60 * MINUTE
    clock.set(receivedAt)
    const { signal, story } = await signals.ingestFeed({ ...excerpt, summary: excerpt.summary.join(' ') }, { descriptions })
    if (signal === undefined) throw new Error(`Replay signal ${key} was not stored`)
    expect(signals.signal(signal.id)).toMatchObject({ receivedAt, trust: 'untrusted' })
    if (label.proposal === undefined) continue

    const draft = label.proposal
    const task = await spaceRegistry.createPage({
      spaceId: space.id, parentId: project.projectId, title: draft.task,
      kind: 'task', bodyKind: 'prose', mediaType: 'text/plain', actorId: owner.principal,
    })
    clock.set(receivedAt + draft.draftMinutes * MINUTE)
    const proposal = await replans.submit(proposalFor(signal.id, {
      circleId: circle.id,
      storyId: story.id,
      impact: { keyResults: [], projects: [project.projectId], scheduleDeltaDays: 0 },
      changes: [{ op: 'update', target: { kind: 'task', id: task.page.id },
        patch: { ownerPrincipalId: reviewer.principalId, expectedRevision: 1 } }],
      evidence: { signals: [signal.id], summary: excerpt.summary.join(' ') },
    }))
    expect(proposal).toMatchObject({ route: 'owner', routeReason: 'untrusted', state: 'proposed', latencyMs: draft.draftMinutes * MINUTE })
    const itemId = proposal.inboxItemId
    if (itemId === undefined) throw new Error(`The owner did not receive proposal ${proposal.id}`)

    clock.set(proposal.createdAt + MINUTE)
    expect(clock.now().getTime()).toBeLessThan(end)
    await expect(replans.apply(proposal.id, owner)).rejects.toBeInstanceOf(ReplanNotPermitted)
    await expect(humanInbox.decide(itemId, 'approved', outsider)).rejects.toBeInstanceOf(InboxDecisionForbidden)
    await humanInbox.decide(itemId, draft.decision, owner, draft.reason)
    expect(humanInbox.audit(itemId).at(-1)).toMatchObject({ actor: owner, action: draft.decision, note: draft.reason })

    const approved = draft.decision === 'approved'
    const saved = await vi.waitFor(() => {
      const stored = replans.proposal(proposal.id)
      expect(stored).toMatchObject({ decidedBy: owner, state: approved ? 'applied' : 'rejected' })
      return stored!
    })
    if (draft.priority === 'high') highPriorityMinutes.push((saved.createdAt - signal.receivedAt) / MINUTE)
    expect(projectGraph.taskRevision({ spaceId: space.id, projectId: project.projectId, actorId: owner.principal }, task.page.id))
      .toBe(approved ? 2 : 1)
    const storedTask = spaceRegistry.snapshot(space.id, owner.principal).taskMeta.find(row => row.pageId === task.page.id)
    if (approved) expect(storedTask).toMatchObject({ ownerPrincipalId: reviewer.principalId })
    else expect(storedTask?.ownerPrincipalId).not.toBe(reviewer.principalId)
  }

  clock.set(end)
  expect(picked.size).toBe(0)
  expect(replay.map(label => label.day)).toEqual([0, 0, 1, 2, 3, 4, 5, 6])
  const latencies = highPriorityMinutes.sort((left, right) => left - right)
  expect(latencies).toEqual([6, 17, 42])
  const p50Minutes = latencies[Math.floor((latencies.length - 1) / 2)]
  expect(p50Minutes).toBeLessThan(30)
  const metrics = replans.metrics()
  expect(metrics).toMatchObject({ submitted: 6, applied: 3, rejected: 3, expired: 0, failed: 0, latencySamples: 6 })
  // The denominator contains every submitted proposal, including any unresolved or failed submission.
  const acceptance = metrics.applied / metrics.submitted
  expect(acceptance).toBe(0.5)
  expect(acceptance).toBeGreaterThanOrEqual(0.4)
  // Recorded for the G5 stage report: scripted-output pipeline measurement, not a model-quality claim.
  process.stdout.write(`G5 replay: high-priority signal-to-proposal latencies (min)=${latencies.join(',')} p50=${p50Minutes} min; ` +
    `acceptance=${metrics.applied}/${metrics.submitted}=${(acceptance * 100).toFixed(0)}%\n`)
  expect(reported).toEqual([])
})
