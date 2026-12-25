/**
 * Model tool `campaign` (`status`, `create`, `transition`, `checkpoint`, `package`), effect attestation,
 * and `ctx.autonomy` `'publish'` action classification for `package`.
 * @module @moonweaveai/orsus-experimental-research-loop/tool
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import { CallSeqs, evidenceActorResolver, RunId, type EvidenceActor } from '@moonweaveai/orsus-experimental-evidence'
import { ResidentId, type MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@moonweaveai/orsus-tools'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { ResearchLoopError } from './errors.ts'
import {
  CAMPAIGN_NODE_STATUSES,
  CAMPAIGN_ADDED_NODE_KINDS,
  CAMPAIGN_TOOL_ACTIONS,
  CAMPAIGN_TRANSITION_OPERATORS,
  CampaignId,
  CampaignNodeId,
  EXPERIMENT_ROLES,
} from './ids.ts'
import { presentCampaignCall, presentCampaignResult } from './presentation.ts'
import type { CampaignRecord, ResearchLoopService } from './types.ts'

/** Package id attested on `ctx.tools.attestEffect` for the `campaign` tool. */
export const RESEARCH_LOOP_PLUGIN_ID = '@moonweaveai/orsus-experimental-research-loop'

/** Dependencies required to build the `campaign` model tool. */
export interface CampaignToolDeps {
  /** Research-loop service backing every action. */
  readonly service: ResearchLoopService
  /**
   * Resolve the calling Agent's evidence actor (resident when bound, else session).
   * @param agent - calling Agent.
   * @returns evidence actor identity.
   */
  readonly actorOf: (agent: Agent) => Promise<EvidenceActor>
  /**
   * Resolve the calling Agent's inbox poster ref for checkpoint creation.
   * @param agent - calling Agent.
   * @returns member ref for human-inbox attribution.
   */
  readonly memberRefOf: (agent: Agent) => Promise<MemberRef>
  /**
   * Resolve the working directory for literature probes invoked from the tool.
   * @param agent - calling Agent.
   * @returns working directory path.
   */
  readonly cwdOf: (agent: Agent) => string
  /**
   * Resolve the Space whose project follows a campaign that the calling Agent creates, and the member who writes it.
   * @param agent - calling Agent.
   * @returns the member in that Space, or `undefined` for an Agent outside every Space.
   */
  readonly spaceOf?: ((agent: Agent) => WorkspaceActor | undefined) | undefined
  /** Optional tracker mapping active `tool/call` executions to their Session sequence numbers. */
  readonly calls?: CallSeqs | undefined
}

/** Validated parameter schema of the `campaign` tool. */
export const CAMPAIGN_TOOL_PARAMETERS = {
  action: {
    type: 'string',
    enum: CAMPAIGN_TOOL_ACTIONS,
    required: true,
    description: 'Campaign operation: status (read graph state), create (start a campaign from title and question), transition (apply a research-loop operator), checkpoint (pause and request human decision), or package (assemble release bundle; sensitive publish action).',
  },
  campaignId: {
    type: 'string',
    description: 'Target campaign identifier. Optional for status (omitting lists all campaigns); not used by create; required for transition, checkpoint, and package.',
  },
  operator: {
    type: 'string',
    enum: CAMPAIGN_TRANSITION_OPERATORS,
    description: 'Operator to apply when action is transition: add_node, advance, pivot_framing, spawn_ablation_from_manuscript, targeted_literature_probe, or retract.',
  },
  nodeId: {
    type: 'string',
    description: 'Target node id (parent for add_node, for advance, pivot_framing falsified node, spawn_ablation_from_manuscript section, targeted_literature_probe parent, retract node, or checkpoint parent).',
  },
  kind: {
    type: 'string',
    enum: CAMPAIGN_ADDED_NODE_KINDS,
    description: 'Kind of the new node when operator is add_node.',
  },
  role: {
    type: 'string',
    enum: EXPERIMENT_ROLES,
    description: 'Role of the new node when operator is add_node and kind is experiment.',
  },
  question: {
    type: 'string',
    description: 'Research question when action is create.',
  },
  criteria: {
    type: 'array',
    items: { type: 'string' },
    description: 'Optional success criteria when action is create.',
  },
  status: {
    type: 'string',
    enum: CAMPAIGN_NODE_STATUSES,
    description: 'New node status when operator is advance.',
  },
  runId: {
    type: 'string',
    description: 'Experiment run id to retract when operator is retract.',
  },
  reason: {
    type: 'string',
    description: 'Explanation for pivot_framing, spawn_ablation_from_manuscript, retract, or advance failure.',
  },
  newQuestion: {
    type: 'string',
    description: 'Revised research question for pivot_framing.',
  },
  query: {
    type: 'string',
    description: 'Focused literature query for targeted_literature_probe.',
  },
  asOf: {
    type: 'string',
    description: 'Optional YYYY-MM-DD point-in-time cutoff for create and pivot_framing.',
  },
  additionalExcludedPaths: {
    type: 'array',
    items: { type: 'string' },
    description: 'Additional search paths to exclude during pivot_framing.',
  },
  experiments: {
    type: 'array',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', required: true },
        summary: { type: 'string' },
        role: { type: 'string', enum: EXPERIMENT_ROLES, required: true },
        path: { type: 'string' },
        command: { type: 'string' },
      },
    },
    description: 'Experiment specs for spawn_ablation_from_manuscript (must include at least one baseline and one ablation).',
  },
  title: {
    type: 'string',
    description: 'Title for a new campaign, a new node, a checkpoint, or a release package.',
  },
  summary: {
    type: 'string',
    description: 'Summary text for add_node, checkpoint, or advance.',
  },
  recipients: {
    type: 'array',
    items: { type: 'string' },
    description: 'Human principal ids notified for a checkpoint.',
  },
  target: {
    type: 'string',
    description: 'Release target label when action is package.',
  },
  score: {
    type: 'number',
    description: 'Numeric evaluator score when operator is advance.',
  },
} as const

/** Canonical JSON output schema of the `campaign` tool. */
export const CAMPAIGN_TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    action: { type: 'string', required: true, enum: CAMPAIGN_TOOL_ACTIONS },
    campaignId: { type: 'string' },
    operator: { type: 'string' },
    status: { type: 'string' },
    asOf: { type: 'string' },
    campaigns: { type: 'array', items: { type: 'object', additionalProperties: true } },
    nodes: { type: 'array', items: { type: 'object', additionalProperties: true } },
    excludedPaths: { type: 'array', items: { type: 'string' } },
    result: { type: 'object', additionalProperties: true },
  },
} as const

function invalid(message: string): ResearchLoopError {
  return new ResearchLoopError(message, 'RESEARCH_LOOP_INPUT_INVALID')
}

function requireAgent(exec: ToolRunContext): Agent {
  if (exec.agent === undefined) {
    throw new ResearchLoopError('campaign tool requires a calling Agent', 'RESEARCH_LOOP_TOOL_NO_AGENT')
  }
  return exec.agent
}

function requireCampaignId(action: string, campaignId: string | undefined): CampaignId {
  if (campaignId === undefined || campaignId.trim().length === 0) {
    throw invalid(`campaign action "${action}" requires campaignId`)
  }
  return CampaignId(campaignId.trim())
}

/** The Space project that follows a campaign, and the parts of it that could not be written. */
function spaceResult({ spaceMirror }: CampaignRecord): Record<string, JsonValue> {
  if (spaceMirror === undefined) return {}
  return {
    ...spaceMirror.projectId.startsWith('pending:') ? {} : { projectId: spaceMirror.projectId },
    ...spaceMirror.failures === undefined ? {} : {
      spaceNotUpdated: spaceMirror.failures.map(({ part, status, reason }) => ({ part, status, reason })),
    },
  }
}

function jsonBlocks(value: JsonValue) {
  return [{ type: 'text' as const, text: JSON.stringify(value) }]
}

/**
 * Create the `campaign` model tool definition over {@link ResearchLoopService}.
 * @param deps - service and calling-Agent identity/cwd resolvers.
 * @returns the `ToolDefinition` ready to register with `ctx.tools.register`.
 */
export function createCampaignTool(deps: CampaignToolDeps): ToolDefinition {
  const { service } = deps
  return defineTool({
    name: 'campaign',
    description: 'Inspect and drive a research-loop campaign graph. Use action="status" to read campaign nodes, excluded paths, and active frame.asOf; action="create" to start a campaign for a research question that needs hypotheses and experiments over several sessions; action="transition" to apply add_node, advance, pivot_framing, spawn_ablation_from_manuscript, targeted_literature_probe, or retract; action="checkpoint" to pause for a human continue/redirect/stop decision; action="package" (sensitive publish action) to assemble a release package from non-retracted verified claims.',
    parameters: CAMPAIGN_TOOL_PARAMETERS,
    output: {
      schema: CAMPAIGN_TOOL_OUTPUT_SCHEMA,
      render: (_args, value) => jsonBlocks(value),
      presentationMeta: (_args, value) => {
        const meta: Record<string, JsonValue> = { action: value.action }
        if (typeof value.operator === 'string') meta.operator = value.operator
        if (Array.isArray(value.nodes)) meta.nodeCount = value.nodes.length
        if (Array.isArray(value.campaigns)) meta.campaignCount = value.campaigns.length
        if (typeof value.status === 'string') meta.checkpointStatus = value.status
        const resultObj = value.result
        if (resultObj !== undefined && Array.isArray(resultObj.includedClaimIds)) {
          meta.includedClaims = resultObj.includedClaimIds.length
        }
        return meta
      },
    },
    isConcurrencySafe: args => args.action === 'status',
    async execute(args, exec) {
      if (args.action === 'status') {
        if (args.campaignId === undefined || args.campaignId.trim().length === 0) {
          const list = service.listCampaigns().map(camp => ({
            id: camp.id,
            title: camp.title,
            status: camp.status,
            question: camp.question,
            activeFrameNodeId: camp.activeFrameNodeId,
            ...camp.asOf === undefined ? {} : { asOf: camp.asOf },
          }))
          return { action: 'status' as const, campaigns: list }
        }
        const campaignId = CampaignId(args.campaignId.trim())
        const snapshot = service.getCampaign(campaignId)
        if (snapshot === undefined) {
          throw new ResearchLoopError(`campaign "${campaignId}" does not exist`, 'RESEARCH_LOOP_CAMPAIGN_NOT_FOUND', { campaignId })
        }
        const nodes = snapshot.nodes.slice(0, service.settings.maxStatusNodes).map(node => ({
          id: node.id,
          kind: node.kind,
          status: node.status,
          title: node.title,
          pathKey: node.pathKey,
          ...node.experimentRole === undefined ? {} : { experimentRole: node.experimentRole },
          ...node.score === undefined ? {} : { score: node.score },
          ...node.failureReason === undefined ? {} : { failureReason: node.failureReason },
          ...node.runId === undefined ? {} : { runId: node.runId },
          claimIds: [...node.claimIds],
        }))
        return {
          action: 'status' as const,
          campaignId: snapshot.campaign.id,
          status: snapshot.campaign.status,
          ...snapshot.campaign.asOf === undefined ? {} : { asOf: snapshot.campaign.asOf },
          nodes,
          excludedPaths: [...service.excludedPaths(campaignId)],
          result: {
            title: snapshot.campaign.title,
            question: snapshot.campaign.question,
            activeFrameNodeId: snapshot.campaign.activeFrameNodeId,
            totalNodes: snapshot.nodes.length,
            totalEdges: snapshot.edges.length,
            ...spaceResult(snapshot.campaign),
          },
        }
      }

      const agent = requireAgent(exec)
      if (args.action === 'create') {
        if (args.title === undefined || args.question === undefined) throw invalid('create requires title and question')
        const member = deps.spaceOf?.(agent)
        const { campaign } = await service.createCampaign({
          title: args.title,
          question: args.question,
          createdBy: await deps.actorOf(agent),
          session: agent.session.id,
          ...args.asOf === undefined ? {} : { asOf: args.asOf },
          ...args.criteria === undefined ? {} : { criteria: args.criteria },
          ...member === undefined ? {} : { spaceId: member.spaceId, spaceActor: { kind: member.kind, id: member.id } },
        })
        return {
          action: 'create' as const,
          campaignId: campaign.id,
          status: campaign.status,
          result: { activeFrameNodeId: campaign.activeFrameNodeId, ...spaceResult(campaign) },
        }
      }
      const campaignId = requireCampaignId(args.action, args.campaignId)
      const actor = await deps.actorOf(agent)

      if (args.action === 'transition') {
        const operator = args.operator
        if (operator === undefined) throw invalid('transition requires operator')
        switch (operator) {
          case 'add_node': {
            if (args.kind === undefined || args.title === undefined) throw invalid('add_node requires kind and title')
            const added = await service.addNode({
              campaignId,
              kind: args.kind,
              title: args.title,
              ...args.summary === undefined ? {} : { summary: args.summary },
              ...args.nodeId === undefined ? {} : { parentNodeIds: [CampaignNodeId(args.nodeId)] },
              ...args.role === undefined ? {} : { experimentRole: args.role },
            })
            return { action: 'transition' as const, campaignId, operator, result: { nodeId: added.id, status: added.status } }
          }
          case 'advance': {
            if (args.nodeId === undefined || args.status === undefined) {
              throw invalid('advance requires nodeId and status')
            }
            const updated = await service.updateNodeStatus(CampaignNodeId(args.nodeId), args.status, {
              ...args.summary === undefined ? {} : { summary: args.summary },
              ...args.reason === undefined ? {} : { failureReason: args.reason },
              ...args.score === undefined ? {} : { score: args.score },
            })
            return {
              action: 'transition' as const,
              campaignId,
              operator,
              result: { nodeId: updated.id, status: updated.status },
            }
          }
          case 'pivot_framing': {
            if (args.nodeId === undefined || args.newQuestion === undefined || args.reason === undefined) {
              throw invalid('pivot_framing requires nodeId, newQuestion, and reason')
            }
            const pivoted = await service.pivotFraming({
              campaignId,
              falsifiedNodeId: CampaignNodeId(args.nodeId),
              newQuestion: args.newQuestion,
              reason: args.reason,
              ...args.asOf === undefined ? {} : { asOf: args.asOf },
              ...args.additionalExcludedPaths === undefined ? {} : { additionalExcludedPaths: args.additionalExcludedPaths },
            })
            return {
              action: 'transition' as const,
              campaignId,
              operator,
              result: {
                frameNodeId: pivoted.frameNode.id,
                negativeResultNodeId: pivoted.negativeResultNode.id,
                excludedPathKeys: [...pivoted.excludedPathKeys],
              },
            }
          }
          case 'spawn_ablation_from_manuscript': {
            if (args.nodeId === undefined || args.reason === undefined || args.experiments === undefined) {
              throw invalid('spawn_ablation_from_manuscript requires nodeId, reason, and experiments')
            }
            const spawned = await service.spawnAblationFromManuscript({
              campaignId,
              sectionNodeId: CampaignNodeId(args.nodeId),
              reason: args.reason,
              experiments: args.experiments,
            })
            return {
              action: 'transition' as const,
              campaignId,
              operator,
              result: {
                sectionNodeId: spawned.sectionNode.id,
                sectionStatus: spawned.sectionNode.status,
                experimentNodeIds: spawned.experimentNodes.map(node => node.id),
              },
            }
          }
          case 'targeted_literature_probe': {
            if (args.nodeId === undefined || args.query === undefined) {
              throw invalid('targeted_literature_probe requires nodeId and query')
            }
            let seq = 0
            if (deps.calls !== undefined) {
              try {
                seq = deps.calls.seqOf(agent.session, exec)
              } catch {
                // Direct tool invocation without an observed tool/call event keeps seq = 0.
                seq = 0
              }
            }
            const probed = await service.targetedLiteratureProbe({
              campaignId,
              parentNodeId: CampaignNodeId(args.nodeId),
              query: args.query,
              actor,
              session: agent.session.id,
              seq,
              cwd: deps.cwdOf(agent),
              signal: exec.signal,
            })
            return {
              action: 'transition' as const,
              campaignId,
              operator,
              result: {
                surveyNodeId: probed.surveyNode.id,
                parentNodeId: probed.parentNode.id,
                summary: probed.probe.summary,
                claimIds: [...probed.probe.claimIds],
                sources: [...probed.probe.sources],
              },
            }
          }
          case 'retract': {
            if (args.reason === undefined || (args.nodeId === undefined && args.runId === undefined)) {
              throw invalid('retract requires reason and at least one of nodeId or runId')
            }
            const retracted = await service.retract({
              campaignId,
              ...args.nodeId === undefined ? {} : { nodeId: CampaignNodeId(args.nodeId) },
              ...args.runId === undefined ? {} : { runId: RunId(args.runId) },
              actor,
              reason: args.reason,
            })
            return {
              action: 'transition' as const,
              campaignId,
              operator,
              result: {
                retractedNodeIds: [...retracted.retractedNodeIds],
                retractedClaimIds: [...retracted.retractedClaimIds],
                staleNodeIds: [...retracted.staleNodeIds],
                staleManuscriptSectionIds: [...retracted.staleManuscriptSectionIds],
              },
            }
          }
        }
      }

      if (args.action === 'checkpoint') {
        if (args.title === undefined || args.summary === undefined) {
          throw invalid('checkpoint requires title and summary')
        }
        const from = await deps.memberRefOf(agent)
        const checkpoint = await service.createCheckpoint({
          campaignId,
          title: args.title,
          summary: args.summary,
          from,
          ...args.recipients === undefined ? {} : { recipients: [...args.recipients] },
          ...args.nodeId === undefined ? {} : { parentNodeId: CampaignNodeId(args.nodeId) },
        })
        return {
          action: 'checkpoint' as const,
          campaignId,
          status: checkpoint.status,
          result: {
            checkpointId: checkpoint.id,
            nodeId: checkpoint.nodeId,
            continuationToken: checkpoint.continuationToken,
            ...checkpoint.inboxItemId === undefined ? {} : { inboxItemId: checkpoint.inboxItemId },
          },
        }
      }

      const packaged = await service.packageCampaign({
        campaignId,
        actor,
        ...args.title === undefined ? {} : { title: args.title },
        ...args.target === undefined ? {} : { target: args.target },
      })
      return {
        action: 'package' as const,
        campaignId,
        status: 'completed',
        result: {
          packageNodeId: packaged.packageNode.id,
          packageDigest: packaged.packageDigest,
          includedClaimIds: [...packaged.includedClaimIds],
          excludedRetractedClaimIds: [...packaged.excludedRetractedClaimIds],
          ...packaged.cutoffDisclosure === undefined ? {} : { cutoffDisclosure: packaged.cutoffDisclosure },
          manifest: packaged.manifest,
        },
      }
    },
    presentCall: presentCampaignCall,
    presentResult: presentCampaignResult,
  })
}

/**
 * Resolve the calling Agent's evidence actor (owning resident when linked, else session).
 * @param ctx - Cordis context for optional `residentMemory` lookup.
 * @returns async actor resolver.
 */
export function defaultActorResolver(ctx: Context): (agent: Agent) => Promise<EvidenceActor> {
  return evidenceActorResolver(ctx)
}

/**
 * Resolve the calling Agent's inbox member ref (owning resident when linked, else synthetic agent ref).
 * @param ctx - Cordis context for optional `residentMemory` lookup.
 * @returns async member ref resolver.
 */
export function defaultMemberRefResolver(ctx: Context): (agent: Agent) => Promise<MemberRef> {
  return async (agent) => {
    const resident = await ctx.get('residentMemory')?.residentOf(agent.session.id)
    return { kind: 'agent', resident: ResidentId(resident ?? agent.session.id) }
  }
}

/** The calling Agent's place in its Space, as the Space's own tools see it. */
function spaceMemberOf(ctx: Context, agent: Agent): WorkspaceActor | undefined {
  const envelopes = ctx.get('executionEnvelope')
  try {
    return envelopes?.resolve({ agent }).actor
  } catch (_noSpace: unknown) {
    // The resolver throws when no Space or no member is active; the campaign is then kept without a Space.
    return undefined
  }
}

/**
 * Register the `campaign` model tool inside `ctx.effect()`, attest its read/write effect,
 * and classify `action: 'package'` as `'publish'` on `ctx.autonomy` when mounted.
 * @param ctx - Host Cordis context.
 * @param service - mounted research-loop service.
 */
export function mountResearchLoopTool(ctx: Context, service: ResearchLoopService): void {
  const calls = new CallSeqs()
  void ctx.inject(['tools'], (scope) => {
    scope.effect(() => scope.on('session/event', (session, event) => { calls.observe(session, event) }), 'research-loop.call-seqs')
    const tool = createCampaignTool({
      service,
      calls,
      actorOf: defaultActorResolver(scope),
      memberRefOf: defaultMemberRefResolver(scope),
      cwdOf: agent => agent.session.header.cwd ?? '/',
      spaceOf: agent => spaceMemberOf(scope, agent),
    })
    scope.effect(function* () {
      yield scope.tools.register(tool)
      yield scope.tools.attestEffect(tool, {
        plugin: RESEARCH_LOOP_PLUGIN_ID,
        effect: (args: unknown) => (
          typeof args === 'object' && args !== null && 'action' in args && args.action === 'status'
            ? 'read'
            : 'write'
        ),
      })
    }, 'research-loop.tool')
  })

  void ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.registerClassifier((call) => {
      if (call.toolName !== 'campaign') return undefined
      const action = typeof call.input === 'object' && call.input !== null && 'action' in call.input
        ? (call.input as { readonly action?: unknown }).action
        : undefined
      if (action === 'package') {
        return { kind: 'class', actionClass: 'publish' }
      }
      if (action === 'status') {
        return { kind: 'class', actionClass: 'read' }
      }
      return { kind: 'class', actionClass: 'write-domain' }
    }), 'research-loop.autonomy-classifier')
  })
}
