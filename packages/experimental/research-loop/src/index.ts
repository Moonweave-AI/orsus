/**
 * Research loop state graph, transition operators, manuscript polish pipeline, and release packaging
 * (`ctx.researchLoop`): durable `campaign` storage domain, optional Space mirroring, `pivot_framing`,
 * `spawn_ablation_from_manuscript`, `targeted_literature_probe`, `retract`, branch experiment suites with
 * best-first selection, exactly-once human checkpoints, `frame.asOf` point-in-time cutoff hooks
 * (`CUTOFF_VIOLATION`), the `campaign` model tool, claim-backed LaTeX macro/table generation, seven bundled
 * venue style skills, multi-stage LaTeX verification, page-by-page `render('pdf-page')` + `look` inspection,
 * a four-reviewer polish loop, clean arXiv + reproduction repository + RO-Crate 1.2 release packaging, and
 * human-approved, owner-credential-gated release uploads.
 * @module @moonweaveai/cantilune-experimental-research-loop
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-agent'
import type {} from '@moonweaveai/cantilune-credentials'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-deep-research'
import type {} from '@moonweaveai/cantilune-experimental-evidence'
import type {} from '@moonweaveai/cantilune-experimental-human-inbox'
import type {} from '@moonweaveai/cantilune-experimental-render'
import type {} from '@moonweaveai/cantilune-experimental-scholar'
import type {} from '@moonweaveai/cantilune-experimental-verify'
import type {} from '@moonweaveai/cantilune-experimental-workspace-domain'
import type {} from '@moonweaveai/cantilune-fs'
import type {} from '@moonweaveai/cantilune-jobs'
import type {} from '@moonweaveai/cantilune-skill'
import type {} from '@moonweaveai/cantilune-storage-domain'
import type {} from '@moonweaveai/cantilune-subagent'
import type {} from '@moonweaveai/cantilune-subprocess'
import type {} from '@moonweaveai/cantilune-tools'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import { Config, resolveResearchLoopSettings } from './config.ts'
import { registerCutoffHooks } from './cutoff.ts'
import { ResearchLoopError } from './errors.ts'
import { CheckpointId } from './ids.ts'
import { loadAllVenueSkills } from './manuscript/venues.ts'
import { createWorkspaceDomainMirror } from './mirror.ts'
import { openCampaignDomain } from './schema.ts'
import { ResearchLoopServiceImpl, type ResearchLoopServiceOptions } from './service.ts'
import { mountResearchLoopTool } from './tool.ts'
import type { ResearchLoopPorts } from './types.ts'

export * from './ids.ts'
export * from './errors.ts'
export {
  Config,
  KNOWN_CONFIG_KEYS,
  resolveResearchLoopSettings,
  type ConfigInput,
  type ResearchLoopSettings,
  type ReviewerModelRoute,
  type ReviewerRoutesConfig,
  type VenueConfigEntry,
} from './config.ts'
export * from './schema.ts'
export * from './cutoff.ts'
export * from './mirror.ts'
export * from './presentation.ts'
export * from './manuscript/venues.ts'
export * from './manuscript/macros.ts'
export * from './manuscript/reviewers.ts'
export * from './manuscript/pipeline.ts'
export * from './release/arxiv.ts'
export * from './release/repro.ts'
export * from './release/ro-crate.ts'
export * from './release/upload.ts'
export * from './release/packager.ts'
export {
  CAMPAIGN_TOOL_OUTPUT_SCHEMA,
  CAMPAIGN_TOOL_PARAMETERS,
  RESEARCH_LOOP_PLUGIN_ID,
  createCampaignTool,
  defaultActorResolver,
  defaultMemberRefResolver,
  mountResearchLoopTool,
  type CampaignToolDeps,
} from './tool.ts'
export { ResearchLoopServiceImpl, type ResearchLoopServiceOptions } from './service.ts'
export type * from './types.ts'

/** Cordis plugin name. */
export const name = 'research-loop'

/** Services required before `ctx.researchLoop` mounts. */
export const inject = ['storageDomain']

/** Same-process dependencies accepted by {@link createResearchLoopPlugin}. */
export interface ResearchLoopPluginOptions {
  /** Override any subset of Space mirror, branch env, experiment runner, evaluator, probe, inbox, or packager ports. */
  readonly ports?: ResearchLoopPorts | undefined
  /** Clock for timestamps and checkpoint expiries; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** Deterministic id minters for tests. */
  readonly idMinters?: ResearchLoopServiceOptions['idMinters'] | undefined
}

/** Cordis plugin object providing `ctx.researchLoop`, cutoff hooks, and the `campaign` tool. */
export interface ResearchLoopPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Open the `campaign` storage domain, provide `ctx.researchLoop`, mount cutoff hooks and the `campaign` tool.
   * @param ctx - Host Cordis context with `storageDomain`.
   * @param config - validated plugin configuration.
   * @returns resolution once `ctx.researchLoop` is provided.
   * @throws ResearchLoopError `RESEARCH_LOOP_CONFIG_INVALID` before opening storage or registering effects.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the research-loop plugin over explicit same-process ports; the module itself is the
 * plugin over the mounted Cordis services.
 * @param options - port overrides, clock, and id minters.
 * @returns Cordis plugin object.
 */
export function createResearchLoopPlugin(options: ResearchLoopPluginOptions): ResearchLoopPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Open the `campaign` storage domain and mount `ctx.researchLoop`, cutoff hooks, and the `campaign` tool.
 * @param ctx - Host Cordis context with `storageDomain`.
 * @param config - validated plugin configuration.
 * @returns resolution once `ctx.researchLoop` is provided.
 * @throws ResearchLoopError `RESEARCH_LOOP_CONFIG_INVALID` before opening storage or registering effects.
 */
const claimedResearchLoopRoots = new WeakSet<object>()

export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, {}, true)
}
/* jscpd:ignore-end */

const CHECKPOINT_TRIGGER_PREFIX = 'campaign-checkpoint:'

function parseCheckpointTrigger(trigger: string | undefined): CheckpointId | undefined {
  if (trigger === undefined || !trigger.startsWith(CHECKPOINT_TRIGGER_PREFIX)) return undefined
  const rest = trigger.slice(CHECKPOINT_TRIGGER_PREFIX.length)
  const sep = rest.indexOf(':')
  const id = sep === -1 ? rest : rest.slice(0, sep)
  return id.length > 0 ? CheckpointId(id) : undefined
}

async function start(ctx: Context, config: Config, options: ResearchLoopPluginOptions, dedupeRoot = false): Promise<void> {
  const settings = resolveResearchLoopSettings(config)
  if (dedupeRoot) {
    if (claimedResearchLoopRoots.has(ctx.root)) return
    claimedResearchLoopRoots.add(ctx.root)
    ctx.effect(() => () => { claimedResearchLoopRoots.delete(ctx.root) }, 'research-loop.root-claim')
  }
  const venueSkills = loadAllVenueSkills()
  const domain = await openCampaignDomain(ctx.storageDomain)
  const defaultMirror = createWorkspaceDomainMirror(
    () => ctx.get('workspaceDomain'),
    (snapshot) => {
      const spaceId = snapshot.campaign.spaceMirror?.spaceId
      if (spaceId === undefined) return undefined
      return {
        spaceId,
        id: snapshot.campaign.createdBy.id,
        kind: snapshot.campaign.createdBy.kind === 'human' ? 'human' : 'agent',
      }
    },
  )

  const service = new ResearchLoopServiceImpl({
    domain,
    settings,
    clock: options.clock ?? systemClock,
    ports: {
      spaceMirror: options.ports?.spaceMirror ?? defaultMirror,
      branchEnv: options.ports?.branchEnv,
      experimentRunner: options.ports?.experimentRunner,
      evaluator: options.ports?.evaluator,
      literatureProbe: options.ports?.literatureProbe,
      checkpointInbox: options.ports?.checkpointInbox,
      releasePackager: options.ports?.releasePackager,
      arxivFlattener: options.ports?.arxivFlattener,
      arxivCleaner: options.ports?.arxivCleaner,
      arxivCompiler: options.ports?.arxivCompiler,
      publishApprovalVerifier: options.ports?.publishApprovalVerifier,
      releaseCredentials: options.ports?.releaseCredentials,
      releaseUploader: options.ports?.releaseUploader,
      manuscriptFiles: options.ports?.manuscriptFiles,
      manuscriptCompiler: options.ports?.manuscriptCompiler,
      manuscriptPageVisualJudge: options.ports?.manuscriptPageVisualJudge,
      manuscriptVisualInspector: options.ports?.manuscriptVisualInspector,
      manuscriptReviewer: options.ports?.manuscriptReviewer,
      manuscriptReviser: options.ports?.manuscriptReviser,
    },
    services: {
      evidence: () => ctx.get('evidence'),
      deepResearch: () => ctx.get('deepResearch'),
      scholar: () => ctx.get('scholar'),
      humanInbox: () => ctx.get('humanInbox'),
      jobs: () => ctx.get('jobs'),
      verifiers: () => ctx.get('verifiers'),
      render: () => ctx.get('render'),
      fs: () => ctx.get('fs'),
      subprocess: () => ctx.get('subprocess'),
      subagents: () => ctx.get('subagents'),
      credentials: () => ctx.get('credentials'),
    },
    idMinters: options.idMinters,
  })

  // Cordis runs yielded disposers in reverse: withdraw `ctx.researchLoop` first, then dispose in-flight work and close storage.
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
      await domain.close()
    }
    yield ctx.provide('researchLoop', service)
  }, 'research-loop.service')

  // Inject `frame.asOf` as logged context via `agent.inject()` at each activation of a campaign-bound agent.
  ctx.effect(function* () {
    yield ctx.on('agent/created', ({ agent }) => {
      const bound = service.campaignForSession(agent.session.id)
      if (bound !== undefined) service.injectCutoffContext(agent, bound.id)
      return undefined
    })
    yield ctx.on('agent/status', ({ agent, status }) => {
      if (status !== 'running') return
      const bound = service.campaignForSession(agent.session.id)
      if (bound !== undefined) service.injectCutoffContext(agent, bound.id)
    })
  }, 'research-loop.cutoff-activation')

  // Register `tools/pre-execute` and `tools/post-execute` point-in-time cutoff hooks whenever `ctx.tools` is mounted.
  void ctx.inject(['tools'], (scope) => {
    scope.effect(
      () => registerCutoffHooks(scope, sessionId => service.activeCutoffForSession(sessionId), settings),
      'research-loop.cutoff-hooks',
    )
  })

  // Register the `campaign` model tool and optional `ctx.autonomy` publish classification.
  mountResearchLoopTool(ctx, service)

  // Register the seven bundled venue style Agent Skills whenever `ctx.skills` is mounted.
  void ctx.inject(['skills'], (scope) => {
    scope.effect(function* () {
      for (const skill of venueSkills) {
        yield scope.skills.register(skill)
      }
    }, 'research-loop.venue-skills')
  })

  // Bridge human-inbox decisions back to exactly-once checkpoint continuations when `ctx.humanInbox` is mounted.
  void ctx.inject(['humanInbox'], (scope) => {
    scope.effect(() => scope.humanInbox.onChange((change) => {
      if (change.type !== 'decided') return
      const decision = change.item.decision
      if (decision === undefined || decision.by.kind !== 'human') return
      const checkpointId = parseCheckpointTrigger(change.item.basis.trigger)
      if (checkpointId === undefined) return
      const mapped = change.item.state === 'approved' ? 'continue' : 'stop'
      void service.decideCheckpoint({
        checkpointId,
        decision: mapped,
        actor: decision.by,
      }).catch((error: unknown) => {
        if (error instanceof ResearchLoopError && error.code === 'RESEARCH_LOOP_CHECKPOINT_ALREADY_DECIDED') return
        ctx.logger.warn(`research-loop: settling checkpoint '${checkpointId}' from humanInbox failed: ${String(error)}`)
      })
    }), 'research-loop.human-inbox-bridge')
  })
}
