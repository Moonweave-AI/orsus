/**
 * Durable campaign state-graph records, transition operator inputs/results, ports, and the `ctx.researchLoop`
 * Service Definition.
 * @module @moonweaveai/orsus-experimental-research-loop/types
 */

import type {} from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { ClaimId, EvidenceActor, RunId, RunInput } from '@moonweaveai/orsus-experimental-evidence'
import type { InboxItemId } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { MemberRef, PrincipalId } from '@moonweaveai/orsus-experimental-resident/types'
import type { JobId } from '@moonweaveai/orsus-jobs'
import type { SessionId } from '@moonweaveai/orsus-session'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { ResearchLoopSettings } from './config.ts'
import type {
  GenerateManuscriptMacrosInput,
  GenerateManuscriptMacrosResult,
  ManuscriptFilePort,
} from './manuscript/macros.ts'
import type {
  ManuscriptCompilerPort,
  ManuscriptPageVisualJudgePort,
  ManuscriptReviserPort,
  ManuscriptVisualInspectorPort,
  RunManuscriptPolishLoopInput,
  RunManuscriptPolishLoopResult,
} from './manuscript/pipeline.ts'
import type { ManuscriptReviewerPort, ReviewerRoleSpec } from './manuscript/reviewers.ts'
import type { VenueTemplateInput, VenueTemplateRegistryView, VenueTemplateSpec } from './manuscript/venues.ts'
import type {
  ArxivCleanerPort,
  ArxivCompilerPort,
  ArxivFlattenerPort,
  ArxivPackageResult,
  BuildArxivPackageInput,
} from './release/arxiv.ts'
import type { BuildReproRepoInput, ReproPackageResult } from './release/repro.ts'
import type { ReleaseRoCrateLicense, ReleaseRoCrateResult } from './release/ro-crate.ts'
import type {
  PublishApprovalVerifierPort,
  ReleaseCredentialPort,
  ReleaseUploaderPort,
  UploadReleasePackageInput,
  UploadReleasePackageResult,
} from './release/upload.ts'
import type {
  BranchEnvMode,
  CampaignEdgeId,
  CampaignEdgeKind,
  CampaignId,
  CampaignNodeId,
  CampaignNodeKind,
  CampaignNodeStatus,
  CampaignStatus,
  CheckpointDecision,
  CheckpointId,
  CheckpointStatus,
  ExperimentRole,
  ManuscriptReviewerRole,
  ManuscriptVenueId,
  PathFingerprint,
} from './ids.ts'

/** Optional resource budget attached to a campaign frame. */
export interface CampaignBudget {
  /** Maximum planned experiment runs before stopping or asking at a checkpoint. */
  readonly maxExperiments?: number | undefined
  /** Maximum wall-clock duration in milliseconds, when bounded. */
  readonly maxDurationMs?: number | undefined
  /** Optional spend ceiling in deployment currency units. */
  readonly maxCost?: number | undefined
}

/** Recorded branch environment handle stored on an experiment node. */
export interface ExperimentBranchEnvRecord {
  /** Environment isolation strategy used for the experiment. */
  readonly mode: BranchEnvMode
  /** Environment or worktree identifier (snapshot id, git branch, or directory path). */
  readonly ref: string
  /** Optional working directory inside the branch environment. */
  readonly cwd?: string | undefined
  /** Optional background job id emitted when dispatched through `ctx.jobs`. */
  readonly jobId?: JobId | undefined
}

/** Durable checkpoint record stored on a `checkpoint` campaign node. */
export interface CheckpointRecord {
  /** Unique checkpoint identifier. */
  readonly id: CheckpointId
  /** Owning campaign. */
  readonly campaignId: CampaignId
  /** Campaign node representing this checkpoint. */
  readonly nodeId: CampaignNodeId
  /** Short title shown in the human inbox. */
  readonly title: string
  /** Summary of campaign state and options presented to the human. */
  readonly summary: string
  /** Lifecycle state: `open` until settled exactly once. */
  readonly status: CheckpointStatus
  /** Human recipients addressed by this checkpoint. */
  readonly recipients: readonly PrincipalId[]
  /** Id of the posted human-inbox item, when mirrored to `ctx.humanInbox` or a checkpoint port. */
  readonly inboxItemId?: InboxItemId | undefined
  /** Opaque single-use continuation token verified at decision time. */
  readonly continuationToken: string
  /** Human verdict once settled. */
  readonly decision?: CheckpointDecision | undefined
  /** Principal who settled the checkpoint. */
  readonly decidedBy?: MemberRef | undefined
  /** Optional note supplied by the human decider. */
  readonly decisionNote?: string | undefined
  /** Epoch milliseconds when the checkpoint was created. */
  readonly createdAt: number
  /** Epoch milliseconds when the single-use continuation was consumed. */
  readonly consumedAt?: number | undefined
  /** Count of resume dispatches executed for this checkpoint; at most 1. */
  readonly resumedCount: number
}

/** Part of the Space that mirrors a campaign; `space` is the Space itself. */
export type SpaceMirrorPart = 'space' | 'project' | 'worldModel' | 'nodes' | 'edges'

/** Why one part of the Space does not follow the campaign at the moment. */
export interface SpaceMirrorFailure {
  readonly part: SpaceMirrorPart
  /**
   * `pending` waits for an approval; `removed` means that a person took the part away, so it is not made again;
   * `unavailable` means that no Space service is mounted; the others repeat the result of the Space action.
   */
  readonly status: 'pending' | 'refused' | 'invalid' | 'forbidden' | 'in-use' | 'removed' | 'unavailable' | 'error'
  /** Reason key of the Space action, or the message of an unexpected error. */
  readonly reason: string
  /** Fingerprint of the call, which is not repeated while it would be the same call. */
  readonly operation?: string | undefined
}

/** Person or resident of the Space in whose name a campaign is mirrored. */
export interface SpaceMirrorActor {
  readonly kind: 'human' | 'agent'
  readonly id: string
}

/** Space projection handles recorded on a campaign when a Space mirror is mounted. */
export interface CampaignSpaceMirrorRefs {
  /** Space identifier owning the mirrored project. */
  readonly spaceId: string
  /** Mirrored Space project entity id. */
  readonly projectId: string
  /** Mirrored world-model page doc id. */
  readonly worldModelDocId: string
  /** Mirrored nodes database doc id. */
  readonly nodesDbDocId: string
  /** Mirrored edges database doc id. */
  readonly edgesDbDocId: string
  /** Member in whose name the Space is written; without it, the creator of the campaign. */
  readonly actor?: SpaceMirrorActor | undefined
  /** Parts that could not follow the campaign at the last change; absent when everything was written. */
  readonly failures?: readonly SpaceMirrorFailure[] | undefined
}

/** One row in the `campaigns` table of the `campaign` storage domain. */
export interface CampaignRecord {
  /** Minted campaign identifier. */
  readonly id: CampaignId
  /** Human-readable title. */
  readonly title: string
  /** Active research question (tracks the active `frame` node). */
  readonly question: string
  /** Campaign lifecycle status. */
  readonly status: CampaignStatus
  /** Active `frame` node governing current framing and cutoff. */
  readonly activeFrameNodeId: CampaignNodeId
  /** Optional point-in-time cutoff (`YYYY-MM-DD`) of the active frame. */
  readonly asOf?: string | undefined
  /** Optional success criteria of the active frame. */
  readonly criteria?: readonly string[] | undefined
  /** Optional campaign resource budget. */
  readonly budget?: CampaignBudget | undefined
  /** Optional Space projection references populated when mirrored. */
  readonly spaceMirror?: CampaignSpaceMirrorRefs | undefined
  /** Principal that opened the campaign. */
  readonly createdBy: EvidenceActor
  /** Originating Session identifier. */
  readonly session: SessionId
  /** Epoch milliseconds when created. */
  readonly createdAt: number
  /** Epoch milliseconds of last update. */
  readonly updatedAt: number
}

/** One row in the `campaign_nodes` table of the `campaign` storage domain. */
export interface CampaignNodeRecord {
  /** Minted node identifier. */
  readonly id: CampaignNodeId
  /** Owning campaign identifier. */
  readonly campaignId: CampaignId
  /** Semantic role of this node in the state graph. */
  readonly kind: CampaignNodeKind
  /** Lifecycle status of this node. */
  readonly status: CampaignNodeStatus
  /** Short human-readable title. */
  readonly title: string
  /** Current summary or content digest of this node. */
  readonly summary: string
  /** Canonical path fingerprint used for exclusion checks during hypothesis and experiment search. */
  readonly pathKey: PathFingerprint
  /** Experiment role (`baseline`, `ablation`, or `primary`), set on `experiment` nodes. */
  readonly experimentRole?: ExperimentRole | undefined
  /** Evaluator score used by best-first selection (`selectNextCandidate`). */
  readonly score?: number | undefined
  /** Durable failure, falsification, or retraction explanation. */
  readonly failureReason?: string | undefined
  /** Branch environment metadata for `experiment` nodes. */
  readonly branchEnv?: ExperimentBranchEnvRecord | undefined
  /** Evidence ledger experiment run id backed by this node, when applicable. */
  readonly runId?: RunId | undefined
  /** Evidence claim ids produced by or cited by this node. */
  readonly claimIds: readonly ClaimId[]
  /** Checkpoint continuation state, present on `checkpoint` nodes. */
  readonly checkpoint?: CheckpointRecord | undefined
  /** Optional point-in-time cutoff (`YYYY-MM-DD`), set on `frame` nodes. */
  readonly asOf?: string | undefined
  /** Lossless JSON metadata attached by operators (for example literature probe findings or package manifests). */
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined
  /** Epoch milliseconds when created. */
  readonly createdAt: number
  /** Epoch milliseconds of last update. */
  readonly updatedAt: number
}

/** One row in the `campaign_edges` table of the `campaign` storage domain. */
export interface CampaignEdgeRecord {
  /** Minted edge identifier. */
  readonly id: CampaignEdgeId
  /** Owning campaign identifier. */
  readonly campaignId: CampaignId
  /** Source node identifier. */
  readonly fromNodeId: CampaignNodeId
  /** Target node identifier. */
  readonly toNodeId: CampaignNodeId
  /** Edge semantics (`derived-from`, `blocks`, `supersedes`, or `excludes`). */
  readonly kind: CampaignEdgeKind
  /** Short explanation for why this edge exists. */
  readonly reason?: string | undefined
  /** Excluded path fingerprint recorded on `excludes` edges for fast exclusion queries. */
  readonly excludedPathKey?: PathFingerprint | undefined
  /** Epoch milliseconds when created. */
  readonly createdAt: number
}

/** Complete read snapshot of a campaign with its nodes and edges. */
export interface CampaignSnapshot {
  /** Campaign header record. */
  readonly campaign: CampaignRecord
  /** All nodes of the campaign, in creation order. */
  readonly nodes: readonly CampaignNodeRecord[]
  /** All edges of the campaign, in creation order. */
  readonly edges: readonly CampaignEdgeRecord[]
}

/** Input to {@link ResearchLoopService.createCampaign}. */
export interface CreateCampaignInput {
  /** Short campaign title. */
  readonly title: string
  /** Initial research question for the root `frame` node. */
  readonly question: string
  /** Optional success criteria recorded on the `frame` node. */
  readonly criteria?: readonly string[] | undefined
  /** Optional campaign resource budget. */
  readonly budget?: CampaignBudget | undefined
  /** Optional point-in-time cutoff (`YYYY-MM-DD`). */
  readonly asOf?: string | undefined
  /** Optional Space identifier for Space project mirroring. */
  readonly spaceId?: string | undefined
  /** Member of that Space who writes the mirror; without it, `createdBy`. */
  readonly spaceActor?: SpaceMirrorActor | undefined
  /** Principal creating the campaign. */
  readonly createdBy: EvidenceActor
  /** Originating Session id. */
  readonly session: SessionId
  /** Optional initial path label for the root frame. */
  readonly path?: string | undefined
}

/** Input to {@link ResearchLoopService.addNode}. */
export interface AddNodeInput {
  /** Owning campaign id. */
  readonly campaignId: CampaignId
  /** Node kind. */
  readonly kind: CampaignNodeKind
  /** Short title. */
  readonly title: string
  /** Optional summary text. */
  readonly summary?: string | undefined
  /** Initial status; defaults to `'planned'`. */
  readonly status?: CampaignNodeStatus | undefined
  /** Branch or hypothesis path label; defaults to `title` and is fingerprinted for exclusion checks. */
  readonly path?: string | undefined
  /** Optional parent node ids to link with `derived-from` edges (`newNode -> parent`). */
  readonly parentNodeIds?: readonly CampaignNodeId[] | undefined
  /** Experiment role (`baseline`, `ablation`, `primary`), used for `experiment` nodes. */
  readonly experimentRole?: ExperimentRole | undefined
  /** Initial evaluator score, when already known. */
  readonly score?: number | undefined
  /** Initial evidence claim ids associated with this node. */
  readonly claimIds?: readonly ClaimId[] | undefined
  /** Associated evidence run id, when already known. */
  readonly runId?: RunId | undefined
  /** Optional `YYYY-MM-DD` cutoff for `frame` nodes. */
  readonly asOf?: string | undefined
  /** Optional structured JSON metadata. */
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined
}

/** Input to {@link ResearchLoopService.addEdge}. */
export interface AddEdgeInput {
  /** Owning campaign id. */
  readonly campaignId: CampaignId
  /** Source node id. */
  readonly fromNodeId: CampaignNodeId
  /** Target node id. */
  readonly toNodeId: CampaignNodeId
  /** Edge kind. */
  readonly kind: CampaignEdgeKind
  /** Optional explanation. */
  readonly reason?: string | undefined
  /** Optional explicit excluded path (for `excludes` edges; defaults to target node's `pathKey`). */
  readonly excludedPath?: string | undefined
}

/** Filter accepted by {@link ResearchLoopService.listNodes}. */
export interface CampaignNodeFilter {
  /** Match only nodes of this kind. */
  readonly kind?: CampaignNodeKind | undefined
  /** Match only nodes in this status. */
  readonly status?: CampaignNodeStatus | undefined
}

/** Filter accepted by {@link ResearchLoopService.listEdges}. */
export interface CampaignEdgeFilter {
  /** Match only edges of this kind. */
  readonly kind?: CampaignEdgeKind | undefined
  /** Match only edges originating at this node. */
  readonly fromNodeId?: CampaignNodeId | undefined
  /** Match only edges pointing to this node. */
  readonly toNodeId?: CampaignNodeId | undefined
}

/** Options accepted by {@link ResearchLoopService.updateNodeStatus}. */
export interface UpdateNodeStatusOptions {
  /** Updated summary text. */
  readonly summary?: string | undefined
  /** Failure or falsification explanation to persist durably. */
  readonly failureReason?: string | undefined
  /** Updated evaluator score. */
  readonly score?: number | undefined
  /** Additional claim ids to associate with the node. */
  readonly claimIds?: readonly ClaimId[] | undefined
  /** Associated evidence run id. */
  readonly runId?: RunId | undefined
  /** Metadata entries merged onto the node. */
  readonly metadata?: Readonly<Record<string, JsonValue>> | undefined
}

/** Input to the `pivot_framing` operator ({@link ResearchLoopService.pivotFraming}). */
export interface PivotFramingInput {
  /** Campaign whose active framing is being pivoted. */
  readonly campaignId: CampaignId
  /** Falsified branch node to convert into a `negative-result` node and exclude from future search. */
  readonly falsifiedNodeId: CampaignNodeId
  /** Revised research question for the new `frame` node. */
  readonly newQuestion: string
  /** Optional title for the new `frame` node. */
  readonly newFrameTitle?: string | undefined
  /** Explanation of why the prior branch was falsified and why the framing pivoted. */
  readonly reason: string
  /** Optional updated success criteria. */
  readonly criteria?: readonly string[] | undefined
  /** Optional updated `YYYY-MM-DD` cutoff; defaults to inheriting the previous frame's `asOf`. */
  readonly asOf?: string | undefined
  /** Additional path labels to exclude alongside the falsified node's path. */
  readonly additionalExcludedPaths?: readonly string[] | undefined
}

/** Result of the `pivot_framing` operator. */
export interface PivotFramingResult {
  /** Newly created active `frame` node. */
  readonly frameNode: CampaignNodeRecord
  /** Falsified branch node converted to kind `'negative-result'` and status `'falsified'`. */
  readonly negativeResultNode: CampaignNodeRecord
  /** `supersedes` edge from the new `frame` to the prior active `frame`. */
  readonly supersedesEdge: CampaignEdgeRecord
  /** `excludes` edges created from the new `frame` to the negative-result node. */
  readonly excludesEdges: readonly CampaignEdgeRecord[]
  /** All canonical excluded path fingerprints added by this pivot. */
  readonly excludedPathKeys: readonly PathFingerprint[]
}

/** One experiment specification requested when spawning ablations or running a suite. */
export interface ExperimentSpec {
  /** Short title of the experiment node. */
  readonly title: string
  /** Summary of what the experiment tests. */
  readonly summary?: string | undefined
  /** Experiment role: suites require both `'baseline'` and `'ablation'`. */
  readonly role: ExperimentRole
  /** Branch search path label checked against `excludes` edges; defaults to `title`. */
  readonly path?: string | undefined
  /** Command or protocol string passed to the experiment runner. */
  readonly command?: string | undefined
  /** Branch environment isolation mode; defaults to `'worktree'`. */
  readonly branchMode?: BranchEnvMode | undefined
  /** Optional initial score prior to evaluation. */
  readonly initialScore?: number | undefined
  /** Optional extra parameters passed to the runner. */
  readonly params?: Readonly<Record<string, JsonValue>> | undefined
}

/** Input to the `spawn_ablation_from_manuscript` operator ({@link ResearchLoopService.spawnAblationFromManuscript}). */
export interface SpawnAblationInput {
  /** Campaign containing the manuscript section. */
  readonly campaignId: CampaignId
  /** Target `manuscript-section` node to suspend while ablations run. */
  readonly sectionNodeId: CampaignNodeId
  /** Reason the section needs additional baseline/ablation evidence. */
  readonly reason: string
  /** Experiment specifications to spawn; must include at least one `baseline` and one `ablation`. */
  readonly experiments: readonly ExperimentSpec[]
}

/** Result of the `spawn_ablation_from_manuscript` operator. */
export interface SpawnAblationResult {
  /** Manuscript section node transitioned to `suspended`. */
  readonly sectionNode: CampaignNodeRecord
  /** Newly spawned `experiment` nodes blocking the manuscript section. */
  readonly experimentNodes: readonly CampaignNodeRecord[]
  /** `blocks` and `derived-from` edges linking the experiments to the manuscript section. */
  readonly edges: readonly CampaignEdgeRecord[]
}

/** Input to the `targeted_literature_probe` operator ({@link ResearchLoopService.targetedLiteratureProbe}). */
export interface TargetedLiteratureProbeInput {
  /** Owning campaign id. */
  readonly campaignId: CampaignId
  /** Any node in the campaign requesting a focused literature probe. */
  readonly parentNodeId: CampaignNodeId
  /** Focused literature or deep-research query. */
  readonly query: string
  /** Principal recording claims discovered during the probe. */
  readonly actor: EvidenceActor
  /** Originating Session id. */
  readonly session: SessionId
  /** Producing Session event sequence number. */
  readonly seq: number
  /** Working directory for probe execution. */
  readonly cwd: string
  /** Optional override capping sources below configured `probeMaxSources`. */
  readonly maxSources?: number | undefined
  /** Stops the probe when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** One finding returned by a {@link LiteratureProbePort}. */
export interface LiteratureProbeResult {
  /** Concise synthesis returned to the parent node. */
  readonly summary: string
  /** Evidence claim ids recorded by the probe. */
  readonly claimIds: readonly ClaimId[]
  /** Source locators consulted by the probe. */
  readonly sources: readonly string[]
  /** Optional point-in-time cutoff applied by the probe. */
  readonly asOf?: string | undefined
}

/** Result of the `targeted_literature_probe` operator. */
export interface TargetedLiteratureProbeResult {
  /** Newly attached `survey` child node. */
  readonly surveyNode: CampaignNodeRecord
  /** Parent node updated with the returned probe result metadata. */
  readonly parentNode: CampaignNodeRecord
  /** `derived-from` edge linking the `survey` node to its parent. */
  readonly edge: CampaignEdgeRecord
  /** Probe summary, claims, and sources returned to the parent node. */
  readonly probe: LiteratureProbeResult
}

/** Input to the `retract` operator ({@link ResearchLoopService.retract}). */
export interface RetractInput {
  /** Owning campaign id. */
  readonly campaignId: CampaignId
  /** Superseded or failed node to retract (optional when retracting solely by `runId`). */
  readonly nodeId?: CampaignNodeId | undefined
  /** Superseded or failed experiment run id whose evidence claims must be retracted. */
  readonly runId?: RunId | undefined
  /** Principal recording the retraction in `ctx.evidence` and the campaign graph. */
  readonly actor: EvidenceActor
  /** Human-readable retraction reason recorded on retracted claims and nodes. */
  readonly reason: string
}

/** Result of the `retract` operator. */
export interface RetractResult {
  /** Campaign nodes marked `'retracted'`. */
  readonly retractedNodeIds: readonly CampaignNodeId[]
  /** Evidence claim ids transitioned to `'retracted'` in `ctx.evidence`. */
  readonly retractedClaimIds: readonly ClaimId[]
  /** All dependent downstream nodes marked `'stale'`. */
  readonly staleNodeIds: readonly CampaignNodeId[]
  /** Subset of `staleNodeIds` whose kind is `'manuscript-section'`. */
  readonly staleManuscriptSectionIds: readonly CampaignNodeId[]
}

/** Candidate proposed by hypothesis or experiment search before admissibility filtering. */
export interface ProposedCandidate {
  /** Short candidate title. */
  readonly title: string
  /** Branch or approach path label checked against `excludes` edges. */
  readonly path: string
  /** Optional summary text. */
  readonly summary?: string | undefined
  /** Optional prior score. */
  readonly score?: number | undefined
}

/** Options accepted by {@link ResearchLoopService.selectNextCandidate}. */
export interface SelectCandidateOptions {
  /** Restrict selection to these node kinds; defaults to `['hypothesis', 'experiment']`. */
  readonly kinds?: readonly CampaignNodeKind[] | undefined
}

/** Request passed to {@link BranchEnvironmentPort.createBranch}. */
export interface CreateBranchEnvRequest {
  /** Owning campaign id. */
  readonly campaignId: CampaignId
  /** Experiment node id. */
  readonly nodeId: CampaignNodeId
  /** Requested isolation mode (`snapshot` or `worktree`). */
  readonly mode: BranchEnvMode
  /** Normalized branch slug derived from the experiment path. */
  readonly branchName: string
  /** Optional base working directory. */
  readonly baseCwd?: string | undefined
  /** Stops branch setup when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** Result of executing one experiment in a branch environment via {@link ExperimentRunnerPort}. */
export interface ExperimentExecutionOutcome {
  /** Whether the experiment succeeded and produced verified outputs. */
  readonly passed: boolean
  /** Human-readable result summary. */
  readonly summary: string
  /** Structured metrics produced by the run. */
  readonly metrics?: Readonly<Record<string, number>> | undefined
  /** Optional complete run tuple to record in `ctx.evidence`. */
  readonly runInput?: RunInput | undefined
  /** Existing run id when the runner already recorded it in `ctx.evidence`. */
  readonly runId?: RunId | undefined
  /** Claim ids verified by this experiment run. */
  readonly claimIds?: readonly ClaimId[] | undefined
  /** Optional direct evaluator score when no separate evaluator port is needed. */
  readonly score?: number | undefined
  /** Durable failure reason when `passed` is `false`. */
  readonly failureReason?: string | undefined
}

/** Request passed to {@link ExperimentRunnerPort.runExperiment}. */
export interface RunExperimentRequest {
  /** Owning campaign. */
  readonly campaign: CampaignRecord
  /** Experiment node being executed. */
  readonly node: CampaignNodeRecord
  /** Provisioned branch environment handle. */
  readonly branchEnv: ExperimentBranchEnvRecord
  /** Optional command string from the experiment specification. */
  readonly command?: string | undefined
  /** Optional runner parameters. */
  readonly params?: Readonly<Record<string, JsonValue>> | undefined
  /** Cooperative abort signal combining caller cancellation, timeout, and disposal. */
  readonly signal: AbortSignal
}

/** Input to {@link ResearchLoopService.runExperimentSuite}. */
export interface RunExperimentSuiteInput {
  /** Owning campaign id. */
  readonly campaignId: CampaignId
  /** Experiment node ids to execute; must cover both `baseline` and `ablation` roles unless already present on the same parent. */
  readonly nodeIds: readonly CampaignNodeId[]
  /** Optional base working directory for branch environment provisioning. */
  readonly baseCwd?: string | undefined
  /** Principal recording any evidence runs/claims created during execution. */
  readonly actor: EvidenceActor
  /** Originating Session id for job attribution. */
  readonly session: SessionId
  /** Stops the suite when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** Result of {@link ResearchLoopService.runExperimentSuite}. */
export interface RunExperimentSuiteResult {
  /** Updated experiment nodes after execution and evaluation. */
  readonly experimentNodes: readonly CampaignNodeRecord[]
  /** Any suspended `manuscript-section` nodes automatically resumed once all blocking experiments verified. */
  readonly resumedSectionIds: readonly CampaignNodeId[]
}

/** Score produced by {@link NodeEvaluatorPort.scoreNode}. */
export interface NodeEvaluation {
  /** Numeric score used by best-first search; higher is preferred. */
  readonly score: number
  /** Concise explanation of the score. */
  readonly rationale: string
}

/** Input to {@link ResearchLoopService.createCheckpoint}. */
export interface CreateCheckpointInput {
  /** Owning campaign id. */
  readonly campaignId: CampaignId
  /** Checkpoint title shown in the inbox. */
  readonly title: string
  /** Summary of progress, trade-offs, and options (`continue`, `redirect`, `stop`). */
  readonly summary: string
  /** Human recipients allowed to decide this checkpoint; falls back to configured `defaultFallbackApprovers`. */
  readonly recipients?: readonly PrincipalId[] | undefined
  /** Poster member ref for inbox attribution. */
  readonly from: MemberRef
  /** Optional parent node id this checkpoint follows from. */
  readonly parentNodeId?: CampaignNodeId | undefined
}

/** Input to {@link ResearchLoopService.decideCheckpoint}. */
export interface DecideCheckpointInput {
  /** Checkpoint to settle. */
  readonly checkpointId: CheckpointId
  /** Human decision (`continue`, `redirect`, or `stop`). */
  readonly decision: CheckpointDecision
  /** Human actor settling the checkpoint. */
  readonly actor: MemberRef
  /** Optional human note recorded on the checkpoint and passed to resume listeners. */
  readonly note?: string | undefined
  /** Required when `decision === 'redirect'`: revised question/framing to install on resume. */
  readonly redirectQuestion?: string | undefined
  /** Optional revised criteria when `decision === 'redirect'`. */
  readonly redirectCriteria?: readonly string[] | undefined
}

/** Payload emitted to {@link CheckpointResumeListener} exactly once when a checkpoint is settled. */
export interface CheckpointResumeEvent {
  /** Campaign whose checkpoint was settled. */
  readonly campaign: CampaignRecord
  /** Settled checkpoint record with `consumedAt` set and `resumedCount === 1`. */
  readonly checkpoint: CheckpointRecord
  /** Newly created `frame` node when `decision === 'redirect'`. */
  readonly redirectFrameNode?: CampaignNodeRecord | undefined
}

/** Result of {@link ResearchLoopService.decideCheckpoint}. */
export interface DecideCheckpointResult {
  /** Updated campaign record. */
  readonly campaign: CampaignRecord
  /** Settled checkpoint node. */
  readonly checkpointNode: CampaignNodeRecord
  /** Settled checkpoint record. */
  readonly checkpoint: CheckpointRecord
  /** Newly created `frame` node when `decision === 'redirect'`. */
  readonly redirectFrameNode?: CampaignNodeRecord | undefined
}

/** Listener invoked exactly once when a checkpoint settles. */
export type CheckpointResumeListener = (event: CheckpointResumeEvent) => void | Promise<void>

/** Input to {@link ResearchLoopService.packageCampaign}. */
export interface PackageCampaignInput {
  /** Campaign to package for release. */
  readonly campaignId: CampaignId
  /** Release bundle title. */
  readonly title?: string | undefined
  /** Optional target venue or release destination label. */
  readonly target?: string | undefined
  /** Principal requesting the release package. */
  readonly actor: EvidenceActor
  /** Optional arXiv source package specification; when provided, flattens, cleans, compiles, and hygiene-scans an arXiv bundle. */
  readonly arxiv?: BuildArxivPackageInput | undefined
  /** Optional reproduction repository specification; when provided, filters scratch files and verifies required artifacts. */
  readonly repro?: BuildReproRepoInput | undefined
  /** Optional RO-Crate license metadata; defaults to CC-BY-4.0. */
  readonly license?: ReleaseRoCrateLicense | undefined
  /** Stops packaging when aborted. */
  readonly signal?: AbortSignal | undefined
}

/** Output produced by {@link ReleasePackagerPort.buildPackage}. */
export interface ReleasePackageArtifact {
  /** Summary of the built package. */
  readonly summary: string
  /** Structured release manifest fields (lossless JSON). */
  readonly manifest: Readonly<Record<string, JsonValue>>
}

/** Result of {@link ResearchLoopService.packageCampaign}. */
export interface PackageCampaignResult {
  /** Newly recorded `release-package` node. */
  readonly packageNode: CampaignNodeRecord
  /** Non-retracted verified claim ids included in the release bundle. */
  readonly includedClaimIds: readonly ClaimId[]
  /** Retracted claim ids excluded from the release bundle. */
  readonly excludedRetractedClaimIds: readonly ClaimId[]
  /** Explicit point-in-time cutoff disclosure when `frame.asOf` is set. */
  readonly cutoffDisclosure?: string | undefined
  /** Structured package manifest metadata. */
  readonly manifest: Readonly<Record<string, JsonValue>>
  /** Canonical SHA-256 digest of the release bundle (bound to human publish approvals on upload). */
  readonly packageDigest: string
  /** Assembled clean arXiv submission package when `input.arxiv` was supplied. */
  readonly arxiv?: ArxivPackageResult | undefined
  /** Assembled clean reproduction repository when `input.repro` was supplied. */
  readonly repro?: ReproPackageResult | undefined
  /** Validated RO-Crate 1.2 metadata descriptor produced for the release. */
  readonly roCrate?: ReleaseRoCrateResult | undefined
}

/** Injectable adapter mirroring campaign graph state into a Space project (world-model page + databases). */
export interface SpaceMirrorPort {
  /**
   * Ensure a Space project, world-model page, and nodes/edges databases exist for a campaign,
   * and return their references with what could not be written. Returns `undefined` for a campaign without a Space.
   * @param snapshot - current campaign snapshot.
   * @returns mirror references, or `undefined` when mirroring is skipped.
   */
  syncCampaign(snapshot: CampaignSnapshot): Promise<CampaignSpaceMirrorRefs | undefined>
}

/** Injectable port creating isolated branch environments (`snapshot` or `worktree`) for experiments. */
export interface BranchEnvironmentPort {
  /**
   * Allocate an isolated branch environment for one experiment node.
   * @param request - campaign, node, isolation mode, and branch slug.
   * @returns durable descriptor of the created branch environment.
   */
  createBranch(request: CreateBranchEnvRequest): Promise<ExperimentBranchEnvRecord>
  /**
   * Release a branch environment after execution finishes, when cleanup is supported.
   * @param branch - handle returned by {@link createBranch}.
   */
  cleanupBranch?(branch: ExperimentBranchEnvRecord): Promise<void>
}

/** Injectable port executing an experiment inside its branch environment. */
export interface ExperimentRunnerPort {
  /**
   * Execute one experiment node inside its allocated branch environment.
   * @param request - campaign, node, branch handle, command, parameters, and abort signal.
   * @returns structured pass/fail outcome, metrics, run tuple/id, claims, and failure reason.
   */
  runExperiment(request: RunExperimentRequest): Promise<ExperimentExecutionOutcome>
}

/** Injectable evaluator scoring campaign nodes for best-first selection. */
export interface NodeEvaluatorPort {
  /**
   * Compute a numeric score for one campaign node.
   * @param node - node to score.
   * @param snapshot - full current campaign snapshot for context.
   * @returns numeric score and concise rationale.
   */
  scoreNode(node: CampaignNodeRecord, snapshot: CampaignSnapshot): Promise<NodeEvaluation>
}

/** Injectable port running `targeted_literature_probe` against deep-research, scholar, or a deterministic double. */
export interface LiteratureProbePort {
  /**
   * Execute a focused literature probe honoring any active `asOf` cutoff.
   * @param request - probe query, cutoff, caps, session attribution, and abort signal.
   * @returns probe synthesis, recorded claim ids, and consulted sources.
   */
  runProbe(request: {
    readonly query: string
    readonly asOf?: string | undefined
    readonly maxSources: number
    readonly actor: EvidenceActor
    readonly session: SessionId
    readonly seq: number
    readonly cwd: string
    readonly signal: AbortSignal
  }): Promise<LiteratureProbeResult>
}

/** Injectable port bridging campaign checkpoints to `ctx.humanInbox` or a test inbox double. */
export interface CheckpointInboxPort {
  /**
   * Post an open checkpoint item carrying a continuation token.
   * @param checkpoint - checkpoint record being opened.
   * @param from - posting member ref.
   * @param section - configured inbox section name.
   * @param expiresAt - expiry epoch milliseconds.
   * @returns the created inbox item identifier.
   */
  postCheckpoint(
    checkpoint: CheckpointRecord,
    from: MemberRef,
    section: string,
    expiresAt: number,
  ): Promise<InboxItemId>
}

/** Input of {@link ReleasePackagerPort.buildPackage}. */
export interface ReleasePackageRequest {
  /** Campaign snapshot the package describes. */
  readonly snapshot: CampaignSnapshot
  /** Claims the package includes. */
  readonly includedClaimIds: readonly ClaimId[]
  /** Retracted claims left out of the package. */
  readonly excludedRetractedClaimIds?: readonly ClaimId[] | undefined
  /** Optional package title. */
  readonly title?: string | undefined
  /** Optional upload target. */
  readonly target?: string | undefined
  /** Optional disclosure of the campaign's point-in-time cutoff. */
  readonly cutoffDisclosure?: string | undefined
  /** Optional arXiv submission input. */
  readonly arxiv?: BuildArxivPackageInput | undefined
  /** Optional reproduction repository input. */
  readonly repro?: BuildReproRepoInput | undefined
  /** Optional RO-Crate license. */
  readonly license?: ReleaseRoCrateLicense | undefined
  /** Optional cancellation signal. */
  readonly signal?: AbortSignal | undefined
}

/** Optional port assembling release artifacts for `campaign` (`action: 'package'`). */
export interface ReleasePackagerPort {
  /**
   * Build the release package artifact from the campaign snapshot and non-retracted claims.
   * @param request - campaign snapshot, included claim ids, optional target, cutoff disclosure, and optional arXiv/repro inputs.
   * @returns summary and structured manifest.
   */
  buildPackage(request: ReleasePackageRequest): Promise<ReleasePackageArtifact>
}

/** Complete set of injectable ports accepted by `createResearchLoopPlugin`. */
export interface ResearchLoopPorts {
  /** Optional Space mirror adapter; defaults to `ctx.workspaceDomain` adapter when mounted, else no-op. */
  readonly spaceMirror?: SpaceMirrorPort | undefined
  /** Optional branch environment allocator; defaults to lightweight snapshot/worktree descriptor port. */
  readonly branchEnv?: BranchEnvironmentPort | undefined
  /** Optional experiment execution port. */
  readonly experimentRunner?: ExperimentRunnerPort | undefined
  /** Optional node evaluator port; defaults to metric/status heuristic scorer. */
  readonly evaluator?: NodeEvaluatorPort | undefined
  /** Optional literature probe port; defaults to `ctx.deepResearch` / `ctx.scholar` when mounted. */
  readonly literatureProbe?: LiteratureProbePort | undefined
  /** Optional checkpoint inbox port; defaults to `ctx.humanInbox` when mounted. */
  readonly checkpointInbox?: CheckpointInboxPort | undefined
  /** Optional release packager port overriding {@link DefaultReleasePackager} for `campaign` `package`. */
  readonly releasePackager?: ReleasePackagerPort | undefined
  /** Optional external LaTeX flattener (`latexpand`) used by `DefaultReleasePackager`. */
  readonly arxivFlattener?: ArxivFlattenerPort | undefined
  /** Optional external LaTeX comment cleaner (`arxiv_latex_cleaner` / `ALC-NG`) used by `DefaultReleasePackager`. */
  readonly arxivCleaner?: ArxivCleanerPort | undefined
  /** Optional arXiv-compatible TeX Live compiler port used by `DefaultReleasePackager`. */
  readonly arxivCompiler?: ArxivCompilerPort | undefined
  /** Optional external human publish approval verifier invoked before release uploads. */
  readonly publishApprovalVerifier?: PublishApprovalVerifierPort | undefined
  /** Optional owner-granted credential resolver port for release uploads; defaults to `ctx.credentials` (refusing ambient env). */
  readonly releaseCredentials?: ReleaseCredentialPort | undefined
  /** Optional upload transport port publishing approved release packages to external targets. */
  readonly releaseUploader?: ReleaseUploaderPort | undefined
  /** Optional environment file port for reading/writing manuscript `.tex` files; defaults to `ctx.fs`. */
  readonly manuscriptFiles?: ManuscriptFilePort | undefined
  /** Optional LaTeX compiler port; defaults to running `settings.latexCompiler` through `ctx.subprocess`. */
  readonly manuscriptCompiler?: ManuscriptCompilerPort | undefined
  /** Optional page-by-page visual defect judge invoked after `ctx.render.render('pdf-page')` + `ctx.render.look()`. */
  readonly manuscriptPageVisualJudge?: ManuscriptPageVisualJudgePort | undefined
  /** Optional full visual inspection port overriding the default `ctx.render` + judge loop. */
  readonly manuscriptVisualInspector?: ManuscriptVisualInspectorPort | undefined
  /** Optional manuscript reviewer port running the four reviewer subagents; defaults to `ctx.subagents`. */
  readonly manuscriptReviewer?: ManuscriptReviewerPort | undefined
  /** Optional reviser port invoked between polish rounds when thresholds have not yet passed. */
  readonly manuscriptReviser?: ManuscriptReviserPort | undefined
}

/** The `ctx.researchLoop` service interface. */
export interface ResearchLoopService {
  /** Resolved deployment settings. */
  readonly settings: ResearchLoopSettings
  /** Live registry view of the seven bundled publication venue templates plus any registered custom venues. */
  readonly venueTemplates: VenueTemplateRegistryView

  /**
   * Register a custom publication or document venue template (such as `'journal-nature'`, `'patent-uspto'`,
   * `'whitepaper'`, or `'due-diligence'`) alongside the seven built-in venues.
   * @param template - venue template specification (`skillName` defaults to `venue-<id>`).
   * @returns idempotent disposer removing the registered venue.
   * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` on malformed fields or duplicate venue id.
   */
  registerVenue(template: VenueTemplateInput): () => void

  /**
   * Look up a built-in or registered custom venue template by id.
   * @param venueId - venue identifier.
   * @returns the matching venue template specification, or `undefined` when unregistered.
   */
  getVenue(venueId: ManuscriptVenueId): VenueTemplateSpec | undefined

  /**
   * List all currently registered venue templates (built-ins followed by custom venues).
   * @returns registered venue specifications.
   */
  listVenues(): readonly VenueTemplateSpec[]

  /**
   * Register a custom manuscript reviewer role rubric (for example `'legal-compliance'` or `'system-security'`)
   * alongside the four built-in reviewer roles.
   * @param roleDef - reviewer role rubric specification.
   * @returns idempotent disposer removing the registered reviewer role.
   * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` on malformed fields or duplicate role id.
   */
  registerReviewerRole(roleDef: ReviewerRoleSpec): () => void

  /**
   * Look up a built-in or registered custom reviewer role rubric by role id.
   * @param role - reviewer role identifier.
   * @returns the matching rubric specification, or `undefined` when unregistered.
   */
  getReviewerRole(role: ManuscriptReviewerRole): ReviewerRoleSpec | undefined

  /**
   * List all currently registered reviewer role rubrics (built-ins followed by custom roles).
   * @returns registered reviewer role specifications.
   */
  listReviewerRoles(): readonly ReviewerRoleSpec[]

  /**
   * Create a new campaign with its initial `frame` node and mirror it to Space when mounted.
   * @param input - title, question, optional criteria, budget, `asOf` cutoff, Space id, and actor.
   * @returns the initial campaign snapshot.
   */
  createCampaign(input: CreateCampaignInput): Promise<CampaignSnapshot>

  /**
   * Read one campaign with all of its nodes and edges.
   * @param campaignId - campaign identifier.
   * @returns the snapshot, or `undefined` when absent.
   */
  getCampaign(campaignId: CampaignId): CampaignSnapshot | undefined

  /**
   * List all stored campaigns in creation order.
   * @returns every campaign header record.
   */
  listCampaigns(): readonly CampaignRecord[]

  /**
   * Read one campaign node.
   * @param nodeId - node identifier.
   * @returns the node record, or `undefined` when absent.
   */
  getNode(nodeId: CampaignNodeId): CampaignNodeRecord | undefined

  /**
   * List nodes of one campaign, optionally filtered by kind or status.
   * @param campaignId - owning campaign identifier.
   * @param filter - optional kind and status filter.
   * @returns matching nodes in creation order.
   */
  listNodes(campaignId: CampaignId, filter?: CampaignNodeFilter): readonly CampaignNodeRecord[]

  /**
   * List edges of one campaign, optionally filtered by kind or endpoint.
   * @param campaignId - owning campaign identifier.
   * @param filter - optional edge filter.
   * @returns matching edges in creation order.
   */
  listEdges(campaignId: CampaignId, filter?: CampaignEdgeFilter): readonly CampaignEdgeRecord[]

  /**
   * Add a node to a campaign graph. Refuses `hypothesis` or `experiment` nodes whose path is excluded.
   * @param input - node kind, title, path, optional parent links, and metadata.
   * @returns the stored node record.
   * @throws ResearchLoopError `RESEARCH_LOOP_EXCLUDED_PATH` when the path matches an `excludes` edge.
   */
  addNode(input: AddNodeInput): Promise<CampaignNodeRecord>

  /**
   * Add a directed edge between two nodes of the same campaign.
   * @param input - endpoints, edge kind, and optional reason/excluded path.
   * @returns the stored edge record.
   */
  addEdge(input: AddEdgeInput): Promise<CampaignEdgeRecord>

  /**
   * Update a node's lifecycle status and optional summary, score, failure reason, claims, or metadata.
   * @param nodeId - node to update.
   * @param status - destination status.
   * @param options - optional updated fields.
   * @returns the updated node record.
   */
  updateNodeStatus(
    nodeId: CampaignNodeId,
    status: CampaignNodeStatus,
    options?: UpdateNodeStatusOptions,
  ): Promise<CampaignNodeRecord>

  /**
   * `pivot_framing` operator: create a revised `frame` node, convert the falsified branch into a
   * `negative-result` node, and attach `excludes` edge(s) so later search never proposes that path again.
   * @param input - campaign, falsified node, revised question, reason, and optional extra excluded paths.
   * @returns the new frame, converted negative-result node, and created edges.
   */
  pivotFraming(input: PivotFramingInput): Promise<PivotFramingResult>

  /**
   * `spawn_ablation_from_manuscript` operator: suspend a `manuscript-section` node and spawn blocking
   * `experiment` child nodes requiring both `baseline` and `ablation` kinds.
   * @param input - campaign, target manuscript section, reason, and experiment specifications.
   * @returns the suspended section, spawned experiment nodes, and edges.
   * @throws ResearchLoopError `RESEARCH_LOOP_EXPERIMENT_KINDS_MISSING` when `baseline` or `ablation` is absent.
   */
  spawnAblationFromManuscript(input: SpawnAblationInput): Promise<SpawnAblationResult>

  /**
   * Resume a suspended `manuscript-section` node once every blocking experiment node has completed with verified results.
   * @param sectionNodeId - suspended `manuscript-section` node id.
   * @returns the resumed manuscript section node.
   * @throws ResearchLoopError `RESEARCH_LOOP_INVALID_TRANSITION` if blocking experiments are incomplete or unverified.
   */
  resumeManuscriptSection(sectionNodeId: CampaignNodeId): Promise<CampaignNodeRecord>

  /**
   * `targeted_literature_probe` operator: attach a `survey` child node to any node, run a focused
   * literature/deep-research probe honoring `frame.asOf`, and return the synthesis to the parent node.
   * @param input - campaign, parent node, query, session attribution, and optional caps/signal.
   * @returns the `survey` node, updated parent node, edge, and probe findings.
   */
  targetedLiteratureProbe(input: TargetedLiteratureProbeInput): Promise<TargetedLiteratureProbeResult>

  /**
   * `retract` operator: retract claims of a superseded run via `ctx.evidence`, mark the run/node retracted,
   * and cascade `'stale'` onto all dependent `manuscript-section` and downstream nodes.
   * @param input - campaign, node and/or run id, actor, and retraction reason.
   * @returns retracted nodes, retracted claims, and downstream stale nodes.
   */
  retract(input: RetractInput): Promise<RetractResult>

  /**
   * Execute a suite of experiment nodes in isolated branch environments (`snapshot` or `worktree`),
   * enforcing required `baseline` and `ablation` roles, scoring outcomes, recording failure reasons durably,
   * and resuming any suspended `manuscript-section` whose blocking experiments are all verified.
   * @param input - campaign, experiment node ids, actor, session, and optional abort signal.
   * @returns updated experiment nodes and any resumed manuscript section ids.
   */
  runExperimentSuite(input: RunExperimentSuiteInput): Promise<RunExperimentSuiteResult>

  /**
   * Evaluate one node through the configured evaluator port and persist its numeric score.
   * @param nodeId - node to score.
   * @returns the updated node record with `score` set.
   */
  evaluateNode(nodeId: CampaignNodeId): Promise<CampaignNodeRecord>

  /**
   * Return every canonical path fingerprint excluded by `excludes` edges in a campaign.
   * @param campaignId - campaign identifier.
   * @returns deduplicated list of excluded path fingerprints.
   */
  excludedPaths(campaignId: CampaignId): readonly PathFingerprint[]

  /**
   * Check whether a proposed path matches any `excludes` edge in a campaign.
   * @param campaignId - campaign identifier.
   * @param path - raw or normalized branch path.
   * @returns `true` when the path is excluded.
   */
  isPathExcluded(campaignId: CampaignId, path: string): boolean

  /**
   * Filter proposed hypothesis or experiment candidates, removing every path covered by an `excludes` edge.
   * @param campaignId - campaign identifier.
   * @param candidates - proposed search candidates.
   * @returns only candidates whose path is not excluded.
   */
  proposeCandidates(
    campaignId: CampaignId,
    candidates: readonly ProposedCandidate[],
  ): readonly ProposedCandidate[]

  /**
   * Best-first selection over eligible `'planned'` candidate nodes, strictly skipping excluded paths
   * and returning the highest-scoring admissible node.
   * @param campaignId - campaign identifier.
   * @param options - optional node kind filter.
   * @returns the selected node, or `undefined` when no admissible planned node exists.
   */
  selectNextCandidate(
    campaignId: CampaignId,
    options?: SelectCandidateOptions,
  ): CampaignNodeRecord | undefined

  /**
   * Create a human checkpoint node, pause the campaign, and post a continuation inbox item.
   * @param input - campaign, title, summary, recipients, poster ref, and optional parent node.
   * @returns the durable open checkpoint record.
   */
  createCheckpoint(input: CreateCheckpointInput): Promise<CheckpointRecord>

  /**
   * Settle an open checkpoint with `continue`, `redirect`, or `stop`, resuming the campaign **exactly once**.
   * Any repeat settlement or double-approve throws `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED`.
   * @param input - checkpoint id, decision, human actor, optional note, and optional redirect framing.
   * @returns updated campaign, checkpoint node, settled checkpoint record, and optional redirect frame.
   * @throws ResearchLoopError `RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED` on duplicate settlement.
   */
  decideCheckpoint(input: DecideCheckpointInput): Promise<DecideCheckpointResult>

  /**
   * Read one checkpoint record by id.
   * @param checkpointId - checkpoint identifier.
   * @returns the checkpoint record, or `undefined` when absent.
   */
  getCheckpoint(checkpointId: CheckpointId): CheckpointRecord | undefined

  /**
   * Register a listener notified exactly once when a checkpoint settles and resumes a campaign.
   * @param listener - resume handler.
   * @returns disposer removing the listener.
   */
  onCheckpointResume(listener: CheckpointResumeListener): () => void

  /**
   * Bind a live Session to a campaign so `frame.asOf` cutoff hooks and activation injection apply automatically.
   * @param sessionId - Session to bind.
   * @param campaignId - campaign governing that Session.
   * @returns disposer removing the binding.
   */
  bindSession(sessionId: SessionId, campaignId: CampaignId): () => void

  /**
   * Look up the campaign currently bound to a Session.
   * @param sessionId - Session identifier.
   * @returns the bound campaign record, or `undefined`.
   */
  campaignForSession(sessionId: SessionId): CampaignRecord | undefined

  /**
   * Read the active `YYYY-MM-DD` point-in-time cutoff governing a bound Session.
   * @param sessionId - Session identifier.
   * @returns the active frame's `asOf` date, or `undefined` when unbound or unbounded.
   */
  activeCutoffForSession(sessionId: SessionId): string | undefined

  /**
   * Inject the active frame's `asOf` cutoff into an Agent as logged context via `agent.inject()`.
   * Uses existing Session inbox events and requires no new Session event type.
   * @param agent - live Agent being activated.
   * @param campaignId - campaign whose active `frame.asOf` should be injected.
   * @returns `true` when cutoff context was injected, `false` when the active frame has no `asOf`.
   */
  injectCutoffContext(agent: Agent, campaignId: CampaignId): boolean

  /**
   * Assemble a `release-package` node for a campaign, collecting non-retracted verified claims,
   * building optional arXiv and clean reproduction repository bundles, emitting a validated RO-Crate 1.2
   * descriptor, and adding an explicit point-in-time disclosure when `frame.asOf` is set.
   * @param input - campaign, optional title/target, optional arXiv/repro inputs, and requesting actor.
   * @returns the release-package node, claim lists, cutoff disclosure, canonical digest, manifest, and built bundles.
   */
  packageCampaign(input: PackageCampaignInput): Promise<PackageCampaignResult>

  /**
   * Upload an assembled `release-package` node to an allowed external target (`arxiv`, `github`, `huggingface`,
   * `openreview`, or `zenodo`) ONLY after verifying explicit human `publish` approval bound to the package digest
   * and an owner-granted non-ambient credential.
   * @param input - campaign id, `release-package` node id, target, human publish approval, and credential grant.
   * @returns durable upload receipt (without secrets) and updated package node id.
   * @throws ResearchLoopError `RESEARCH_LOOP_PUBLISH_UNAPPROVED`, `RESEARCH_LOOP_CREDENTIAL_DENIED`,
   * or `RESEARCH_LOOP_UPLOAD_TARGET_DISALLOWED`.
   */
  uploadReleasePackage(input: UploadReleasePackageInput): Promise<UploadReleasePackageResult>

  /**
   * Emit deterministic `generated/*.tex` LaTeX macro definitions (`\newcommand{\claim...}{...}`) and table fragments
   * directly from verified `ctx.evidence` claims, tagging each macro with its `ClaimId` and `RunId` and refusing
   * unverified, contradicted, missing, or retracted claims.
   * @param input - macro bindings, optional table specs, output directory, and optional file write settings.
   * @returns generated `.tex` files, verified entries, `claimsMap` for `latex-claim-consistency`, and written paths.
   */
  generateManuscriptMacros(input: GenerateManuscriptMacrosInput): Promise<GenerateManuscriptMacrosResult>

  /**
   * Execute the multi-stage manuscript build, verification (`latex-compile-log`, `latex-claim-consistency`),
   * page-by-page visual inspection (`render('pdf-page')` + `look`), and four-reviewer polish loop, recording
   * every finding as durable `review` nodes in the campaign graph and stopping once thresholds pass or
   * `polishMaxRounds` is reached.
   * @param input - campaign, manuscript entrypoint and sources, generated macros, claims map, venue, and execution context.
   * @returns per-round reports, created `review` node ids, and final pass/stop verdict.
   */
  runManuscriptPolishLoop(input: RunManuscriptPolishLoopInput): Promise<RunManuscriptPolishLoopResult>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Research loop state graph, transition operators, checkpoints, and point-in-time cutoff service. */
    researchLoop: ResearchLoopService
  }
}
