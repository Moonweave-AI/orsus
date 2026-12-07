/**
 * The `capability_find` and `capability_request` model tools. `capability_request` is a `capability-install` call:
 * {@link registerRequestGate} asks for approval with the exact install diff before the tool body runs.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/tools
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import type { SessionId } from '@moonweaveai/cantilune-session'
import { defineTool, type ParameterSchemaSpec, type PreToolDecision, type ToolDefinition, type ToolRunContext } from '@moonweaveai/cantilune-tools'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { ApprovalLedger } from './approvals.ts'
import { CapabilityError } from './errors.ts'
import type { CommittedInstall } from './install-service.ts'
import {
  CAPABILITY_SCOPES, type CapabilityInstallService, type CapabilityInstalledData, type CapabilityScope,
  type InstallApproval, type InstallPlan,
} from './install-types.ts'
import { bindPlanReason } from './plan-digest.ts'
import { CAPABILITY_KINDS, type CapabilityCatalogService, type CapabilityEntry, type PublisherEvidence } from './types.ts'

/** Registered name of the search tool. */
export const FIND_TOOL_NAME = 'capability_find'
/** Registered name of the install tool. */
export const REQUEST_TOOL_NAME = 'capability_request'

const FIND_DESCRIPTION = [
  'Search the catalog of installable capabilities (plugins, MCP servers, skills, environment images, domain packs) when your tools cannot do what the task needs.',
  'Returns ranked entries with id, publisher, version, trust, permissions, network domains, credentials, cost notes, and evaluator results where known.',
  'Pass an entry id to capability_request to ask for installation. Finding an entry installs nothing.',
].join(' ')

const REQUEST_DESCRIPTION = [
  'Ask a person to install one capability from capability_find into your own composition. A person reviews the exact change and approves or denies it.',
  'On approval its tools are available from your next step; on denial or failure your tool set is unchanged.',
  'scope "agent" (default) adds it for you alone. scope "deployment" enables it for every Session and needs the owner\'s setting.',
  'reason is shown to the approver: say what task needs it.',
].join(' ')

/** Parameters of `capability_find`. */
export const FIND_PARAMETERS = {
  query: { type: 'string', required: true, description: 'What you need, in a few words, for example "render diagrams".' },
  kind: { type: 'string', enum: CAPABILITY_KINDS, description: 'Restrict to one kind of capability.' },
} as const satisfies ParameterSchemaSpec

/** Parameters of `capability_request`. */
export const REQUEST_PARAMETERS = {
  entry: { type: 'string', required: true, description: 'Entry id returned by capability_find.' },
  scope: { type: 'string', enum: CAPABILITY_SCOPES, description: 'agent (default): only you. deployment: every Session; needs an owner setting.' },
  reason: { type: 'string', required: true, description: 'Why the task needs it; shown to the approver.' },
} as const satisfies ParameterSchemaSpec

const RESULT_SCHEMA = { type: 'object', additionalProperties: true, properties: { status: { type: 'string', required: true } } } as const
const FIND_RESULT_SCHEMA = { type: 'object', additionalProperties: true, properties: { query: { type: 'string', required: true } } } as const

/** Request after defaulting. */
export interface CapabilityRequest {
  readonly entry: string
  readonly scope: CapabilityScope
  readonly reason: string
}

/**
 * Apply the defaults of a request.
 * @param args - validated tool arguments.
 * @returns the request with the default scope `agent` filled in.
 */
export function resolveRequest(
  args: { readonly entry: string; readonly scope?: CapabilityScope | undefined; readonly reason: string },
): CapabilityRequest {
  return { entry: args.entry, scope: args.scope ?? 'agent', reason: args.reason }
}

/**
 * Read model arguments for the approval gate, which runs before argument validation.
 * @param value - the call's JSON arguments.
 * @returns a request, or `undefined` when a required string or a known enum is missing or wrong.
 */
export function readRequest(value: unknown): CapabilityRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const fields: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(value))
  const { entry, scope, reason } = fields
  if (typeof entry !== 'string' || typeof reason !== 'string') return undefined
  if (scope === undefined) return { entry, scope: 'agent', reason }
  const known = CAPABILITY_SCOPES.find(candidate => candidate === scope)
  return known === undefined ? undefined : { entry, scope: known, reason }
}

function list(label: string, values: readonly string[], none: string): string {
  return `${label}: ${values.length === 0 ? none : values.join(', ')}`
}

const EVIDENCE_TEXT: Readonly<Record<PublisherEvidence, string>> = {
  signature: 'verified by a permissions signature of a trusted publisher key',
  registry: 'verified by the allow-listed MCP registry namespace',
  catalog: 'verified by this Host\'s own catalog',
  none: 'unverified: the source did not verify this name, and it is the publisher\'s own claim',
}

/**
 * Write the approval prompt: every fact a person needs to decide.
 * @param plan - the resolved plan.
 * @returns the prompt text.
 */
export function describePlan(plan: InstallPlan): string {
  const { entry } = plan
  return [
    `Install ${entry.kind} ${entry.name} ${entry.version} (id ${entry.id})`,
    `Publisher: ${entry.publisher}, ${EVIDENCE_TEXT[entry.publisherEvidence]}`,
    `For agent ${plan.agentId}${plan.preset === undefined ? '' : `, preset ${plan.preset}`}${plan.environmentId === undefined ? '' : `, environment ${plan.environmentId}`}`,
    plan.scope === 'agent' ? 'Scope: this agent only; the deployment is not changed.' : 'Scope: the whole deployment (every Session of the profile).',
    `Reason: ${plan.reason}`,
    list('Permissions', entry.permissions, 'none declared'),
    list('Network domains', entry.network, 'none declared'),
    list('Credentials', entry.credentials, 'none declared'),
    `Content pin: ${entry.digest ?? 'none; the source does not pin the content'}`,
    ...entry.costNotes === '' ? [] : [`Cost notes: ${entry.costNotes}`],
    'Changes:',
    ...plan.changes.map(change => `+ ${change}`),
    'The new tools are available from the agent\'s next step.',
  ].join('\n')
}

function describeEntry(entry: CapabilityEntry, trust: string, score: number): JsonValue {
  return {
    id: entry.id, kind: entry.kind, name: entry.name, version: entry.version, publisher: entry.publisher,
    publisherEvidence: entry.publisherEvidence, trust, score,
    description: entry.description, permissions: [...entry.permissions], network: [...entry.network], credentials: [...entry.credentials],
    costNotes: entry.costNotes, digest: entry.digest ?? null,
    ...entry.evaluator === undefined ? {} : {
      evaluator: {
        suite: entry.evaluator.suite, passed: entry.evaluator.passed, passRate: entry.evaluator.passRate,
        failures: [...entry.evaluator.failures],
      },
    },
  }
}

/**
 * Build `capability_find`.
 * @param catalog - the index to search.
 * @param maxResults - validated bound on returned entries.
 * @returns the tool definition.
 */
export function createFindTool(catalog: CapabilityCatalogService, maxResults: number): ToolDefinition {
  return defineTool({
    name: FIND_TOOL_NAME,
    description: FIND_DESCRIPTION,
    parameters: FIND_PARAMETERS,
    output: {
      schema: FIND_RESULT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => findFacts(value),
    },
    execute(args, exec) {
      exec.signal.throwIfAborted()
      const matches = catalog.find({ text: args.query, ...args.kind === undefined ? {} : { kind: args.kind } })
      const snapshot = catalog.snapshot()
      return Promise.resolve({
        query: args.query,
        ...args.kind === undefined ? {} : { kind: args.kind },
        total: matches.length,
        results: matches.slice(0, maxResults).map(match => describeEntry(match.entry, match.trust, match.score)),
        truncated: matches.length > maxResults,
        unavailableSources: snapshot.reports.filter(report => report.status !== 'ok').map(report => report.source),
      })
    },
    presentCall: args => ({ card: 'generic', kind: 'search', title: `Find capability: ${args.query}` }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: `Find capability: ${args.query}` },
  })
}

function findFacts(value: JsonValue): JsonValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const { query = null, total = 0, results } = value
  const rows = Array.isArray(results) ? results : []
  const ids = rows.flatMap(row => typeof row === 'object' && row !== null && !Array.isArray(row) && typeof row.id === 'string' ? [row.id] : [])
  return { query, total, ids }
}

/** Dependencies of `capability_request`. */
export interface RequestToolDeps {
  /** Install service. */
  readonly installs: CapabilityInstallService
  /** Approvals of the calls in flight. */
  readonly approvals: ApprovalLedger
  /** Optional split install hook so tool dispatch finalizes before awaiting the non-cancellable Inbox audit write. */
  readonly installCommitted?: (
    plan: InstallPlan, agent: Agent, approval: InstallApproval | undefined, signal: AbortSignal,
  ) => Promise<CommittedInstall>
  /** Queue a committed call's audit writer to start when `tools/result` fires. */
  readonly deferAudit?: (sessionId: SessionId, callId: string, audit: () => Promise<void>) => void
}

function agentOf(exec: ToolRunContext): Agent {
  if (exec.agent === undefined) throw new CapabilityError('capability_request needs a calling Agent.', 'CAPABILITY_INSTALL_FAILED')
  return exec.agent
}

/**
 * Build `capability_request`.
 * @param deps - install service and approval ledger.
 * @returns the tool definition.
 */
export function createRequestTool(deps: RequestToolDeps): ToolDefinition {
  return defineTool({
    name: REQUEST_TOOL_NAME,
    description: REQUEST_DESCRIPTION,
    parameters: REQUEST_PARAMETERS,
    output: {
      schema: RESULT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      presentationMeta: (_args, value) => value,
    },
    async execute(args, exec) {
      const agent = agentOf(exec)
      const request = resolveRequest(args)
      const sessionId = agent.session.id
      try {
        const plan = deps.approvals.planOf(sessionId, exec.callId) ?? deps.installs.plan({ ...request, agent })
        const approval = deps.approvals.approvalOf(sessionId, exec.callId)
        let installed: CapabilityInstalledData
        if (deps.installCommitted !== undefined && deps.deferAudit !== undefined) {
          const committed = await deps.installCommitted(plan, agent, approval, exec.signal)
          deps.deferAudit(sessionId, exec.callId, committed.audit)
          installed = committed.data
        } else {
          installed = await deps.installs.install(plan, agent, approval, exec.signal)
        }
        return {
          status: 'installed', entry: installed.entry, scope: installed.scope, packageName: installed.packageName,
          version: installed.installedVersion, availableFrom: 'your next step',
        }
      } finally {
        deps.approvals.forget(sessionId, exec.callId)
      }
    },
    presentCall: args => ({ card: 'generic', kind: 'other', title: `Request capability ${args.entry}` }),
    presentResult: (args, result) => result.isError ? undefined : { card: 'generic', title: `Request capability ${args.entry}` },
  })
}

/* jscpd:ignore-start -- tool-environment holds the same ask-merging helper; sharing it needs a package that owns approval-text merging. */
function withDiff(ask: Extract<PreToolDecision, { kind: 'ask' }>, diff: string): PreToolDecision {
  const append = (text: string | undefined): string => text === undefined ? diff : `${text}\n\n${diff}`
  const localized = Object.fromEntries(Object.entries(ask.displayReason ?? {}).map(([locale, text]) => [locale, append(text)]))
  return { ...ask, reason: append(ask.reason), displayReason: { ...localized, en: append(ask.displayReason?.en ?? ask.reason) } }
}
/* jscpd:ignore-end */

/**
 * Gate `capability_request`: an impossible request is denied with its typed failure before anyone is asked, and a
 * possible one asks with the exact install diff, appended to any earlier listener's ask. The ask needs a fresh decision
 * of this call alone, so no policy change, permission-widening event, allowance, or batch approval can grant it. The
 * mark and the kept plan are cleared when the call's result is produced, whatever it is.
 * @param ctx - context whose `tools/pre-execute` and `tools/result` events receive the listeners.
 * @param installs - install service that plans the request.
 * @param approvals - ledger that keeps the shown plan and the fresh-approval mark for the call.
 * @param flushAudit - optional callback invoked on `tools/result` to start a deferred non-cancellable audit write.
 * @returns the disposer of both listeners.
 */
export function registerRequestGate(
  ctx: Context,
  installs: CapabilityInstallService,
  approvals: ApprovalLedger,
  flushAudit?: (sessionId: SessionId, callId: string) => void,
): () => void {
  const gate = ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const decision = await next()
    if (decision.kind === 'deny' || decision.kind === 'cancel' || exec.name !== REQUEST_TOOL_NAME || exec.agent === undefined) return decision
    const request = readRequest(exec.arguments)
    if (request === undefined) return decision
    let plan: InstallPlan
    try {
      plan = installs.plan({ ...request, agent: exec.agent })
    } catch (error: unknown) {
      if (!(error instanceof CapabilityError)) throw error
      const info = { name: error.name, code: error.code }
      return { kind: 'deny', reason: error.message, info: error.localized === undefined ? info : { ...info, reason: error.localized.zh } }
    }
    approvals.pin(exec.agent.session.id, exec.callId, plan, ctx.get('approval')?.requireFreshApproval(exec.agent.session.id, exec.callId))
    const prompt = bindPlanReason(describePlan(plan), plan)
    return decision.kind === 'ask' ? withDiff(decision, prompt) : { kind: 'ask', reason: prompt, displayReason: { en: prompt } }
  })
  // A refusal before the tool body never reaches `execute`, so its mark is cleared here too.
  const result = ctx.on('tools/result', (exec) => {
    if (exec.name === REQUEST_TOOL_NAME && exec.agent !== undefined) {
      approvals.forget(exec.agent.session.id, exec.callId)
      flushAudit?.(exec.agent.session.id, exec.callId)
    }
  })
  return () => { gate(); result() }
}
