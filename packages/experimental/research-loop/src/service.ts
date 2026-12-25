/**
 * Core `ctx.researchLoop` implementation: durable `campaign` state graph, serialized mutations,
 * research-loop operators (`pivot_framing`, `spawn_ablation_from_manuscript`, `targeted_literature_probe`, `retract`),
 * branch experiment suite execution with best-first selection, exactly-once checkpoints, session cutoff binding,
 * and release packaging.
 * @module @moonweaveai/orsus-experimental-research-loop/service
 */

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { CredentialProvider } from '@moonweaveai/orsus-credentials'
import type { DeepResearchService } from '@moonweaveai/orsus-experimental-deep-research'
import type { ClaimId, EvidenceService, RunId } from '@moonweaveai/orsus-experimental-evidence'
import type { HumanInboxService } from '@moonweaveai/orsus-experimental-human-inbox'
import type { RenderService } from '@moonweaveai/orsus-experimental-render'
import type { ScholarService } from '@moonweaveai/orsus-experimental-scholar'
import type { VerifierService } from '@moonweaveai/orsus-experimental-verify'
import type { FileSystem } from '@moonweaveai/orsus-fs'
import type { JobOutcome, JobRegistry } from '@moonweaveai/orsus-jobs'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { ResearchLoopSettings } from './config.ts'
import { injectCutoffMessage, requireIsoDay } from './cutoff.ts'
import { ResearchLoopError } from './errors.ts'
import {
  CampaignEdgeId,
  CampaignId,
  CampaignNodeId,
  CheckpointId,
  MANUSCRIPT_REVIEWER_ROLES,
  MANUSCRIPT_VENUE_IDS,
  fingerprintPath,
  type CampaignNodeKind,
  type CampaignNodeStatus,
  type ManuscriptReviewerRole,
  type ManuscriptVenueId,
  type PathFingerprint,
} from './ids.ts'
import {
  generateManuscriptMacros as buildManuscriptMacros,
  type GenerateManuscriptMacrosInput,
  type GenerateManuscriptMacrosResult,
  type ManuscriptFilePort,
} from './manuscript/macros.ts'
import {
  createFsManuscriptFilePort,
  createRenderVisualInspector,
  createSubprocessCompilerPort,
  executeManuscriptPolishLoop,
  type ManuscriptCompilerPort,
  type ManuscriptPageVisualJudgePort,
  type ManuscriptReviserPort,
  type ManuscriptVisualInspectorPort,
  type RunManuscriptPolishLoopInput,
  type RunManuscriptPolishLoopResult,
} from './manuscript/pipeline.ts'
import {
  REVIEWER_ROLE_SPECS,
  createSubagentReviewerPort,
  validateReviewerRoleSpec,
  type ManuscriptReviewerPort,
  type ManuscriptSubagentStarter,
  type ReviewerRoleSpec,
} from './manuscript/reviewers.ts'
import {
  VENUE_TEMPLATES,
  validateVenueTemplate,
  type VenueTemplateInput,
  type VenueTemplateRegistryView,
  type VenueTemplateSpec,
} from './manuscript/venues.ts'
import { noopSpaceMirror } from './mirror.ts'
import { createSubprocessArxivCompilerPort, sha256Hex } from './release/arxiv.ts'
import { DefaultReleasePackager } from './release/packager.ts'
import {
  createCredentialsUploadPort,
  executeReleaseUpload,
  type PublishApprovalVerifierPort,
  type ReleaseCredentialPort,
  type ReleaseUploaderPort,
  type UploadReleasePackageInput,
  type UploadReleasePackageResult,
} from './release/upload.ts'
import type { CampaignDomain } from './schema.ts'
import type {
  AddEdgeInput,
  AddNodeInput,
  BranchEnvironmentPort,
  CampaignEdgeFilter,
  CampaignEdgeRecord,
  CampaignNodeFilter,
  CampaignNodeRecord,
  CampaignRecord,
  CampaignSnapshot,
  CampaignSpaceMirrorRefs,
  CheckpointInboxPort,
  CheckpointRecord,
  CheckpointResumeEvent,
  CheckpointResumeListener,
  CreateCampaignInput,
  CreateCheckpointInput,
  DecideCheckpointInput,
  DecideCheckpointResult,
  ExperimentBranchEnvRecord,
  ExperimentRunnerPort,
  LiteratureProbePort,
  LiteratureProbeResult,
  NodeEvaluation,
  NodeEvaluatorPort,
  PackageCampaignInput,
  PackageCampaignResult,
  PivotFramingInput,
  PivotFramingResult,
  ProposedCandidate,
  ResearchLoopPorts,
  ResearchLoopService,
  RetractInput,
  RetractResult,
  RunExperimentSuiteInput,
  RunExperimentSuiteResult,
  SelectCandidateOptions,
  SpaceMirrorPort,
  SpawnAblationInput,
  SpawnAblationResult,
  TargetedLiteratureProbeInput,
  TargetedLiteratureProbeResult,
  UpdateNodeStatusOptions,
} from './types.ts'

/** Same-process dependencies of {@link ResearchLoopServiceImpl}. */
export interface ResearchLoopServiceOptions {
  /** Opened `campaign` storage domain. */
  readonly domain: CampaignDomain
  /** Validated deployment settings. */
  readonly settings: ResearchLoopSettings
  /** Clock for timestamps and expiries. */
  readonly clock: Clock
  /** Optional ports overriding Cordis-backed defaults. */
  readonly ports?: ResearchLoopPorts | undefined
  /** Lazy Cordis service lookups so optional services may mount in any order. */
  readonly services?: {
    readonly evidence?: (() => EvidenceService | undefined) | undefined
    readonly deepResearch?: (() => DeepResearchService | undefined) | undefined
    readonly scholar?: (() => ScholarService | undefined) | undefined
    readonly humanInbox?: (() => HumanInboxService | undefined) | undefined
    readonly jobs?: (() => JobRegistry | undefined) | undefined
    readonly verifiers?: (() => VerifierService | undefined) | undefined
    readonly render?: (() => RenderService | undefined) | undefined
    readonly fs?: (() => FileSystem | undefined) | undefined
    readonly subprocess?: (() => Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> | undefined) | undefined
    readonly subagents?: (() => ManuscriptSubagentStarter | undefined) | undefined
    readonly credentials?: (() => CredentialProvider | undefined) | undefined
  } | undefined
  /** Deterministic id minters for tests; defaults to prefixed UUIDs. */
  readonly idMinters?: {
    readonly campaign?: (() => CampaignId) | undefined
    readonly node?: (() => CampaignNodeId) | undefined
    readonly edge?: (() => CampaignEdgeId) | undefined
    readonly checkpoint?: (() => CheckpointId) | undefined
    readonly token?: (() => string) | undefined
  } | undefined
}

const DEFAULT_CANDIDATE_KINDS: readonly CampaignNodeKind[] = ['hypothesis', 'experiment']

declare module '@moonweaveai/orsus-jobs' {
  interface JobKindMap {
    /** Isolated branch experiment executed by `@moonweaveai/orsus-experimental-research-loop`. */
    'research-experiment': 'research-experiment'
  }
}

function defaultBranchEnvPort(): BranchEnvironmentPort {
  return {
    createBranch: request => Promise.resolve({
      mode: request.mode,
      ref: `${request.mode}:${request.campaignId}/${request.branchName}`,
      ...request.baseCwd === undefined ? {} : { cwd: request.baseCwd },
    }),
  }
}

function defaultEvaluatorPort(): NodeEvaluatorPort {
  return {
    scoreNode: (node) => {
      if (node.score !== undefined) {
        return Promise.resolve<NodeEvaluation>({ score: node.score, rationale: 'retained existing score' })
      }
      const metrics = node.metadata?.metrics
      if (typeof metrics === 'object' && metrics !== null && !Array.isArray(metrics)) {
        const numeric = Object.values(metrics).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        if (numeric.length > 0) {
          const avg = numeric.reduce((acc, value) => acc + value, 0) / numeric.length
          return Promise.resolve<NodeEvaluation>({ score: avg, rationale: 'mean of numeric experiment metrics' })
        }
      }
      const fallback = node.status === 'completed' ? 1 : node.status === 'planned' ? 0.5 : 0
      return Promise.resolve<NodeEvaluation>({ score: fallback, rationale: `status heuristic (${node.status})` })
    },
  }
}

function defaultLiteratureProbePort(
  getDeepResearch: () => DeepResearchService | undefined,
  getScholar: () => ScholarService | undefined,
): LiteratureProbePort {
  return {
    async runProbe(request): Promise<LiteratureProbeResult> {
      const deepResearch = getDeepResearch()
      if (deepResearch !== undefined) {
        const report = await deepResearch.run({
          query: request.query,
          createdBy: request.actor,
          session: request.session,
          seq: request.seq,
          cwd: request.cwd,
          ...request.asOf === undefined ? {} : { asOf: request.asOf },
          limits: { maxSourcesPerRun: request.maxSources, maxDepth: 1 },
          signal: request.signal,
        })
        return {
          summary: report.markdown,
          claimIds: report.claims.map(claim => claim.claimId),
          sources: report.sources.map(source => source.locator),
          ...report.asOf === undefined ? {} : { asOf: report.asOf },
        }
      }
      const scholar = getScholar()
      const firstSource = scholar?.sources[0]
      if (scholar !== undefined && firstSource !== undefined) {
        const res = await scholar.search({
          source: firstSource,
          query: request.query,
          limit: request.maxSources,
          ...request.asOf === undefined ? {} : { publishedBefore: request.asOf },
        }, request.signal)
        const lines = res.papers.map(paper => `- ${paper.title} (${paper.publishedAt ?? 'undated'}) [${paper.id}]`)
        return {
          summary: lines.length > 0 ? lines.join('\n') : `No scholarly hits for "${request.query}".`,
          claimIds: [],
          sources: res.papers.map(paper => paper.url ?? paper.doi ?? paper.id),
          ...request.asOf === undefined ? {} : { asOf: request.asOf },
        }
      }
      throw new ResearchLoopError(
        'targeted_literature_probe requires a mounted ctx.deepResearch, ctx.scholar, or injected literatureProbe port',
        'RESEARCH_LOOP_INVALID_TRANSITION',
      )
    },
  }
}

function defaultCheckpointInboxPort(
  getHumanInbox: () => HumanInboxService | undefined,
): CheckpointInboxPort {
  return {
    async postCheckpoint(checkpoint, from, section, expiresAt) {
      const inbox = getHumanInbox()
      if (inbox === undefined) {
        throw new ResearchLoopError('humanInbox is not mounted', 'RESEARCH_LOOP_INVALID_TRANSITION', {
          checkpointId: checkpoint.id,
          campaignId: checkpoint.campaignId,
        })
      }
      const posted = await inbox.post({
        kind: 'proposal',
        to: checkpoint.recipients,
        from,
        title: checkpoint.title,
        body: `${checkpoint.summary}\n\nDecisions: continue | redirect | stop\nContinuation: ${checkpoint.continuationToken}`,
        section,
        expiresAt,
        basis: {
          trigger: `campaign-checkpoint:${checkpoint.id}:${checkpoint.continuationToken}`,
        },
      })
      return posted.id
    },
  }
}

function assertNonEmpty(value: string, field: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new ResearchLoopError(`${field} must be non-empty`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  return trimmed
}

function createCombinedSignal(
  lifetime: AbortSignal,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController()
  const onAbort = (reason: unknown): void => {
    if (!controller.signal.aborted) controller.abort(reason)
  }
  if (lifetime.aborted) onAbort(lifetime.reason)
  if (callerSignal?.aborted) onAbort(callerSignal.reason)
  const onLifetime = (): void => { onAbort(lifetime.reason) }
  const onCaller = (): void => { onAbort(callerSignal?.reason) }
  lifetime.addEventListener('abort', onLifetime, { once: true })
  callerSignal?.addEventListener('abort', onCaller, { once: true })
  const timer = setTimeout(() => {
    onAbort(new ResearchLoopError(`operation timed out after ${timeoutMs}ms`, 'RESEARCH_LOOP_INVALID_TRANSITION'))
  }, timeoutMs)
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      lifetime.removeEventListener('abort', onLifetime)
      callerSignal?.removeEventListener('abort', onCaller)
    },
  }
}

function defaultPageVisualJudgePort(): ManuscriptPageVisualJudgePort {
  return {
    inspectPage(request) {
      if (request.look.fullWidth <= 0 || request.look.fullHeight <= 0) {
        return Promise.resolve([{
          page: request.page,
          kind: 'blank-page' as const,
          severity: 'error' as const,
          message: `rendered page ${request.page} has degenerate dimensions (${request.look.fullWidth}x${request.look.fullHeight})`,
        }])
      }
      return Promise.resolve([])
    },
  }
}

/** Implementation backing `ctx.researchLoop`. */
export class ResearchLoopServiceImpl implements ResearchLoopService {
  readonly settings: ResearchLoopSettings
  private readonly venues = new Map<string, VenueTemplateSpec>(
    MANUSCRIPT_VENUE_IDS.map(id => [id, VENUE_TEMPLATES[id]]),
  )
  private readonly reviewerRoles = new Map<string, ReviewerRoleSpec>(
    MANUSCRIPT_REVIEWER_ROLES.map(role => [role, REVIEWER_ROLE_SPECS[role]]),
  )
  private readonly domain: CampaignDomain
  private readonly clock: Clock
  private readonly spaceMirror: SpaceMirrorPort
  private readonly branchEnv: BranchEnvironmentPort
  private readonly experimentRunner: ExperimentRunnerPort | undefined
  private readonly evaluator: NodeEvaluatorPort
  private readonly literatureProbe: LiteratureProbePort
  private readonly checkpointInbox: CheckpointInboxPort
  private readonly releasePackager: ResearchLoopPorts['releasePackager']
  private readonly defaultReleasePackager: DefaultReleasePackager
  private readonly publishApprovalVerifier: PublishApprovalVerifierPort | undefined
  private readonly releaseCredentials: ReleaseCredentialPort
  private readonly releaseUploader: ReleaseUploaderPort | undefined
  private readonly manuscriptFiles: ManuscriptFilePort
  private readonly manuscriptCompiler: ManuscriptCompilerPort
  private readonly manuscriptVisualInspector: ManuscriptVisualInspectorPort
  private readonly manuscriptReviewer: ManuscriptReviewerPort
  private readonly manuscriptReviser: ManuscriptReviserPort | undefined
  private readonly getEvidence: () => EvidenceService | undefined
  private readonly getHumanInbox: () => HumanInboxService | undefined
  private readonly getJobs: () => JobRegistry | undefined
  private readonly getVerifiers: () => VerifierService | undefined
  private readonly newCampaignId: () => CampaignId
  private readonly newNodeId: () => CampaignNodeId
  private readonly newEdgeId: () => CampaignEdgeId
  private readonly newCheckpointId: () => CheckpointId
  private readonly newToken: () => string

  private readonly sessionCampaigns = new Map<SessionId, CampaignId>()
  private readonly checkpointListeners = new Set<CheckpointResumeListener>()
  private readonly lifetime = new AbortController()
  private readonly inFlight = new Set<Promise<unknown>>()
  private mutationQueue: Promise<unknown> = Promise.resolve()
  private disposed = false

  /**
   * @param options - storage domain, validated settings, clock, optional ports, and Cordis lookups.
   */
  constructor(options: ResearchLoopServiceOptions) {
    this.domain = options.domain
    this.settings = options.settings
    for (const customVenue of options.settings.venues) {
      this.venues.set(customVenue.id, customVenue)
    }
    this.clock = options.clock
    this.getEvidence = options.services?.evidence ?? (() => undefined)
    this.getHumanInbox = options.services?.humanInbox ?? (() => undefined)
    this.getJobs = options.services?.jobs ?? (() => undefined)
    this.getVerifiers = options.services?.verifiers ?? (() => undefined)
    const getDeepResearch = options.services?.deepResearch ?? (() => undefined)
    const getScholar = options.services?.scholar ?? (() => undefined)
    const getRender = options.services?.render ?? (() => undefined)
    const getFs = options.services?.fs ?? (() => undefined)
    const getSubprocess = options.services?.subprocess ?? (() => undefined)
    const getSubagents = options.services?.subagents ?? (() => undefined)
    const getCredentials = options.services?.credentials ?? (() => undefined)

    this.spaceMirror = options.ports?.spaceMirror ?? noopSpaceMirror
    this.branchEnv = options.ports?.branchEnv ?? defaultBranchEnvPort()
    this.experimentRunner = options.ports?.experimentRunner
    this.evaluator = options.ports?.evaluator ?? defaultEvaluatorPort()
    this.literatureProbe = options.ports?.literatureProbe ?? defaultLiteratureProbePort(getDeepResearch, getScholar)
    this.checkpointInbox = options.ports?.checkpointInbox ?? defaultCheckpointInboxPort(this.getHumanInbox)
    this.releasePackager = options.ports?.releasePackager
    this.defaultReleasePackager = new DefaultReleasePackager({
      settings: options.settings,
      clock: options.clock,
      getEvidence: this.getEvidence,
      arxivFlattener: options.ports?.arxivFlattener,
      arxivCleaner: options.ports?.arxivCleaner,
      arxivCompiler: options.ports?.arxivCompiler ?? createSubprocessArxivCompilerPort(getSubprocess),
    })
    this.publishApprovalVerifier = options.ports?.publishApprovalVerifier
    this.releaseCredentials = options.ports?.releaseCredentials ?? createCredentialsUploadPort(getCredentials)
    this.releaseUploader = options.ports?.releaseUploader

    this.manuscriptFiles = options.ports?.manuscriptFiles ?? createFsManuscriptFilePort(getFs)
    this.manuscriptCompiler = options.ports?.manuscriptCompiler ?? createSubprocessCompilerPort(getSubprocess, this.manuscriptFiles)
    this.manuscriptVisualInspector = options.ports?.manuscriptVisualInspector
      ?? createRenderVisualInspector(getRender, options.ports?.manuscriptPageVisualJudge ?? defaultPageVisualJudgePort())
    this.manuscriptReviewer = options.ports?.manuscriptReviewer
      ?? createSubagentReviewerPort(getSubagents, options.settings.reviewerSubagentProvider)
    this.manuscriptReviser = options.ports?.manuscriptReviser

    this.newCampaignId = options.idMinters?.campaign ?? (() => CampaignId(`camp-${randomUUID().slice(0, 8)}`))
    this.newNodeId = options.idMinters?.node ?? (() => CampaignNodeId(`node-${randomUUID().slice(0, 8)}`))
    this.newEdgeId = options.idMinters?.edge ?? (() => CampaignEdgeId(`edge-${randomUUID().slice(0, 8)}`))
    this.newCheckpointId = options.idMinters?.checkpoint ?? (() => CheckpointId(`chk-${randomUUID().slice(0, 8)}`))
    this.newToken = options.idMinters?.token ?? (() => randomUUID())
  }

  /** @inheritDoc */
  get venueTemplates(): VenueTemplateRegistryView {
    const view: Record<string, VenueTemplateSpec> = {}
    for (const [id, spec] of this.venues) {
      view[id] = spec
    }
    return view as VenueTemplateRegistryView
  }

  /** @inheritDoc */
  registerVenue(template: VenueTemplateInput): () => void {
    this.assertOpen()
    const validated = validateVenueTemplate(template, 'RESEARCH_LOOP_INPUT_INVALID')
    if (this.venues.has(validated.id)) {
      throw new ResearchLoopError(
        `manuscript venue "${validated.id}" is already registered`,
        'RESEARCH_LOOP_INPUT_INVALID',
      )
    }
    this.venues.set(validated.id, validated)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.venues.get(validated.id) === validated) {
        this.venues.delete(validated.id)
      }
    }
  }

  /** @inheritDoc */
  getVenue(venueId: ManuscriptVenueId): VenueTemplateSpec | undefined {
    return this.venues.get(venueId)
  }

  /** @inheritDoc */
  listVenues(): readonly VenueTemplateSpec[] {
    return [...this.venues.values()]
  }

  /** @inheritDoc */
  registerReviewerRole(roleDef: ReviewerRoleSpec): () => void {
    this.assertOpen()
    const validated = validateReviewerRoleSpec(roleDef, 'RESEARCH_LOOP_INPUT_INVALID')
    if (this.reviewerRoles.has(validated.role)) {
      throw new ResearchLoopError(
        `reviewer role "${validated.role}" is already registered`,
        'RESEARCH_LOOP_INPUT_INVALID',
      )
    }
    this.reviewerRoles.set(validated.role, validated)
    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      if (this.reviewerRoles.get(validated.role) === validated) {
        this.reviewerRoles.delete(validated.role)
      }
    }
  }

  /** @inheritDoc */
  getReviewerRole(role: ManuscriptReviewerRole): ReviewerRoleSpec | undefined {
    return this.reviewerRoles.get(role)
  }

  /** @inheritDoc */
  listReviewerRoles(): readonly ReviewerRoleSpec[] {
    return [...this.reviewerRoles.values()]
  }

  /**
   * Stop accepting new mutations, abort in-flight probes/experiments, clear bindings, and wait until active work settles.
   * @returns resolution once no operation is running.
   */
  async dispose(): Promise<void> {
    this.disposed = true
    this.lifetime.abort(new ResearchLoopError('research-loop service disposed', 'RESEARCH_LOOP_CLOSED'))
    this.sessionCampaigns.clear()
    this.checkpointListeners.clear()
    await Promise.allSettled([this.mutationQueue, ...this.inFlight])
  }

  private assertOpen(): void {
    if (this.disposed) {
      throw new ResearchLoopError('research-loop service is closed', 'RESEARCH_LOOP_CLOSED')
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new ResearchLoopError('research-loop service is closed', 'RESEARCH_LOOP_CLOSED'))
    }
    const run = this.mutationQueue.then(() => {
      this.assertOpen()
      return work()
    })
    this.mutationQueue = run.then(() => undefined, () => undefined)
    this.inFlight.add(run)
    const cleanup = (): void => { this.inFlight.delete(run) }
    void run.then(cleanup, cleanup)
    return run
  }

  private track<T>(work: Promise<T>): Promise<T> {
    this.inFlight.add(work)
    const cleanup = (): void => { this.inFlight.delete(work) }
    void work.then(cleanup, cleanup)
    return work
  }

  private nowMs(): number {
    return this.clock.now().getTime()
  }

  private campaignsTable() {
    return this.domain.table('campaigns')
  }

  private nodesTable() {
    return this.domain.table('campaign_nodes')
  }

  private edgesTable() {
    return this.domain.table('campaign_edges')
  }

  private requireCampaign(campaignId: CampaignId): CampaignRecord {
    const campaign = this.campaignsTable().get(campaignId)
    if (campaign === undefined) {
      throw new ResearchLoopError(`campaign "${campaignId}" does not exist`, 'RESEARCH_LOOP_CAMPAIGN_NOT_FOUND', { campaignId })
    }
    return campaign
  }

  private requireCampaignSnapshot(campaignId: CampaignId): CampaignSnapshot {
    const snapshot = this.getCampaign(campaignId)
    if (snapshot === undefined) {
      throw new ResearchLoopError(`campaign "${campaignId}" does not exist`, 'RESEARCH_LOOP_CAMPAIGN_NOT_FOUND', { campaignId })
    }
    return snapshot
  }

  private requireNode(nodeId: CampaignNodeId, expectedCampaignId?: CampaignId): CampaignNodeRecord {
    const node = this.nodesTable().get(nodeId)
    if (node === undefined) {
      throw new ResearchLoopError(`campaign node "${nodeId}" does not exist`, 'RESEARCH_LOOP_NODE_NOT_FOUND', { nodeId })
    }
    if (expectedCampaignId !== undefined && node.campaignId !== expectedCampaignId) {
      throw new ResearchLoopError(
        `node "${nodeId}" does not belong to campaign "${expectedCampaignId}"`,
        'RESEARCH_LOOP_NODE_NOT_FOUND',
        { campaignId: expectedCampaignId, nodeId },
      )
    }
    return node
  }

  private assertNodeCapacity(campaignId: CampaignId, additionalNodes: number): void {
    const current = this.listNodes(campaignId).length
    if (current + additionalNodes > this.settings.maxNodesPerCampaign) {
      throw new ResearchLoopError(
        `campaign "${campaignId}" would exceed maxNodesPerCampaign (${this.settings.maxNodesPerCampaign})`,
        'RESEARCH_LOOP_LIMIT_EXCEEDED',
        { campaignId },
      )
    }
  }

  private assertEdgeCapacity(campaignId: CampaignId, additionalEdges: number): void {
    const current = this.listEdges(campaignId).length
    if (current + additionalEdges > this.settings.maxEdgesPerCampaign) {
      throw new ResearchLoopError(
        `campaign "${campaignId}" would exceed maxEdgesPerCampaign (${this.settings.maxEdgesPerCampaign})`,
        'RESEARCH_LOOP_LIMIT_EXCEEDED',
        { campaignId },
      )
    }
  }

  private excludedPathSet(campaignId: CampaignId): Set<PathFingerprint> {
    const excluded = new Set<PathFingerprint>()
    for (const edge of this.listEdges(campaignId, { kind: 'excludes' })) {
      if (edge.excludedPathKey !== undefined) {
        excluded.add(edge.excludedPathKey)
      } else {
        const target = this.nodesTable().get(edge.toNodeId)
        if (target !== undefined) excluded.add(target.pathKey)
      }
    }
    return excluded
  }

  private async mirrorIfConfigured(campaignId: CampaignId): Promise<void> {
    const snapshot = this.getCampaign(campaignId)
    if (snapshot === undefined) return
    let refs: CampaignSpaceMirrorRefs | undefined
    try {
      refs = await this.spaceMirror.syncCampaign(snapshot)
    } catch (error) {
      // The campaign itself is stored; only its copy in the Space is behind, and the record says why.
      const reason = error instanceof Error ? error.message : String(error)
      refs = snapshot.campaign.spaceMirror === undefined ? undefined
        : { ...snapshot.campaign.spaceMirror, failures: [{ part: 'space', status: 'error', reason }] }
    }
    if (refs === undefined) return
    const current = this.campaignsTable().get(campaignId)
    if (current === undefined) return
    if (isDeepStrictEqual(current.spaceMirror, refs)) return
    await this.domain.transaction((tx) => {
      tx.table('campaigns').put(campaignId, { ...current, spaceMirror: refs })
    })
  }

  createCampaign(input: CreateCampaignInput): Promise<CampaignSnapshot> {
    return this.enqueue(async () => {
      const title = assertNonEmpty(input.title, 'title')
      const question = assertNonEmpty(input.question, 'question')
      const asOf = input.asOf === undefined ? undefined : requireIsoDay(input.asOf, 'asOf')
      const criteria = input.criteria?.map(item => assertNonEmpty(item, 'criteria[]'))
      const now = this.nowMs()
      const campaignId = this.newCampaignId()
      const frameNodeId = this.newNodeId()
      const pathKey = fingerprintPath(input.path ?? title)

      const frameNode: CampaignNodeRecord = {
        id: frameNodeId,
        campaignId,
        kind: 'frame',
        status: 'running',
        title: `Frame: ${title}`,
        summary: question,
        pathKey,
        claimIds: [],
        ...asOf === undefined ? {} : { asOf },
        ...criteria === undefined ? {} : { metadata: { criteria: [...criteria] } },
        createdAt: now,
        updatedAt: now,
      }

      const initialMirror = input.spaceId === undefined ? undefined : {
        spaceId: assertNonEmpty(input.spaceId, 'spaceId'),
        ...input.spaceActor === undefined ? {} : { actor: input.spaceActor },
        projectId: `pending:project:${campaignId}`,
        worldModelDocId: `pending:world-model:${campaignId}`,
        nodesDbDocId: `pending:nodes-db:${campaignId}`,
        edgesDbDocId: `pending:edges-db:${campaignId}`,
      }

      const campaign: CampaignRecord = {
        id: campaignId,
        title,
        question,
        status: 'active',
        activeFrameNodeId: frameNodeId,
        ...asOf === undefined ? {} : { asOf },
        ...criteria === undefined ? {} : { criteria },
        ...input.budget === undefined ? {} : { budget: input.budget },
        ...initialMirror === undefined ? {} : { spaceMirror: initialMirror },
        createdBy: input.createdBy,
        session: input.session,
        createdAt: now,
        updatedAt: now,
      }

      await this.domain.transaction((tx) => {
        tx.table('campaigns').put(campaignId, campaign)
        tx.table('campaign_nodes').put(frameNodeId, frameNode)
      })
      await this.mirrorIfConfigured(campaignId)
      return this.requireCampaignSnapshot(campaignId)
    })
  }

  getCampaign(campaignId: CampaignId): CampaignSnapshot | undefined {
    const campaign = this.campaignsTable().get(campaignId)
    if (campaign === undefined) return undefined
    return {
      campaign,
      nodes: this.listNodes(campaignId),
      edges: this.listEdges(campaignId),
    }
  }

  listCampaigns(): readonly CampaignRecord[] {
    return [...this.campaignsTable().entries()]
      .map(([, campaign]) => campaign)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  getNode(nodeId: CampaignNodeId): CampaignNodeRecord | undefined {
    return this.nodesTable().get(nodeId)
  }

  listNodes(campaignId: CampaignId, filter?: CampaignNodeFilter): readonly CampaignNodeRecord[] {
    return [...this.nodesTable().entries()]
      .map(([, node]) => node)
      .filter(node => node.campaignId === campaignId
        && (filter?.kind === undefined || node.kind === filter.kind)
        && (filter?.status === undefined || node.status === filter.status))
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  listEdges(campaignId: CampaignId, filter?: CampaignEdgeFilter): readonly CampaignEdgeRecord[] {
    return [...this.edgesTable().entries()]
      .map(([, edge]) => edge)
      .filter(edge => edge.campaignId === campaignId
        && (filter?.kind === undefined || edge.kind === filter.kind)
        && (filter?.fromNodeId === undefined || edge.fromNodeId === filter.fromNodeId)
        && (filter?.toNodeId === undefined || edge.toNodeId === filter.toNodeId))
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  addNode(input: AddNodeInput): Promise<CampaignNodeRecord> {
    return this.enqueue(async () => {
      const campaign = this.requireCampaign(input.campaignId)
      const title = assertNonEmpty(input.title, 'title')
      const pathKey = fingerprintPath(input.path ?? title)
      const asOf = input.asOf === undefined ? undefined : requireIsoDay(input.asOf, 'asOf')
      if ((input.kind === 'hypothesis' || input.kind === 'experiment') && this.excludedPathSet(campaign.id).has(pathKey)) {
        throw new ResearchLoopError(
          `path "${pathKey}" is excluded by a prior framing pivot and cannot be proposed again`,
          'RESEARCH_LOOP_EXCLUDED_PATH',
          { campaignId: campaign.id, pathKey },
        )
      }
      const parents = input.parentNodeIds ?? []
      for (const parentId of parents) {
        this.requireNode(parentId, campaign.id)
      }
      this.assertNodeCapacity(campaign.id, 1)
      this.assertEdgeCapacity(campaign.id, parents.length)

      const now = this.nowMs()
      const nodeId = this.newNodeId()
      const node: CampaignNodeRecord = {
        id: nodeId,
        campaignId: campaign.id,
        kind: input.kind,
        status: input.status ?? 'planned',
        title,
        summary: input.summary ?? '',
        pathKey,
        ...input.experimentRole === undefined ? {} : { experimentRole: input.experimentRole },
        ...input.score === undefined ? {} : { score: input.score },
        ...input.runId === undefined ? {} : { runId: input.runId },
        claimIds: [...(input.claimIds ?? [])],
        ...asOf === undefined ? {} : { asOf },
        ...input.metadata === undefined ? {} : { metadata: { ...input.metadata } },
        createdAt: now,
        updatedAt: now,
      }
      const edges: CampaignEdgeRecord[] = parents.map(parentId => ({
        id: this.newEdgeId(),
        campaignId: campaign.id,
        fromNodeId: nodeId,
        toNodeId: parentId,
        kind: 'derived-from',
        createdAt: now,
      }))

      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(nodeId, node)
        for (const edge of edges) tx.table('campaign_edges').put(edge.id, edge)
        tx.table('campaigns').put(campaign.id, { ...campaign, updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)
      return node
    })
  }

  addEdge(input: AddEdgeInput): Promise<CampaignEdgeRecord> {
    return this.enqueue(async () => {
      const campaign = this.requireCampaign(input.campaignId)
      const from = this.requireNode(input.fromNodeId, campaign.id)
      const to = this.requireNode(input.toNodeId, campaign.id)
      if (from.id === to.id) {
        throw new ResearchLoopError('self-loop edges are not allowed', 'RESEARCH_LOOP_INPUT_INVALID', {
          campaignId: campaign.id,
          nodeId: from.id,
        })
      }
      this.assertEdgeCapacity(campaign.id, 1)
      const now = this.nowMs()
      const excludedPathKey = input.kind === 'excludes'
        ? fingerprintPath(input.excludedPath ?? to.pathKey)
        : undefined
      const edge: CampaignEdgeRecord = {
        id: this.newEdgeId(),
        campaignId: campaign.id,
        fromNodeId: from.id,
        toNodeId: to.id,
        kind: input.kind,
        ...input.reason === undefined ? {} : { reason: assertNonEmpty(input.reason, 'reason') },
        ...excludedPathKey === undefined ? {} : { excludedPathKey },
        createdAt: now,
      }
      await this.domain.transaction((tx) => {
        tx.table('campaign_edges').put(edge.id, edge)
        tx.table('campaigns').put(campaign.id, { ...campaign, updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)
      return edge
    })
  }

  updateNodeStatus(
    nodeId: CampaignNodeId,
    status: CampaignNodeStatus,
    options: UpdateNodeStatusOptions = {},
  ): Promise<CampaignNodeRecord> {
    return this.enqueue(async () => {
      const existing = this.requireNode(nodeId)
      const campaign = this.requireCampaign(existing.campaignId)
      const now = this.nowMs()
      const mergedClaims = options.claimIds === undefined
        ? existing.claimIds
        : [...new Set([...existing.claimIds, ...options.claimIds])]
      const mergedMeta = options.metadata === undefined
        ? existing.metadata
        : { ...(existing.metadata ?? {}), ...options.metadata }
      const updated: CampaignNodeRecord = {
        ...existing,
        status,
        summary: options.summary ?? existing.summary,
        ...options.failureReason === undefined ? {} : { failureReason: assertNonEmpty(options.failureReason, 'failureReason') },
        ...options.score === undefined ? {} : { score: options.score },
        ...options.runId === undefined ? {} : { runId: options.runId },
        claimIds: mergedClaims,
        ...mergedMeta === undefined ? {} : { metadata: mergedMeta },
        updatedAt: now,
      }
      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(nodeId, updated)
        tx.table('campaigns').put(campaign.id, { ...campaign, updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)
      return updated
    })
  }

  pivotFraming(input: PivotFramingInput): Promise<PivotFramingResult> {
    return this.enqueue(async () => {
      const campaign = this.requireCampaign(input.campaignId)
      const falsified = this.requireNode(input.falsifiedNodeId, campaign.id)
      const newQuestion = assertNonEmpty(input.newQuestion, 'newQuestion')
      const reason = assertNonEmpty(input.reason, 'reason')
      const previousFrame = this.requireNode(campaign.activeFrameNodeId, campaign.id)
      const nextAsOf = input.asOf === undefined
        ? (previousFrame.asOf ?? campaign.asOf)
        : requireIsoDay(input.asOf, 'asOf')
      const nextCriteria = input.criteria?.map(item => assertNonEmpty(item, 'criteria[]')) ?? campaign.criteria

      const excludedPathsSet = new Set<PathFingerprint>([falsified.pathKey])
      for (const extra of input.additionalExcludedPaths ?? []) {
        excludedPathsSet.add(fingerprintPath(assertNonEmpty(extra, 'additionalExcludedPaths[]')))
      }
      const excludedPathKeys = [...excludedPathsSet]

      this.assertNodeCapacity(campaign.id, 1)
      this.assertEdgeCapacity(campaign.id, 1 + excludedPathKeys.length)

      const now = this.nowMs()
      const newFrameId = this.newNodeId()
      const frameNode: CampaignNodeRecord = {
        id: newFrameId,
        campaignId: campaign.id,
        kind: 'frame',
        status: 'running',
        title: input.newFrameTitle === undefined ? `Revised Frame: ${campaign.title}` : assertNonEmpty(input.newFrameTitle, 'newFrameTitle'),
        summary: newQuestion,
        pathKey: fingerprintPath(newQuestion),
        claimIds: [],
        ...nextAsOf === undefined ? {} : { asOf: nextAsOf },
        metadata: {
          pivotReason: reason,
          ...nextCriteria === undefined ? {} : { criteria: [...nextCriteria] },
        },
        createdAt: now,
        updatedAt: now,
      }

      const negativeResultNode: CampaignNodeRecord = {
        ...falsified,
        kind: 'negative-result',
        status: 'falsified',
        failureReason: reason,
        updatedAt: now,
      }

      const retiredFrame: CampaignNodeRecord = {
        ...previousFrame,
        status: previousFrame.status === 'running' ? 'completed' : previousFrame.status,
        updatedAt: now,
      }

      const supersedesEdge: CampaignEdgeRecord = {
        id: this.newEdgeId(),
        campaignId: campaign.id,
        fromNodeId: newFrameId,
        toNodeId: previousFrame.id,
        kind: 'supersedes',
        reason,
        createdAt: now,
      }

      const excludesEdges: CampaignEdgeRecord[] = excludedPathKeys.map(pathKey => ({
        id: this.newEdgeId(),
        campaignId: campaign.id,
        fromNodeId: newFrameId,
        toNodeId: negativeResultNode.id,
        kind: 'excludes',
        reason,
        excludedPathKey: pathKey,
        createdAt: now,
      }))

      const updatedCampaign: CampaignRecord = {
        ...campaign,
        question: newQuestion,
        activeFrameNodeId: newFrameId,
        ...nextAsOf === undefined ? {} : { asOf: nextAsOf },
        ...nextCriteria === undefined ? {} : { criteria: nextCriteria },
        updatedAt: now,
      }

      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(retiredFrame.id, retiredFrame)
        tx.table('campaign_nodes').put(negativeResultNode.id, negativeResultNode)
        tx.table('campaign_nodes').put(newFrameId, frameNode)
        tx.table('campaign_edges').put(supersedesEdge.id, supersedesEdge)
        for (const edge of excludesEdges) tx.table('campaign_edges').put(edge.id, edge)
        tx.table('campaigns').put(campaign.id, updatedCampaign)
      })
      await this.mirrorIfConfigured(campaign.id)

      return {
        frameNode,
        negativeResultNode,
        supersedesEdge,
        excludesEdges,
        excludedPathKeys,
      }
    })
  }

  spawnAblationFromManuscript(input: SpawnAblationInput): Promise<SpawnAblationResult> {
    return this.enqueue(async () => {
      const campaign = this.requireCampaign(input.campaignId)
      const section = this.requireNode(input.sectionNodeId, campaign.id)
      if (section.kind !== 'manuscript-section') {
        throw new ResearchLoopError(
          `spawn_ablation_from_manuscript requires a manuscript-section node, received "${section.kind}"`,
          'RESEARCH_LOOP_INVALID_TRANSITION',
          { campaignId: campaign.id, nodeId: section.id },
        )
      }
      const reason = assertNonEmpty(input.reason, 'reason')
      const hasBaseline = input.experiments.some(exp => exp.role === 'baseline')
      const hasAblation = input.experiments.some(exp => exp.role === 'ablation')
      if (!hasBaseline || !hasAblation) {
        throw new ResearchLoopError(
          'spawn_ablation_from_manuscript requires at least one baseline and one ablation experiment',
          'RESEARCH_LOOP_EXPERIMENT_KINDS_MISSING',
          { campaignId: campaign.id, nodeId: section.id },
        )
      }
      const excluded = this.excludedPathSet(campaign.id)
      for (const exp of input.experiments) {
        const title = assertNonEmpty(exp.title, 'experiments[].title')
        const pathKey = fingerprintPath(exp.path ?? title)
        if (excluded.has(pathKey)) {
          throw new ResearchLoopError(
            `experiment path "${pathKey}" is excluded and cannot be spawned`,
            'RESEARCH_LOOP_EXCLUDED_PATH',
            { campaignId: campaign.id, pathKey },
          )
        }
      }

      this.assertNodeCapacity(campaign.id, input.experiments.length)
      this.assertEdgeCapacity(campaign.id, input.experiments.length * 2)

      const now = this.nowMs()
      const suspendedSection: CampaignNodeRecord = {
        ...section,
        status: 'suspended',
        metadata: {
          ...(section.metadata ?? {}),
          suspendedReason: reason,
        },
        updatedAt: now,
      }

      const experimentNodes: CampaignNodeRecord[] = []
      const edges: CampaignEdgeRecord[] = []

      for (const exp of input.experiments) {
        const title = assertNonEmpty(exp.title, 'experiments[].title')
        const expId = this.newNodeId()
        const pathKey = fingerprintPath(exp.path ?? title)
        const expMeta: Record<string, JsonValue> = {
          branchMode: exp.branchMode ?? 'worktree',
          ...exp.command === undefined ? {} : { command: exp.command },
          ...exp.params === undefined ? {} : { params: exp.params },
        }
        const expNode: CampaignNodeRecord = {
          id: expId,
          campaignId: campaign.id,
          kind: 'experiment',
          status: 'planned',
          title,
          summary: exp.summary ?? '',
          pathKey,
          experimentRole: exp.role,
          ...exp.initialScore === undefined ? {} : { score: exp.initialScore },
          claimIds: [],
          metadata: expMeta,
          createdAt: now,
          updatedAt: now,
        }
        experimentNodes.push(expNode)
        edges.push({
          id: this.newEdgeId(),
          campaignId: campaign.id,
          fromNodeId: expId,
          toNodeId: section.id,
          kind: 'blocks',
          reason,
          createdAt: now,
        })
        edges.push({
          id: this.newEdgeId(),
          campaignId: campaign.id,
          fromNodeId: expId,
          toNodeId: section.id,
          kind: 'derived-from',
          reason,
          createdAt: now,
        })
      }

      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(section.id, suspendedSection)
        for (const node of experimentNodes) tx.table('campaign_nodes').put(node.id, node)
        for (const edge of edges) tx.table('campaign_edges').put(edge.id, edge)
        tx.table('campaigns').put(campaign.id, { ...campaign, updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)

      return {
        sectionNode: suspendedSection,
        experimentNodes,
        edges,
      }
    })
  }

  private checkSectionResumeEligibility(section: CampaignNodeRecord): { readonly ok: boolean; readonly reason?: string } {
    if (section.kind !== 'manuscript-section') {
      return { ok: false, reason: `node "${section.id}" is not a manuscript-section` }
    }
    if (section.status !== 'suspended') {
      return { ok: false, reason: `manuscript-section "${section.id}" is "${section.status}", not "suspended"` }
    }
    const blockingEdges = this.listEdges(section.campaignId, { kind: 'blocks', toNodeId: section.id })
    const blockers = blockingEdges
      .map(edge => this.nodesTable().get(edge.fromNodeId))
      .filter((node): node is CampaignNodeRecord => node !== undefined && node.kind === 'experiment')
    if (blockers.length === 0) return { ok: true }

    const hasBaseline = blockers.some(node => node.experimentRole === 'baseline')
    const hasAblation = blockers.some(node => node.experimentRole === 'ablation')
    if (!hasBaseline || !hasAblation) {
      return { ok: false, reason: `blocking experiments for "${section.id}" must include both baseline and ablation` }
    }

    const evidence = this.getEvidence()
    for (const blocker of blockers) {
      if (blocker.status !== 'completed') {
        return { ok: false, reason: `blocking experiment "${blocker.id}" is "${blocker.status}", not "completed"` }
      }
      if (blocker.claimIds.length === 0) {
        return { ok: false, reason: `blocking experiment "${blocker.id}" has no verified evidence claims` }
      }
      if (evidence !== undefined) {
        for (const claimId of blocker.claimIds) {
          const claim = evidence.getClaim(claimId)
          if (claim === undefined || claim.status !== 'supported') {
            return {
              ok: false,
              reason: `blocking experiment "${blocker.id}" claim "${claimId}" is not verified as supported`,
            }
          }
        }
      }
    }
    return { ok: true }
  }

  resumeManuscriptSection(sectionNodeId: CampaignNodeId): Promise<CampaignNodeRecord> {
    return this.enqueue(async () => {
      const section = this.requireNode(sectionNodeId)
      const eligibility = this.checkSectionResumeEligibility(section)
      if (!eligibility.ok) {
        throw new ResearchLoopError(
          eligibility.reason ?? `manuscript-section "${sectionNodeId}" cannot resume yet`,
          'RESEARCH_LOOP_INVALID_TRANSITION',
          { campaignId: section.campaignId, nodeId: sectionNodeId },
        )
      }
      const campaign = this.requireCampaign(section.campaignId)
      const now = this.nowMs()
      const blockingClaims = this.listEdges(section.campaignId, { kind: 'blocks', toNodeId: section.id })
        .flatMap(edge => this.nodesTable().get(edge.fromNodeId)?.claimIds ?? [])
      const resumed: CampaignNodeRecord = {
        ...section,
        status: 'running',
        claimIds: [...new Set([...section.claimIds, ...blockingClaims])],
        metadata: {
          ...(section.metadata ?? {}),
          resumedAt: now,
        },
        updatedAt: now,
      }
      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(section.id, resumed)
        tx.table('campaigns').put(campaign.id, { ...campaign, updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)
      return resumed
    })
  }

  async targetedLiteratureProbe(input: TargetedLiteratureProbeInput): Promise<TargetedLiteratureProbeResult> {
    this.assertOpen()
    const query = assertNonEmpty(input.query, 'query')
    const maxSources = input.maxSources ?? this.settings.probeMaxSources
    if (!Number.isInteger(maxSources) || maxSources < 1 || maxSources > this.settings.probeMaxSources) {
      throw new ResearchLoopError(
        `maxSources must be an integer between 1 and ${this.settings.probeMaxSources}`,
        'RESEARCH_LOOP_INPUT_INVALID',
        { campaignId: input.campaignId },
      )
    }

    const { campaign, parent, surveyNode, edge } = await this.enqueue(async () => {
      const camp = this.requireCampaign(input.campaignId)
      const parentNode = this.requireNode(input.parentNodeId, camp.id)
      this.assertNodeCapacity(camp.id, 1)
      this.assertEdgeCapacity(camp.id, 1)
      const now = this.nowMs()
      const surveyId = this.newNodeId()
      const createdSurvey: CampaignNodeRecord = {
        id: surveyId,
        campaignId: camp.id,
        kind: 'survey',
        status: 'running',
        title: `Literature probe: ${query.slice(0, 60)}`,
        summary: query,
        pathKey: fingerprintPath(`survey-${query}`),
        claimIds: [],
        metadata: {
          query,
          parentNodeId: parentNode.id,
          ...camp.asOf === undefined ? {} : { asOf: camp.asOf },
        },
        createdAt: now,
        updatedAt: now,
      }
      const createdEdge: CampaignEdgeRecord = {
        id: this.newEdgeId(),
        campaignId: camp.id,
        fromNodeId: surveyId,
        toNodeId: parentNode.id,
        kind: 'derived-from',
        reason: `targeted literature probe: ${query}`,
        createdAt: now,
      }
      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(surveyId, createdSurvey)
        tx.table('campaign_edges').put(createdEdge.id, createdEdge)
        tx.table('campaigns').put(camp.id, { ...camp, updatedAt: now })
      })
      return { campaign: camp, parent: parentNode, surveyNode: createdSurvey, edge: createdEdge }
    })

    const combined = createCombinedSignal(this.lifetime.signal, this.settings.probeTimeoutMs, input.signal)
    let probe: LiteratureProbeResult
    try {
      probe = await this.track(this.literatureProbe.runProbe({
        query,
        asOf: campaign.asOf,
        maxSources,
        actor: input.actor,
        session: input.session,
        seq: input.seq,
        cwd: input.cwd,
        signal: combined.signal,
      }))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await this.enqueue(async () => {
        const currentSurvey = this.nodesTable().get(surveyNode.id)
        if (currentSurvey === undefined) return
        const now = this.nowMs()
        await this.domain.transaction((tx) => {
          tx.table('campaign_nodes').put(surveyNode.id, {
            ...currentSurvey,
            status: 'blocked',
            failureReason: reason,
            updatedAt: now,
          })
        })
      }).catch(() => {
        // Service may already be closed when unwinding an aborted probe.
      })
      throw error
    } finally {
      combined.cleanup()
    }

    return this.enqueue(async () => {
      const latestCampaign = this.requireCampaign(campaign.id)
      const latestSurvey = this.requireNode(surveyNode.id, campaign.id)
      const latestParent = this.requireNode(parent.id, campaign.id)
      const now = this.nowMs()
      const completedSurvey: CampaignNodeRecord = {
        ...latestSurvey,
        status: 'completed',
        summary: probe.summary,
        claimIds: [...new Set([...latestSurvey.claimIds, ...probe.claimIds])],
        metadata: {
          ...(latestSurvey.metadata ?? {}),
          sources: [...probe.sources],
          ...probe.asOf === undefined ? {} : { asOf: probe.asOf },
        },
        updatedAt: now,
      }
      const prevProbes = Array.isArray(latestParent.metadata?.literatureProbes)
        ? latestParent.metadata.literatureProbes
        : []
      const probeEntry: JsonValue = {
        surveyNodeId: completedSurvey.id,
        query,
        summary: probe.summary,
        claimIds: [...probe.claimIds],
        sources: [...probe.sources],
        ...probe.asOf === undefined ? {} : { asOf: probe.asOf },
      }
      const updatedParent: CampaignNodeRecord = {
        ...latestParent,
        claimIds: [...new Set([...latestParent.claimIds, ...probe.claimIds])],
        metadata: {
          ...(latestParent.metadata ?? {}),
          literatureProbes: [...prevProbes, probeEntry],
        },
        updatedAt: now,
      }
      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(completedSurvey.id, completedSurvey)
        tx.table('campaign_nodes').put(updatedParent.id, updatedParent)
        tx.table('campaigns').put(latestCampaign.id, { ...latestCampaign, updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)
      return {
        surveyNode: completedSurvey,
        parentNode: updatedParent,
        edge,
        probe,
      }
    })
  }

  retract(input: RetractInput): Promise<RetractResult> {
    return this.enqueue(async () => {
      const campaign = this.requireCampaign(input.campaignId)
      if (input.nodeId === undefined && input.runId === undefined) {
        throw new ResearchLoopError('retract requires nodeId, runId, or both', 'RESEARCH_LOOP_INPUT_INVALID', {
          campaignId: campaign.id,
        })
      }
      const reason = assertNonEmpty(input.reason, 'reason')
      const allNodes = this.listNodes(campaign.id)
      const allEdges = this.listEdges(campaign.id)

      const retractedNodes = new Map<CampaignNodeId, CampaignNodeRecord>()
      const runIdsToRetract = new Set<RunId>()
      if (input.runId !== undefined) runIdsToRetract.add(input.runId)

      if (input.nodeId !== undefined) {
        const target = this.requireNode(input.nodeId, campaign.id)
        retractedNodes.set(target.id, target)
        if (target.runId !== undefined) runIdsToRetract.add(target.runId)
      }
      for (const node of allNodes) {
        if (node.runId !== undefined && runIdsToRetract.has(node.runId)) {
          retractedNodes.set(node.id, node)
        }
      }

      const claimIdsToRetract = new Set<ClaimId>()
      for (const node of retractedNodes.values()) {
        for (const claimId of node.claimIds) claimIdsToRetract.add(claimId)
      }

      const evidence = this.getEvidence()
      if (evidence !== undefined && runIdsToRetract.size > 0) {
        for (const claim of evidence.listClaims()) {
          const links = evidence.linksOf(claim.id)
          const citesRetractedRun = links.some((link) => {
            const source = evidence.getSource(link.sourceId)
            return source !== undefined && source.kind === 'experiment-run' && runIdsToRetract.has(source.locator as RunId)
          })
          if (citesRetractedRun) claimIdsToRetract.add(claim.id)
        }
      }

      const retractedClaimIds: ClaimId[] = []
      if (evidence !== undefined) {
        for (const claimId of claimIdsToRetract) {
          const existing = evidence.getClaim(claimId)
          if (existing === undefined) continue
          if (existing.status !== 'retracted') {
            await evidence.setStatus(claimId, 'retracted', { actor: input.actor, note: reason })
          }
          retractedClaimIds.push(claimId)
        }
      } else {
        retractedClaimIds.push(...claimIdsToRetract)
      }

      // Downstream dependency edges:
      // - `child --derived-from--> parent` means `child` depends on `parent`
      // - `blocker --blocks--> blocked` means `blocked` depends on `blocker`
      const dependentsOf = new Map<CampaignNodeId, Set<CampaignNodeId>>()
      const addDependent = (upstream: CampaignNodeId, downstream: CampaignNodeId): void => {
        let set = dependentsOf.get(upstream)
        if (set === undefined) {
          set = new Set<CampaignNodeId>()
          dependentsOf.set(upstream, set)
        }
        set.add(downstream)
      }
      for (const edge of allEdges) {
        if (edge.kind === 'derived-from') {
          addDependent(edge.toNodeId, edge.fromNodeId)
        } else if (edge.kind === 'blocks') {
          addDependent(edge.fromNodeId, edge.toNodeId)
        }
      }

      const staleNodeIds = new Set<CampaignNodeId>()
      const queue: CampaignNodeId[] = [...retractedNodes.keys()]

      for (const node of allNodes) {
        if (retractedNodes.has(node.id)) continue
        if (node.status === 'retracted' || node.status === 'excluded' || node.kind === 'negative-result') continue
        if (node.claimIds.some(claimId => claimIdsToRetract.has(claimId))) {
          staleNodeIds.add(node.id)
          queue.push(node.id)
        }
      }

      let head = 0
      while (head < queue.length) {
        const currentId = queue[head++]
        if (currentId === undefined) continue
        const nextSet = dependentsOf.get(currentId)
        if (nextSet === undefined) continue
        for (const depId of nextSet) {
          if (retractedNodes.has(depId) || staleNodeIds.has(depId)) continue
          const depNode = this.nodesTable().get(depId)
          if (depNode === undefined) continue
          if (depNode.status === 'retracted' || depNode.status === 'excluded' || depNode.kind === 'negative-result') continue
          staleNodeIds.add(depId)
          queue.push(depId)
        }
      }

      const now = this.nowMs()
      const staleManuscriptSectionIds: CampaignNodeId[] = []
      await this.domain.transaction((tx) => {
        for (const node of retractedNodes.values()) {
          tx.table('campaign_nodes').put(node.id, {
            ...node,
            status: 'retracted',
            failureReason: reason,
            updatedAt: now,
          })
        }
        for (const staleId of staleNodeIds) {
          const node = this.nodesTable().get(staleId)
          if (node === undefined) continue
          if (node.kind === 'manuscript-section') staleManuscriptSectionIds.push(staleId)
          tx.table('campaign_nodes').put(staleId, {
            ...node,
            status: 'stale',
            metadata: {
              ...(node.metadata ?? {}),
              staleReason: reason,
              retractedClaims: [...retractedClaimIds],
            },
            updatedAt: now,
          })
        }
        tx.table('campaigns').put(campaign.id, { ...campaign, updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)

      return {
        retractedNodeIds: [...retractedNodes.keys()],
        retractedClaimIds,
        staleNodeIds: [...staleNodeIds],
        staleManuscriptSectionIds,
      }
    })
  }

  async runExperimentSuite(input: RunExperimentSuiteInput): Promise<RunExperimentSuiteResult> {
    this.assertOpen()
    if (this.experimentRunner === undefined) {
      throw new ResearchLoopError(
        'runExperimentSuite requires an ExperimentRunnerPort',
        'RESEARCH_LOOP_INVALID_TRANSITION',
        { campaignId: input.campaignId },
      )
    }
    if (input.nodeIds.length === 0) {
      throw new ResearchLoopError('runExperimentSuite requires at least one experiment node', 'RESEARCH_LOOP_INPUT_INVALID', {
        campaignId: input.campaignId,
      })
    }

    const { campaign, nodes } = await this.enqueue(async () => {
      const camp = this.requireCampaign(input.campaignId)
      const excluded = this.excludedPathSet(camp.id)
      const resolved: CampaignNodeRecord[] = []
      for (const nodeId of input.nodeIds) {
        const node = this.requireNode(nodeId, camp.id)
        if (node.kind !== 'experiment') {
          throw new ResearchLoopError(
            `runExperimentSuite node "${nodeId}" has kind "${node.kind}", expected "experiment"`,
            'RESEARCH_LOOP_INPUT_INVALID',
            { campaignId: camp.id, nodeId },
          )
        }
        if (excluded.has(node.pathKey)) {
          throw new ResearchLoopError(
            `experiment "${nodeId}" path "${node.pathKey}" is excluded and cannot run`,
            'RESEARCH_LOOP_EXCLUDED_PATH',
            { campaignId: camp.id, nodeId, pathKey: node.pathKey },
          )
        }
        resolved.push(node)
      }
      const hasBaseline = resolved.some(node => node.experimentRole === 'baseline')
      const hasAblation = resolved.some(node => node.experimentRole === 'ablation')
      if (!hasBaseline || !hasAblation) {
        throw new ResearchLoopError(
          'experiment suites require both baseline and ablation experiment kinds',
          'RESEARCH_LOOP_EXPERIMENT_KINDS_MISSING',
          { campaignId: camp.id },
        )
      }
      const now = this.nowMs()
      await this.domain.transaction((tx) => {
        for (const node of resolved) {
          tx.table('campaign_nodes').put(node.id, { ...node, status: 'running', updatedAt: now })
        }
        tx.table('campaigns').put(camp.id, { ...camp, updatedAt: now })
      })
      return { campaign: camp, nodes: resolved }
    })

    const runner = this.experimentRunner
    const updatedNodes: CampaignNodeRecord[] = []

    for (let offset = 0; offset < nodes.length; offset += this.settings.maxActiveExperiments) {
      const batch = nodes.slice(offset, offset + this.settings.maxActiveExperiments)
      const settled = await Promise.all(batch.map(async (node): Promise<CampaignNodeRecord> => {
        const branchMode = node.metadata?.branchMode === 'snapshot' ? 'snapshot' : 'worktree'
        const command = typeof node.metadata?.command === 'string' ? node.metadata.command : undefined
        const params = typeof node.metadata?.params === 'object' && node.metadata.params !== null && !Array.isArray(node.metadata.params)
          ? node.metadata.params
          : undefined
        const combined = createCombinedSignal(this.lifetime.signal, this.settings.experimentTimeoutMs, input.signal)
        let branch: ExperimentBranchEnvRecord | undefined
        try {
          branch = await this.track(this.branchEnv.createBranch({
            campaignId: campaign.id,
            nodeId: node.id,
            mode: branchMode,
            branchName: `${node.experimentRole ?? 'exp'}-${node.pathKey}`,
            baseCwd: input.baseCwd,
            signal: combined.signal,
          }))
          let finishJob: ((outcome: JobOutcome) => void) | undefined
          const jobCancel = new AbortController()
          const jobAbort = (): void => { jobCancel.abort() }
          combined.signal.addEventListener('abort', jobAbort, { once: true })
          try {
            const attached = this.attachJobIfMounted(branch, node, input.session, jobCancel)
            branch = attached.branch
            finishJob = attached.finish

            const outcome = await this.track(runner.runExperiment({
              campaign,
              node,
              branchEnv: branch,
              command,
              params,
              signal: jobCancel.signal,
            }))
            finishJob?.(outcome.passed
              ? { status: 'completed', detail: outcome.summary }
              : { status: 'failed', detail: outcome.failureReason ?? outcome.summary })

            let runId = outcome.runId
            const evidence = this.getEvidence()
            if (runId === undefined && outcome.runInput !== undefined && evidence !== undefined) {
              const recorded = await evidence.recordRun(outcome.runInput)
              runId = recorded.id
            }

            const candidateNode: CampaignNodeRecord = {
              ...node,
              status: outcome.passed ? 'completed' : 'blocked',
              summary: outcome.summary,
              branchEnv: branch,
              ...runId === undefined ? {} : { runId },
              claimIds: [...new Set([...node.claimIds, ...(outcome.claimIds ?? [])])],
              ...outcome.passed ? {} : { failureReason: outcome.failureReason ?? 'experiment failed' },
              ...outcome.score === undefined ? {} : { score: outcome.score },
              metadata: {
                ...(node.metadata ?? {}),
                ...outcome.metrics === undefined ? {} : { metrics: { ...outcome.metrics } },
              },
              updatedAt: this.nowMs(),
            }

            const snapshot = this.requireCampaignSnapshot(campaign.id)
            const evaluation = outcome.score === undefined
              ? await this.track(this.evaluator.scoreNode(candidateNode, snapshot))
              : { score: outcome.score, rationale: 'runner-provided score' }

            const finalNode: CampaignNodeRecord = {
              ...candidateNode,
              score: evaluation.score,
              metadata: {
                ...(candidateNode.metadata ?? {}),
                evaluationRationale: evaluation.rationale,
              },
            }

            await this.enqueue(async () => {
              const currentCamp = this.requireCampaign(campaign.id)
              const now = this.nowMs()
              await this.domain.transaction((tx) => {
                tx.table('campaign_nodes').put(finalNode.id, { ...finalNode, updatedAt: now })
                tx.table('campaigns').put(currentCamp.id, { ...currentCamp, updatedAt: now })
              })
            })
            return finalNode
          } catch (innerError) {
            finishJob?.({ status: 'failed', detail: innerError instanceof Error ? innerError.message : String(innerError) })
            throw innerError
          } finally {
            combined.signal.removeEventListener('abort', jobAbort)
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          const failedNode: CampaignNodeRecord = {
            ...node,
            status: 'blocked',
            failureReason: reason,
            ...branch === undefined ? {} : { branchEnv: branch },
            updatedAt: this.nowMs(),
          }
          await this.enqueue(async () => {
            const currentCamp = this.requireCampaign(campaign.id)
            await this.domain.transaction((tx) => {
              tx.table('campaign_nodes').put(failedNode.id, failedNode)
              tx.table('campaigns').put(currentCamp.id, { ...currentCamp, updatedAt: failedNode.updatedAt })
            })
          }).catch(() => {
            // Service may already be closed when unwinding an aborted experiment.
          })
          return failedNode
        } finally {
          combined.cleanup()
          if (branch !== undefined && this.branchEnv.cleanupBranch !== undefined) {
            await this.branchEnv.cleanupBranch(branch).catch(() => {
              // Best-effort branch cleanup after durable recording.
            })
          }
        }
      }))
      updatedNodes.push(...settled)
    }

    const candidateSectionIds = new Set<CampaignNodeId>()
    for (const exp of updatedNodes) {
      for (const edge of this.listEdges(campaign.id, { kind: 'blocks', fromNodeId: exp.id })) {
        const target = this.nodesTable().get(edge.toNodeId)
        if (target?.kind === 'manuscript-section' && target.status === 'suspended') {
          candidateSectionIds.add(target.id)
        }
      }
    }

    const resumedSectionIds: CampaignNodeId[] = []
    for (const sectionId of candidateSectionIds) {
      const section = this.nodesTable().get(sectionId)
      if (section !== undefined && this.checkSectionResumeEligibility(section).ok) {
        await this.resumeManuscriptSection(sectionId)
        resumedSectionIds.push(sectionId)
      }
    }
    await this.mirrorIfConfigured(campaign.id)

    return {
      experimentNodes: updatedNodes,
      resumedSectionIds,
    }
  }

  private attachJobIfMounted(
    branch: ExperimentBranchEnvRecord,
    node: CampaignNodeRecord,
    session: SessionId,
    cancelController: AbortController,
  ): { readonly branch: ExperimentBranchEnvRecord; readonly finish?: (outcome: JobOutcome) => void } {
    const jobs = this.getJobs()
    if (jobs === undefined || branch.jobId !== undefined) return { branch }
    let resolveDone: ((outcome: JobOutcome) => void) | undefined
    const done = new Promise<JobOutcome>((resolve) => {
      resolveDone = resolve
    })
    let settled = false
    const finish = (outcome: JobOutcome): void => {
      if (settled) return
      settled = true
      resolveDone?.(outcome)
    }
    try {
      const jobId = jobs.start({
        kind: 'research-experiment',
        owner: session,
        label: `Experiment ${node.title} (${node.experimentRole ?? 'experiment'})`,
        run: () => ({
          cancel: (reason?: string) => {
            if (!cancelController.signal.aborted) cancelController.abort(reason)
            finish({ status: 'killed', ...reason === undefined ? {} : { detail: reason } })
          },
          done,
        }),
      })
      return { branch: { ...branch, jobId }, finish }
    } catch {
      // No job controller attached for this session (e.g. headless unit run): continue without a registry job id.
      return { branch }
    }
  }

  async evaluateNode(nodeId: CampaignNodeId): Promise<CampaignNodeRecord> {
    this.assertOpen()
    const node = this.requireNode(nodeId)
    const snapshot = this.requireCampaignSnapshot(node.campaignId)
    const evaluation = await this.track(this.evaluator.scoreNode(node, snapshot))
    return this.updateNodeStatus(nodeId, node.status, {
      score: evaluation.score,
      metadata: { evaluationRationale: evaluation.rationale },
    })
  }

  excludedPaths(campaignId: CampaignId): readonly PathFingerprint[] {
    this.requireCampaign(campaignId)
    return [...this.excludedPathSet(campaignId)]
  }

  isPathExcluded(campaignId: CampaignId, path: string): boolean {
    this.requireCampaign(campaignId)
    return this.excludedPathSet(campaignId).has(fingerprintPath(path))
  }

  proposeCandidates(
    campaignId: CampaignId,
    candidates: readonly ProposedCandidate[],
  ): readonly ProposedCandidate[] {
    this.requireCampaign(campaignId)
    const excluded = this.excludedPathSet(campaignId)
    return candidates.filter(candidate => !excluded.has(fingerprintPath(candidate.path)))
  }

  selectNextCandidate(
    campaignId: CampaignId,
    options: SelectCandidateOptions = {},
  ): CampaignNodeRecord | undefined {
    this.requireCampaign(campaignId)
    const kinds = new Set<CampaignNodeKind>(options.kinds ?? DEFAULT_CANDIDATE_KINDS)
    const excluded = this.excludedPathSet(campaignId)
    const admissible = this.listNodes(campaignId, { status: 'planned' })
      .filter(node => kinds.has(node.kind) && !excluded.has(node.pathKey))
    if (admissible.length === 0) return undefined
    admissible.sort((a, b) => {
      const scoreDiff = (b.score ?? Number.NEGATIVE_INFINITY) - (a.score ?? Number.NEGATIVE_INFINITY)
      if (scoreDiff !== 0) return scoreDiff
      return a.createdAt - b.createdAt || a.id.localeCompare(b.id)
    })
    return admissible[0]
  }

  createCheckpoint(input: CreateCheckpointInput): Promise<CheckpointRecord> {
    return this.enqueue(async () => {
      const campaign = this.requireCampaign(input.campaignId)
      const title = assertNonEmpty(input.title, 'title')
      const summary = assertNonEmpty(input.summary, 'summary')
      const recipients = input.recipients !== undefined && input.recipients.length > 0
        ? [...input.recipients]
        : [...this.settings.defaultFallbackApprovers]
      if (input.parentNodeId !== undefined) {
        this.requireNode(input.parentNodeId, campaign.id)
      }
      this.assertNodeCapacity(campaign.id, 1)
      if (input.parentNodeId !== undefined) this.assertEdgeCapacity(campaign.id, 1)

      const now = this.nowMs()
      const checkpointId = this.newCheckpointId()
      const nodeId = this.newNodeId()
      const continuationToken = this.newToken()
      const draftCheckpoint: CheckpointRecord = {
        id: checkpointId,
        campaignId: campaign.id,
        nodeId,
        title,
        summary,
        status: 'open',
        recipients,
        continuationToken,
        createdAt: now,
        resumedCount: 0,
      }

      let inboxItemId = draftCheckpoint.inboxItemId
      if (recipients.length > 0) {
        const expiresAt = now + this.settings.checkpointTtlMinutes * 60_000
        try {
          inboxItemId = await this.checkpointInbox.postCheckpoint(
            draftCheckpoint,
            input.from,
            this.settings.checkpointInboxSection,
            expiresAt,
          )
        } catch (error) {
          // Only skip when using the default Cordis bridge and humanInbox is not mounted; custom port errors fail loud.
          if (!(error instanceof ResearchLoopError) || error.message !== 'humanInbox is not mounted') {
            throw error
          }
        }
      }

      const checkpoint: CheckpointRecord = {
        ...draftCheckpoint,
        ...inboxItemId === undefined ? {} : { inboxItemId },
      }

      const checkpointNode: CampaignNodeRecord = {
        id: nodeId,
        campaignId: campaign.id,
        kind: 'checkpoint',
        status: 'blocked',
        title,
        summary,
        pathKey: fingerprintPath(`checkpoint-${checkpointId}`),
        claimIds: [],
        checkpoint,
        createdAt: now,
        updatedAt: now,
      }

      const parentEdge: CampaignEdgeRecord | undefined = input.parentNodeId === undefined ? undefined : {
        id: this.newEdgeId(),
        campaignId: campaign.id,
        fromNodeId: nodeId,
        toNodeId: input.parentNodeId,
        kind: 'derived-from',
        reason: 'campaign checkpoint',
        createdAt: now,
      }

      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(nodeId, checkpointNode)
        if (parentEdge !== undefined) tx.table('campaign_edges').put(parentEdge.id, parentEdge)
        tx.table('campaigns').put(campaign.id, { ...campaign, status: 'paused', updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)
      return checkpoint
    })
  }

  getCheckpoint(checkpointId: CheckpointId): CheckpointRecord | undefined {
    for (const [, node] of this.nodesTable().entries()) {
      if (node.checkpoint?.id === checkpointId) return node.checkpoint
    }
    return undefined
  }

  async decideCheckpoint(input: DecideCheckpointInput): Promise<DecideCheckpointResult> {
    const settled = await this.enqueue(async () => {
      if (input.actor.kind !== 'human') {
        throw new ResearchLoopError('only a human principal may decide a campaign checkpoint', 'RESEARCH_LOOP_INPUT_INVALID', {
          checkpointId: input.checkpointId,
        })
      }
      let checkpointNode: CampaignNodeRecord | undefined
      for (const [, node] of this.nodesTable().entries()) {
        if (node.checkpoint?.id === input.checkpointId) {
          checkpointNode = node
          break
        }
      }
      if (checkpointNode === undefined || checkpointNode.checkpoint === undefined) {
        throw new ResearchLoopError(`checkpoint "${input.checkpointId}" does not exist`, 'RESEARCH_LOOP_CHECKPOINT_NOT_FOUND', {
          checkpointId: input.checkpointId,
        })
      }
      const currentCheckpoint = checkpointNode.checkpoint
      // Strictly enforce single-use continuation / exactly-once resume.
      if (currentCheckpoint.status !== 'open' || currentCheckpoint.consumedAt !== undefined || currentCheckpoint.resumedCount > 0) {
        throw new ResearchLoopError(
          `checkpoint "${input.checkpointId}" has already been settled and cannot be resumed again`,
          'RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED',
          { campaignId: currentCheckpoint.campaignId, checkpointId: input.checkpointId, nodeId: checkpointNode.id },
        )
      }
      if (input.decision === 'redirect' && (input.redirectQuestion === undefined || input.redirectQuestion.trim().length === 0)) {
        throw new ResearchLoopError('redirect checkpoint decision requires redirectQuestion', 'RESEARCH_LOOP_INPUT_INVALID', {
          campaignId: currentCheckpoint.campaignId,
          checkpointId: input.checkpointId,
        })
      }

      const campaign = this.requireCampaign(currentCheckpoint.campaignId)
      const now = this.nowMs()
      const decidedCheckpoint: CheckpointRecord = {
        ...currentCheckpoint,
        status: 'decided',
        decision: input.decision,
        decidedBy: input.actor,
        ...input.note === undefined ? {} : { decisionNote: input.note },
        consumedAt: now,
        resumedCount: 1,
      }

      const updatedCheckpointNode: CampaignNodeRecord = {
        ...checkpointNode,
        status: 'completed',
        checkpoint: decidedCheckpoint,
        updatedAt: now,
      }

      let redirectFrameNode: CampaignNodeRecord | undefined
      let supersedesEdge: CampaignEdgeRecord | undefined
      let nextCampaign: CampaignRecord = {
        ...campaign,
        status: input.decision === 'stop' ? 'stopped' : 'active',
        updatedAt: now,
      }

      if (input.decision === 'redirect' && input.redirectQuestion !== undefined) {
        this.assertNodeCapacity(campaign.id, 1)
        this.assertEdgeCapacity(campaign.id, 1)
        const revisedQuestion = assertNonEmpty(input.redirectQuestion, 'redirectQuestion')
        const revisedCriteria = input.redirectCriteria?.map(item => assertNonEmpty(item, 'redirectCriteria[]')) ?? campaign.criteria
        const previousFrame = this.requireNode(campaign.activeFrameNodeId, campaign.id)
        const frameId = this.newNodeId()
        redirectFrameNode = {
          id: frameId,
          campaignId: campaign.id,
          kind: 'frame',
          status: 'running',
          title: `Redirected Frame: ${campaign.title}`,
          summary: revisedQuestion,
          pathKey: fingerprintPath(revisedQuestion),
          claimIds: [],
          ...campaign.asOf === undefined ? {} : { asOf: campaign.asOf },
          metadata: {
            redirectCheckpointId: decidedCheckpoint.id,
            ...input.note === undefined ? {} : { note: input.note },
          },
          createdAt: now,
          updatedAt: now,
        }
        supersedesEdge = {
          id: this.newEdgeId(),
          campaignId: campaign.id,
          fromNodeId: frameId,
          toNodeId: previousFrame.id,
          kind: 'supersedes',
          reason: input.note ?? 'human checkpoint redirect',
          createdAt: now,
        }
        nextCampaign = {
          ...nextCampaign,
          question: revisedQuestion,
          activeFrameNodeId: frameId,
          ...revisedCriteria === undefined ? {} : { criteria: revisedCriteria },
        }
      }

      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(updatedCheckpointNode.id, updatedCheckpointNode)
        if (redirectFrameNode !== undefined) tx.table('campaign_nodes').put(redirectFrameNode.id, redirectFrameNode)
        if (supersedesEdge !== undefined) tx.table('campaign_edges').put(supersedesEdge.id, supersedesEdge)
        tx.table('campaigns').put(campaign.id, nextCampaign)
      })
      await this.mirrorIfConfigured(campaign.id)

      return {
        campaign: nextCampaign,
        checkpointNode: updatedCheckpointNode,
        checkpoint: decidedCheckpoint,
        ...redirectFrameNode === undefined ? {} : { redirectFrameNode },
      }
    })

    // Fire resume listeners strictly outside the transaction and strictly once (guaranteed by consumedAt check above).
    const event: CheckpointResumeEvent = {
      campaign: settled.campaign,
      checkpoint: settled.checkpoint,
      ...settled.redirectFrameNode === undefined ? {} : { redirectFrameNode: settled.redirectFrameNode },
    }
    for (const listener of [...this.checkpointListeners]) {
      await listener(event)
    }
    return settled
  }

  onCheckpointResume(listener: CheckpointResumeListener): () => void {
    this.checkpointListeners.add(listener)
    return () => {
      this.checkpointListeners.delete(listener)
    }
  }

  bindSession(sessionId: SessionId, campaignId: CampaignId): () => void {
    this.requireCampaign(campaignId)
    this.sessionCampaigns.set(sessionId, campaignId)
    return () => {
      if (this.sessionCampaigns.get(sessionId) === campaignId) {
        this.sessionCampaigns.delete(sessionId)
      }
    }
  }

  campaignForSession(sessionId: SessionId): CampaignRecord | undefined {
    const campaignId = this.sessionCampaigns.get(sessionId)
    return campaignId === undefined ? undefined : this.campaignsTable().get(campaignId)
  }

  activeCutoffForSession(sessionId: SessionId): string | undefined {
    const campaign = this.campaignForSession(sessionId)
    if (campaign === undefined) return undefined
    const activeFrame = this.nodesTable().get(campaign.activeFrameNodeId)
    return activeFrame?.asOf ?? campaign.asOf
  }

  injectCutoffContext(agent: Agent, campaignId: CampaignId): boolean {
    const campaign = this.requireCampaign(campaignId)
    const activeFrame = this.nodesTable().get(campaign.activeFrameNodeId)
    const asOf = activeFrame?.asOf ?? campaign.asOf
    if (asOf === undefined) return false
    injectCutoffMessage(agent, campaign, asOf)
    return true
  }

  packageCampaign(input: PackageCampaignInput): Promise<PackageCampaignResult> {
    return this.enqueue(async () => {
      const campaign = this.requireCampaign(input.campaignId)
      const snapshot = this.requireCampaignSnapshot(campaign.id)
      const evidence = this.getEvidence()

      const allClaimIds = new Set<ClaimId>()
      for (const node of snapshot.nodes) {
        if (node.status === 'retracted') continue
        for (const claimId of node.claimIds) allClaimIds.add(claimId)
      }

      const includedClaimIds: ClaimId[] = []
      const excludedRetractedClaimIds: ClaimId[] = []
      for (const claimId of allClaimIds) {
        const record = evidence?.getClaim(claimId)
        if (record?.status === 'retracted') {
          excludedRetractedClaimIds.push(claimId)
        } else {
          includedClaimIds.push(claimId)
        }
      }

      const activeFrame = this.nodesTable().get(campaign.activeFrameNodeId)
      const asOf = activeFrame?.asOf ?? campaign.asOf
      const cutoffDisclosure = asOf === undefined
        ? undefined
        : `Point-in-time cutoff frame.asOf=${asOf} was enforced on campaign tools; model training data may still contain facts after ${asOf}.`
      const packageTitle = input.title === undefined ? `Release: ${campaign.title}` : assertNonEmpty(input.title, 'title')

      const combined = createCombinedSignal(this.lifetime.signal, this.settings.packageTimeoutMs, input.signal)
      let summary: string
      let manifest: Readonly<Record<string, JsonValue>>
      let packageDigest: string
      let arxiv: PackageCampaignResult['arxiv']
      let repro: PackageCampaignResult['repro']
      let roCrate: PackageCampaignResult['roCrate']
      try {
        if (this.releasePackager !== undefined) {
          const custom = await this.releasePackager.buildPackage({
            snapshot,
            includedClaimIds,
            excludedRetractedClaimIds,
            title: packageTitle,
            target: input.target,
            cutoffDisclosure,
            arxiv: input.arxiv,
            repro: input.repro,
            license: input.license,
            signal: combined.signal,
          })
          summary = custom.summary
          manifest = custom.manifest
          packageDigest = typeof custom.manifest.packageDigest === 'string' && custom.manifest.packageDigest.length > 0
            ? custom.manifest.packageDigest
            : sha256Hex(JSON.stringify(custom.manifest))
        } else {
          const built = await this.defaultReleasePackager.buildReleaseBundle({
            snapshot,
            includedClaimIds,
            excludedRetractedClaimIds,
            title: packageTitle,
            target: input.target,
            cutoffDisclosure,
            arxiv: input.arxiv,
            repro: input.repro,
            license: input.license,
            signal: combined.signal,
          })
          summary = built.summary
          manifest = built.manifest
          packageDigest = built.packageDigest
          arxiv = built.arxiv
          repro = built.repro
          roCrate = built.roCrate
        }
      } finally {
        combined.cleanup()
      }

      this.assertNodeCapacity(campaign.id, 1)
      this.assertEdgeCapacity(campaign.id, 1)

      const now = this.nowMs()
      const packageNodeId = this.newNodeId()
      const packageNode: CampaignNodeRecord = {
        id: packageNodeId,
        campaignId: campaign.id,
        kind: 'release-package',
        status: 'completed',
        title: packageTitle,
        summary,
        pathKey: fingerprintPath(`release-${packageNodeId}`),
        claimIds: [...includedClaimIds],
        metadata: {
          packageDigest,
          manifest,
          requestedBy: `${input.actor.kind}:${input.actor.id}`,
          ...cutoffDisclosure === undefined ? {} : { cutoffDisclosure },
        },
        createdAt: now,
        updatedAt: now,
      }
      const edge: CampaignEdgeRecord = {
        id: this.newEdgeId(),
        campaignId: campaign.id,
        fromNodeId: packageNodeId,
        toNodeId: campaign.activeFrameNodeId,
        kind: 'derived-from',
        reason: 'release package',
        createdAt: now,
      }

      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(packageNodeId, packageNode)
        tx.table('campaign_edges').put(edge.id, edge)
        tx.table('campaigns').put(campaign.id, { ...campaign, status: 'completed', updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)

      return {
        packageNode,
        includedClaimIds,
        excludedRetractedClaimIds,
        ...cutoffDisclosure === undefined ? {} : { cutoffDisclosure },
        manifest,
        packageDigest,
        ...arxiv === undefined ? {} : { arxiv },
        ...repro === undefined ? {} : { repro },
        ...roCrate === undefined ? {} : { roCrate },
      }
    })
  }

  async uploadReleasePackage(input: UploadReleasePackageInput): Promise<UploadReleasePackageResult> {
    this.assertOpen()
    const campaign = this.requireCampaign(input.campaignId)
    const packageNode = this.requireNode(input.packageNodeId, campaign.id)
    if (packageNode.kind !== 'release-package') {
      throw new ResearchLoopError(
        `node "${packageNode.id}" has kind "${packageNode.kind}", expected "release-package"`,
        'RESEARCH_LOOP_INPUT_INVALID',
        { campaignId: campaign.id, nodeId: packageNode.id },
      )
    }
    const rawManifest = packageNode.metadata?.manifest
    const manifest: Readonly<Record<string, JsonValue>> =
      typeof rawManifest === 'object' && rawManifest !== null && !Array.isArray(rawManifest)
        ? rawManifest
        : {}
    const rawDigest = packageNode.metadata?.packageDigest
    const packageDigest = typeof rawDigest === 'string' && rawDigest.length > 0
      ? rawDigest
      : sha256Hex(JSON.stringify(manifest))

    const combined = createCombinedSignal(this.lifetime.signal, this.settings.packageTimeoutMs, input.signal)
    let receipt
    try {
      receipt = await this.track(executeReleaseUpload(
        {
          ...input,
          signal: combined.signal,
        },
        {
          allowedTargets: this.settings.allowedUploadTargets,
          packageDigest,
          manifest,
          nowMs: this.nowMs(),
          approvalVerifier: this.publishApprovalVerifier,
          credentialPort: this.releaseCredentials,
          uploader: this.releaseUploader,
        },
      ))
    } finally {
      combined.cleanup()
    }

    await this.enqueue(async () => {
      const latestCamp = this.requireCampaign(campaign.id)
      const latestNode = this.requireNode(packageNode.id, campaign.id)
      const existingUploads = Array.isArray(latestNode.metadata?.uploads) ? latestNode.metadata.uploads : []
      const receiptRecord: Record<string, JsonValue> = {
        target: receipt.target,
        remoteId: receipt.remoteId,
        ...(receipt.url === undefined ? {} : { url: receipt.url }),
        uploadedAt: receipt.uploadedAt,
        approvalId: receipt.approvalId,
        credentialId: receipt.credentialId,
        packageDigest: receipt.packageDigest,
      }
      const now = this.nowMs()
      await this.domain.transaction((tx) => {
        tx.table('campaign_nodes').put(latestNode.id, {
          ...latestNode,
          metadata: {
            ...(latestNode.metadata ?? {}),
            uploads: [...existingUploads, receiptRecord],
          },
          updatedAt: now,
        })
        tx.table('campaigns').put(latestCamp.id, { ...latestCamp, updatedAt: now })
      })
      await this.mirrorIfConfigured(campaign.id)
    })

    return {
      receipt,
      packageNodeId: packageNode.id,
    }
  }

  generateManuscriptMacros(input: GenerateManuscriptMacrosInput): Promise<GenerateManuscriptMacrosResult> {
    return this.track((async () => {
      this.assertOpen()
      if (input.campaignId !== undefined) {
        this.requireCampaign(input.campaignId)
      }
      const evidence = this.getEvidence()
      if (evidence === undefined) {
        throw new ResearchLoopError(
          'generateManuscriptMacros requires a mounted ctx.evidence ledger',
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
          input.campaignId === undefined ? {} : { campaignId: input.campaignId },
        )
      }
      return await buildManuscriptMacros(evidence, input, {
        defaultOutputDir: this.settings.manuscriptGeneratedDir,
        files: this.manuscriptFiles,
      })
    })())
  }

  runManuscriptPolishLoop(input: RunManuscriptPolishLoopInput): Promise<RunManuscriptPolishLoopResult> {
    return this.track((async () => {
      this.assertOpen()
      const campaign = this.requireCampaign(input.campaignId)
      const parentNodeId = input.parentNodeId === undefined
        ? campaign.activeFrameNodeId
        : this.requireNode(input.parentNodeId, campaign.id).id
      return await executeManuscriptPolishLoop(input, parentNodeId, {
        settings: this.settings,
        compiler: this.manuscriptCompiler,
        visualInspector: this.manuscriptVisualInspector,
        reviewer: this.manuscriptReviewer,
        reviser: this.manuscriptReviser,
        getVerifiers: this.getVerifiers,
        getEvidence: this.getEvidence,
        resolveVenue: venueId => this.venues.get(venueId),
        reviewerRoleSpecs: new Map(this.reviewerRoles),
        signal: this.lifetime.signal,
        recordReviewNode: async (reviewInput) => {
          const created = await this.addNode({
            campaignId: reviewInput.campaignId,
            kind: 'review',
            status: reviewInput.status,
            title: reviewInput.title,
            summary: reviewInput.summary,
            parentNodeIds: [reviewInput.parentNodeId],
            ...reviewInput.score === undefined ? {} : { score: reviewInput.score },
            ...reviewInput.claimIds === undefined ? {} : { claimIds: reviewInput.claimIds },
            metadata: reviewInput.metadata,
          })
          return created.id
        },
      })
    })())
  }
}
